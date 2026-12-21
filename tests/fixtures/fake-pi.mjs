#!/usr/bin/env node
// Fake Pi RPC process used by integration tests. Implements the subset of
// the Pi 1.10.0 RPC protocol the runner uses: --version,
// get_available_models, get_state, prompt and abort.
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
if (args.includes('--version')) {
  console.log('1.10.0-fake');
  process.exit(0);
}

const providerArg = args[args.indexOf('--provider') + 1] ?? 'fake';
const modelArg = args[args.indexOf('--model') + 1] ?? 'fake/model-a';
const models = [
  { provider: 'fake', id: 'fake/model-a', name: 'Fake A', api: 'fake', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 },
  { provider: 'fake', id: 'fake/model-b', name: 'Fake B', api: 'fake', reasoning: true, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 },
];

const send = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);
let pendingTimer = null;
let scriptedTask = null;
let step = 0;


function completePrompt(message, aborted, fail = false) {
  const userMessage = { role: 'user', content: [{ type: 'text', text: message }], timestamp: Date.now() };
  const assistantMessage = aborted
    ? { role: 'assistant', content: [{ type: 'text', text: 'fake partial' }], stopReason: 'aborted', usage: { input: 5, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 6, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }
    : fail
      ? { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'fake provider failure', usage: { input: 10, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 10, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }
      : { role: 'assistant', content: [{ type: 'text', text: 'fake solution\n' }], stopReason: 'stop', usage: { input: 10, output: 3, cacheRead: 0, cacheWrite: 0, totalTokens: 13, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  if (!aborted) {
    try { writeFileSync(path.join(process.cwd(), 'solution.txt'), 'fake solution file\n'); } catch { /* ignore */ }
    if (process.env.FAKE_PI_SOLUTION !== 'missing') {
      const body = process.env.FAKE_PI_SOLUTION !== 'wrong'
        ? 'class Solution:\n    def solve(self, nums, target):\n        seen = {}\n        for i, v in enumerate(nums):\n            if target - v in seen:\n                return [seen[target - v], i]\n            seen[v] = i\n        return []\n'
        : 'class Solution:\n    def solve(self, nums, target):\n        return []\n';
      try { writeFileSync(path.join(process.cwd(), 'solution.py'), body); } catch { /* ignore */ }
    }
  }
  send({ type: 'agent_start' });
  send({ type: 'turn_start' });
  send({ type: 'message_start', message: userMessage });
  send({ type: 'message_end', message: userMessage });
  send({ type: 'message_start', message: { ...assistantMessage, content: [], stopReason: 'pending' } });
  send({ type: 'message_update', usage: assistantMessage.usage, assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: assistantMessage.content[0]?.text ?? '' } });
  send({ type: 'message_end', message: assistantMessage });
  send({ type: 'turn_end', message: assistantMessage, toolResults: [] });
  if (!aborted && !fail && ['1', 'error', 'unfinished'].includes(process.env.FAKE_PI_READ_SKILL)) {
    const skillArg = args.includes('--skill') ? args[args.indexOf('--skill') + 1] : null;
    if (skillArg) {
      send({ type: 'tool_execution_start', toolCallId: 'skill-read', toolName: 'read', args: { path: skillArg + '/SKILL.md' } });
      if (process.env.FAKE_PI_READ_SKILL !== 'unfinished') {
        send({ type: 'tool_execution_end', toolCallId: 'skill-read', toolName: 'read', isError: process.env.FAKE_PI_READ_SKILL === 'error', result: {} });
      }
    }
  }
  send({ type: 'agent_end', messages: [userMessage, assistantMessage], willRetry: false });
  send({ type: 'agent_settled', aborted });
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', async (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    if (record.type === 'get_available_models') {
      send({ id: record.id, type: 'response', command: 'get_available_models', success: true, data: { models } });
    } else if (record.type === 'get_state') {
      send({ id: record.id, type: 'response', command: 'get_state', success: true, data: { model: models.find((m) => m.id === modelArg) ?? models[0], isStreaming: false, sessionId: 'fake-session' } });
    } else if (record.type === 'prompt') {
      send({ id: record.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
      if (process.env.FAKE_PI_REAL_WORLD === '1') {
        const { catalog } = await import('../../src/real-world/index.mjs');
        const { default: answers } = await import('./real-world-answers.json', { with: { type: 'json' } });
        scriptedTask ??= [...catalog.values()].find(t => record.message.trim() === t.description.trim());
        if (!scriptedTask || (step && scriptedTask.turns[step - 1] !== record.message)) throw Error('Unexpected task prompt');
        if (step++ === scriptedTask.turns.length) {
          const target = { tests:'cases.json', review:'findings.json', docs:'README.md' }[scriptedTask.verification.kind] ?? 'service.mjs';
          writeFileSync(target, answers[scriptedTask.problem_id]);
        }
      }
      const delay = process.env.FAKE_PI_STALL === '1' ? 60000 : Number(process.env.FAKE_PI_DELAY_MS ?? 5);
      const fail = process.env.FAKE_PI_FAIL_MODEL === modelArg
        || (process.env.FAKE_PI_FAIL_NO_EXTENSIONS === '1' && args.includes('--no-extensions'));
      pendingTimer = setTimeout(() => completePrompt(record.message, false, fail), delay);
    } else if (record.type === 'abort') {
      send({ id: record.id, type: 'response', command: 'abort', success: true });
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
        completePrompt('', true);
      }
    }
  }
});
process.stdin.on('end', () => process.exit(0));
