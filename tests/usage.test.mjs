import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { usageCollector } from '../src/usage.mjs';
import { rankingExecutions } from '../src/reports.mjs';

const first = { role: 'assistant', usage: { input: 2, output: 6, reasoning: 3, cacheRead: 5, cacheWrite: 1, cost: { total: 0.5 } } };
const last = { role: 'assistant', usage: { input: 4, output: 3, reasoning: 1, cacheRead: 4, cacheWrite: 0, totalTokens: 11, cost: { total: 0.25 } } };
const events = [
  { type: 'turn_start' },
  { type: 'message_update', message: first },
  { type: 'message_end', message: first },
  { type: 'message_end', message: { ...first, role: 'toolResult' } },
  { type: 'turn_start' },
  { type: 'message_end', message: last },
  { type: 'agent_end', messages: [first, last] },
];

test('all assistant responses count once, including cache, reasoning within output and retries', () => {
  const collector = usageCollector();
  events.forEach(collector.observe);
  const { usage, cost, stats } = collector.summary();
  assert.deepEqual(usage, { input: 6, output: 9, reasoning: 4, cacheRead: 9, cacheWrite: 1,
    totalTokens: 25, cost: { total: 0.75, totalFromProvider: false } });
  assert.equal(cost.total, 0.75);
  assert.equal(stats.usageMessages, 2);
  const attempt = { usage, cost, configSnapshotId: 'A', taskOrdinal: 1, iteration: 1, attempt: 1 };
  const [retry] = rankingExecutions([attempt, { ...attempt, attempt: 2 }]);
  assert.equal(retry.usage.totalTokens, 50);
  assert.equal(retry.usage.input, 12);
  assert.equal(retry.cost.total, 1.5);
  collector.observe({ type: 'turn_start' });
  assert.equal(collector.summary().usage, null);
  collector.observe({ type: 'message_end', message: { role: 'assistant' } });
  assert.equal(collector.summary().usage, null);
  assert.equal(collector.summary().stats.observedTokens, 25);
});

test('legacy corrections are append-only and shared by execution, job and dashboard reads', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const ids = ['old', 'partial', 'corrupt', 'current', 'missing'];
  store.createJob({ id: 'j', taskSetId: 's', taskSetSnapshot: {}, configSnapshots: [],
    conditionManifest: '{}', iterations: ids.length, plannedCount: ids.length, createdAt: new Date().toISOString() },
  ids.map((id, i) => ({ id, batchId: 'b', taskOrdinal: 1, problemId: 'p', configSnapshotId: 'c', iteration: i+1, inputSha256: 's' })));
  for (const id of ids) {
    store.finishExecution(id, { status: 'succeeded', usage: last.usage, cost: last.usage.cost,
      activityStats: id === 'current' ? { usageMessages: 1 } : { turns: id === 'partial' ? 3 : 2 } });
    if (id !== 'missing') store.addArtifact(id, 'transcript', 'log', events.map(e => JSON.stringify(e)).join('\n'));
  }
  store.db.exec("UPDATE artifacts SET sha256 = 'invalid' WHERE execution_id = 'corrupt'");
  store.backfillUsage();
  store.backfillUsage();
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM execution_usage_corrections').get().n, 4);
  assert.equal(store.db.prepare("SELECT usage_json FROM executions WHERE id = 'old'").get().usage_json, JSON.stringify(last.usage));
  for (const e of [store.getExecution('old'), store.listExecutions('j').items[0], store.jobsForResults()[0].executions[0]]) {
    assert.equal(e.usage.totalTokens, 25);
    assert.equal(e.cost.total, 0.75);
    assert.equal(e.usageCorrection.originalTotalTokens, 11);
  }
  for (const id of ['partial', 'corrupt', 'missing']) {
    assert.equal(store.getExecution(id).usage, null);
    assert.equal(store.getExecution(id).cost, null);
    assert.equal(store.getExecution(id).usageCorrection.usageComplete, false);
  }
  assert.equal(store.getExecution('current').usageCorrection, null);
});
