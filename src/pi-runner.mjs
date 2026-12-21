import { compactionStats } from './observations.mjs';
import { usageCollector } from './usage.mjs';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { createHash } from 'node:crypto';
import path from 'node:path';

export const BASELINE = {
  kind: 'empty-workspace-v1',
  digest: createHash('sha256').update('empty-workspace-v1').digest('hex'),
};

export function buildPiArgs(config, stagedExtensionPaths = [], stagedSkillPaths = [], globalInstructionsPath = null) {
  const args = [
    '--mode', 'rpc', '--no-session',
    '--provider', config.provider,
    '--model', config.modelId,
  ];
  if (config.noExtensions) args.push('--no-extensions');
  if (config.noBuiltinTools) args.push('--no-builtin-tools');
  for (const extPath of stagedExtensionPaths) args.push('--extension', extPath);
  for (const skillPath of stagedSkillPaths) args.push('--skill', skillPath);
  if (globalInstructionsPath) args.push('--append-system-prompt', globalInstructionsPath);
  // Host discovery must never leak mutable host state into a run, unless
  // the configuration explicitly opts into context files (global and
  // parent-directory context then loads, by request).
  // --no-skills disables discovered/configured skills; explicit staged
  // --skill paths above still load, so only configured skills are active.
  if (!config.includeContextFiles) args.push('--no-context-files');
  args.push('--no-skills', '--no-prompt-templates', '--no-themes', '--no-mcp');
  return args;
}

// A start identifies a candidate only. Confirm it on the matching successful end.
export function skillRootUsed(record, skillPaths = []) {
  if (record?.type !== 'tool_execution_start') return [];
  let file;
  if (record.toolName === 'read') file = record.args?.path;
  if (record.toolName === 'bash') {
    const cat = /^cat\s+(?:--\s+)?(?:"([^"]+)"|'([^']+)'|([^\s;&|<>]+))$/.exec(record.args?.command?.trim());
    file = cat?.[1] ?? cat?.[2] ?? cat?.[3];
  }
  if (typeof file !== 'string' || path.basename(file) !== 'SKILL.md') return [];
  return skillPaths.filter(root => {
    const target = path.isAbsolute(file) ? root : path.join('.bench', 'skills', path.basename(root));
    return path.normalize(file) === path.join(target, 'SKILL.md');
  }).map(root => path.basename(root));
}

function killGroup(proc, signal) {
  if (!proc || proc.pid === undefined) return;
  try {
    process.kill(-proc.pid, signal);
  } catch {
    try { proc.kill(signal); } catch { /* already gone */ }
  }
}

function textOfContent(content) {
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b && b.type === 'text').map((b) => b.text ?? '').join('');
}

class RpcProcess {
  constructor(bin, prefixArgs, args, cwd) {
    this.transcript = [];
    this.stderrTail = '';
    this.pending = new Map();
    this.settled = null;
    this.settledAborted = false;
    this.onRecord = null;
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
    this.proc = spawn(bin, [...prefixArgs, ...args], {
      cwd,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, TZ: 'UTC', LANG: 'C.UTF-8' },
    });
    this.exitPromise = new Promise((resolve) => {
      this.proc.once('exit', (code, signal) => { resolve({ code, signal }); this.rejectPending(new Error(`pi exited (code ${code})`)); });
    });
    this.proc.once('error', (err) => {
      this.spawnError = err;
      this.rejectPending(err);
    });
    this.proc.stdout.on('data', (chunk) => this.handleData(chunk));
    this.proc.stderr.on('data', (chunk) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-8192);
    });
    this.proc.stdin.on('error', () => {});
  }

  handleData(chunk) {
    this.buffer += this.decoder.write(chunk);
    let idx;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(idx + 1);
      if (line.trim() === '') continue;
      this.transcript.push(line);
      let record;
      try { record = JSON.parse(line); } catch { continue; }
      if (record.type === 'response' && record.id && this.pending.has(record.id)) {
        const { resolve } = this.pending.get(record.id);
        this.pending.delete(record.id);
        resolve(record);
      }
      if (record.type === 'extension_ui_request') {
        const response = { type: 'extension_ui_response', id: record.id, cancelled: true };
        if (record.method === 'confirm') response.confirmed = false;
        this.send(response);
        continue;
      }
      if (record.type === 'agent_settled') {
        this.settledAborted = Boolean(record.aborted);
        this.settled?.();
      }
      this.onRecord?.(record);
    }
  }

  rejectPending(err) {
    for (const { reject } of this.pending.values()) reject(err);
    this.pending.clear();
  }

  send(obj) {
    try { this.proc.stdin.write(`${JSON.stringify(obj)}\n`); } catch { /* closed */ }
  }

  request(obj, timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(obj.id);
        reject(new Error(`timeout waiting for ${obj.type} response`));
      }, timeoutMs);
      this.pending.set(obj.id, {
        resolve: (record) => { clearTimeout(timer); resolve(record); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      this.send(obj);
    });
  }

  closeStdin() {
    try { this.proc.stdin.end(); } catch { /* closed */ }
  }

  async waitExit(ms) {
    return Promise.race([
      this.exitPromise,
      new Promise((resolve) => setTimeout(() => resolve(null), ms)),
    ]);
  }
}

