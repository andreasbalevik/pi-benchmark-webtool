import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

export function sleepIntervals(log) {
  const intervals = [];
  let start;
  for (const line of log.split('\n')) {
    const match = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d{4})\s+(Sleep\s+Entering Sleep state|(?:Dark)?Wake\s+(?:Dark)?Wake from)\b/.exec(line);
    if (!match) continue;
    const time = Date.parse(match[1] + 'T' + match[2] + match[3]);
    if (match[4].startsWith('Sleep')) start = time;
    else {
      if (time > start + 1000) intervals.push({ start, end: time });
      start = undefined;
    }
  }
  return intervals;
}

export async function powerHistory() {
  const { stdout } = await promisify(execFile)('/usr/bin/pmset', ['-g', 'log'], {
    timeout: 20000, maxBuffer: 96 * 1024 * 1024,
  });
  return sleepIntervals(stdout);
}

export function keepAwake(warn) {
  const child = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
  let released = false;
  child.on('error', err => warn(err.message));
  child.once('exit', code => {
    if (!released) warn('caffeinate exited early (' + code + ')');
  });
  return () => { released = true; child.kill(); };
}

export function compactionStats(lines, times = []) {
  const events = [];
  let observed = false;
  let turn = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    let record;
    try { record = JSON.parse(line); } catch { return null; }
    if (!record?.type) continue;
    observed = true;
    if (record.type === 'turn_start') turn++;
    if (!['compaction_end', 'auto_compaction_end'].includes(record.type)) continue;
    const { result, reason, aborted, errorMessage } = record;
    const status = aborted ? 'aborted' : errorMessage || !result ? 'failed' : 'completed';
    const count = v => Number.isFinite(v) && v >= 0 ? v : null;
    events.push({ status, turn, at: times[events.length] ?? null, reason: reason ?? null, tokensBefore: count(result?.tokensBefore),
      estimatedTokensAfter: count(result?.estimatedTokensAfter) });
  }
  return observed ? { events } : null;
}

export function observations(executions) {
  const measured = executions.filter(e => e.compaction);
  const events = measured.flatMap(e => e.compaction.events);
  const completed = events.filter(e => e.status === 'completed');
  return {
    excluded: executions.filter(e => e.environmentExclusion).length,
    measured: measured.length, attempted: executions.filter(e => e.startedAt).length,
    completed: completed.length, unsuccessful: events.length - completed.length,
    affected: measured.filter(e => e.compaction.events.some(event => event.status === 'completed')).length,
  };
}