export class PiRunner {
  constructor({ bin = 'pi', prefixArgs = [] } = {}) {
    this.bin = bin;
    this.prefixArgs = prefixArgs;
    this.modelsCache = null;
    this.versionCache = null;
  }

  async version() {
    if (this.versionCache) return this.versionCache;
    const out = await new Promise((resolve, reject) => {
      const proc = spawn(this.bin, [...this.prefixArgs, '--version'], { stdio: ['ignore', 'pipe', 'pipe'] });
      let text = '';
      const timer = setTimeout(() => { proc.kill('SIGKILL'); reject(new Error('pi --version timed out')); }, 10000);
      proc.stdout.on('data', (c) => { text += c.toString('utf8'); });
      proc.once('error', (err) => { clearTimeout(timer); reject(err); });
      proc.once('exit', (code) => {
        clearTimeout(timer);
        if (code === 0 && text.trim()) resolve(text.trim().split('\n')[0].trim());
        else reject(new Error(`pi --version failed (exit ${code})`));
      });
    });
    this.versionCache = out;
    return out;
  }

  async listModels() {
    if (this.modelsCache && Date.now() - this.modelsCache.at < 30000) return this.modelsCache.models;
    const rpc = new RpcProcess(this.bin, this.prefixArgs, [
      '--mode', 'rpc', '--no-session',
      '--no-context-files', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-mcp',
    ], process.cwd());
    try {
      const response = await rpc.request({ id: 'models-1', type: 'get_available_models' }, 20000);
      if (!response.success) throw new Error(response.error ?? 'get_available_models failed');
      const models = (response.data?.models ?? []).map((m) => ({
        provider: m.provider, id: m.id, name: m.name ?? m.id,
      }));
      this.modelsCache = { at: Date.now(), models };
      return models;
    } finally {
      rpc.closeStdin();
      const exited = await rpc.waitExit(3000);
      if (!exited) killGroup(rpc.proc, 'SIGKILL');
    }
  }

  async run({ configArgs, cwd, taskText, followUps = [], beforePrompt, timeoutMs = 600000, stallTimeoutMs = 0, onActivity = undefined, signal = undefined, skillPaths = [] }) {
    const rpc = new RpcProcess(this.bin, this.prefixArgs, configArgs, cwd);
    let userText = null;
    const userTexts = [];
    let assistantText = '';
    const consumption = usageCollector();
    let stopReason = null;
    let errorMessage = null;
    let promptDisposition = null;
    let promptError = null;
    let timedOut = false;
    let abortRequested = false;
    let stalled = false;
    let stallIdleMs = 0;
    let lastActivityAt = Date.now();
    // Streaming activity summary: idle gaps split by phase (a tool call
    // open vs provider streaming) plus per-tool durations. Aggregates
    // only; no per-record timestamps are kept.
    const activity = {
      records: 0, lastRecordAt: null, openTools: new Map(), toolDurationsMs: [],
      maxIdleStreamingMs: 0, maxIdleToolMs: 0,
      toolErrors: 0, testRuns: 0, testErrors: 0, writes: 0, edits: 0, reworkEdits: 0,
      turns: 0, seenToolError: false,
    };
    const skillRootsLoaded = new Set();
    const isTestCommand = (command) => typeof command === 'string'
      && (/\btests?\b/i.test(command) || /\bpytest\b/i.test(command) || /\bjest\b/i.test(command)
        || /\bvitest\b/i.test(command) || /\bmocha\b/i.test(command) || /\bgo test\b/i.test(command)
        || /\bcargo test\b/i.test(command) || /\bmvn\b/i.test(command) || /\bgradle\b/i.test(command)
        || /[\w./-]*Test\b/.test(command) || /\btest_/i.test(command));

    const compactTimes = [];
    rpc.onRecord = (record) => {
      const now = Date.now();
      lastActivityAt = now;
      onActivity?.();
      if (activity.lastRecordAt !== null) {
        const gap = now - activity.lastRecordAt;
        if (activity.openTools.size > 0) activity.maxIdleToolMs = Math.max(activity.maxIdleToolMs, gap);
        else activity.maxIdleStreamingMs = Math.max(activity.maxIdleStreamingMs, gap);
      }
      activity.lastRecordAt = now;
      activity.records += 1;
      consumption.observe(record);
      if (['compaction_end', 'auto_compaction_end'].includes(record.type)) compactTimes.push(new Date(now).toISOString());
      if (record.type === 'turn_start') activity.turns += 1;
      if (record.type === 'tool_execution_start' && record.toolCallId) {
        const toolName = record.toolName ?? '';
        const isTest = toolName === 'bash' && isTestCommand(record.args?.command);
        if (isTest) activity.testRuns += 1;
        if (toolName === 'write') activity.writes += 1;
        if (toolName === 'edit') activity.edits += 1;
        if ((toolName === 'write' || toolName === 'edit') && activity.seenToolError) activity.reworkEdits += 1;
        activity.openTools.set(record.toolCallId, { startedAt: now, isTest, skillRoots: skillRootUsed(record, skillPaths) });
      }
      if (record.type === 'tool_execution_end' && record.toolCallId && activity.openTools.has(record.toolCallId)) {
        const open = activity.openTools.get(record.toolCallId);
        activity.toolDurationsMs.push(now - open.startedAt);
        activity.openTools.delete(record.toolCallId);
        if (record.isError === false && !record.result?.isError) {
          for (const root of open.skillRoots) skillRootsLoaded.add(root);
        }
        if (record.isError) {
          activity.toolErrors += 1;
          activity.seenToolError = true;
          if (open.isTest) activity.testErrors += 1;
        }
      }
      if (record.type === 'message_end' && record.message) {
        const message = record.message;
        if (message.role === 'user') {
          userText = textOfContent(message.content);
          userTexts.push(userText);
        }
        if (message.role === 'assistant') {
          assistantText = textOfContent(message.content);
          if (message.stopReason) stopReason = message.stopReason;
          if (message.errorMessage) errorMessage = message.errorMessage;
        }
      }
      if (record.type === 'agent_end' && Array.isArray(record.messages)) {
        for (const message of [...record.messages].reverse()) {
          if (message.role === 'assistant') {
            if (!assistantText) assistantText = textOfContent(message.content);
            if (message.stopReason) stopReason = message.stopReason;
            if (message.errorMessage) errorMessage = message.errorMessage;
            break;
          }
        }
      }
    };

    let killTimer = null;
    const forceKillSoon = (ms) => {
      if (killTimer) return;
      killTimer = setTimeout(() => killGroup(rpc.proc, 'SIGKILL'), ms);
    };
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      forceKillSoon(3000);
      killGroup(rpc.proc, 'SIGTERM');
    }, timeoutMs);
    // Stall guard: a live run streams RPC records continuously. If none
    // arrives within stallTimeoutMs, the provider stream has stopped;
    // abort early instead of waiting out the full timeout.
    let stallTimer = null;
    if (stallTimeoutMs > 0) {
      stallTimer = setInterval(() => {
        if (stalled) return;
        const idleMs = Date.now() - lastActivityAt;
        if (idleMs >= stallTimeoutMs) {
          stalled = true;
          stallIdleMs = idleMs;
          timedOut = true;
          forceKillSoon(3000);
          killGroup(rpc.proc, 'SIGTERM');
        }
      }, Math.min(1000, Math.max(50, Math.floor(stallTimeoutMs / 4))));
    }
    const onAbort = () => {
      abortRequested = true;
      rpc.send({ type: 'abort' });
      forceKillSoon(10000);
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    try {
      // Keep the same RPC session and deadline across the scripted turns.
      for (const [i, message] of [taskText, ...followUps].entries()) {
        if (abortRequested || timedOut) break;
        if (beforePrompt) await beforePrompt(i);
        const settled = new Promise(resolve => { rpc.settled = () => resolve(true); });
        const response = await rpc.request({ id: 'prompt-' + (i + 1), type: 'prompt', message }, 30000);
        if (!response.success) { promptError = response.error ?? 'prompt rejected'; break; }
        promptDisposition = response.data?.disposition ?? null;
        if (promptDisposition === 'handled') break;
        const done = await Promise.race([settled, rpc.exitPromise.then(() => false)]);
        if (!done) { promptError = 'Pi exited before completing the prompt'; break; }
        if (rpc.settledAborted || (stopReason && stopReason !== 'stop')) break;
      }
    } catch (err) {
      promptError = promptError ?? err.message;
    } finally {
      clearTimeout(timeoutTimer);
      if (stallTimer) clearInterval(stallTimer);
      if (signal) signal.removeEventListener?.('abort', onAbort);
      rpc.closeStdin();
      const exited = await rpc.waitExit(3000);
      if (!exited) killGroup(rpc.proc, 'SIGKILL');
      if (killTimer) clearTimeout(killTimer);
    }

    const exit = (await rpc.waitExit(2000)) ?? { code: null };
    const sortedTools = [...activity.toolDurationsMs].sort((a, b) => a - b);
    const toolAt = (p) => (sortedTools.length ? sortedTools[Math.min(sortedTools.length - 1, Math.floor(p * sortedTools.length))] : null);
    const { usage, cost, stats } = consumption.summary();
    const activityStats = {
      compaction: compactionStats(rpc.transcript, compactTimes),
      ...stats,
      records: activity.records,
      toolCalls: sortedTools.length,
      medianToolMs: sortedTools.length
        ? (sortedTools.length % 2 ? toolAt(0.5) : Math.round((sortedTools[sortedTools.length / 2 - 1] + sortedTools[sortedTools.length / 2]) / 2))
        : null,
      p90ToolMs: toolAt(0.9),
      maxToolMs: sortedTools.at(-1) ?? null,
      maxIdleStreamingMs: activity.maxIdleStreamingMs,
      maxIdleToolMs: activity.maxIdleToolMs,
      finalIdleMs: activity.lastRecordAt !== null ? Date.now() - activity.lastRecordAt : null,
      openToolsAtEnd: activity.openTools.size,
      toolErrors: activity.toolErrors,
      testRuns: activity.testRuns,
      testErrors: activity.testErrors,
      writes: activity.writes,
      edits: activity.edits,
      reworkEdits: activity.reworkEdits,
      turns: activity.turns,
    };
    return {
      settled: rpc.settled !== null && (promptDisposition === 'started' || promptDisposition === 'queued'),
      settledFired: rpc.transcript.some((l) => l.includes('"agent_settled"')),
      abortedFlag: rpc.settledAborted,
      stopReason,
      errorMessage,
      timedOut,
      stalled,
      stallIdleMs,
      abortRequested,
      promptDisposition,
      promptError,
      spawnError: rpc.spawnError ? rpc.spawnError.message : null,
      userText, userTexts,
      assistantText,
      usage,
      cost,
      transcriptLines: rpc.transcript,
      stderrTail: rpc.stderrTail,
      exitCode: exit?.code ?? null,
      activityStats,
      skillRootsLoaded: [...skillRootsLoaded],
    };
  }
}
