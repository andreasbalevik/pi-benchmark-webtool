import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.mjs';

const fakePi = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-pi.mjs');
let tmp;
let app;
let server;
let base;
let taskSetId;
let presetOk;
let presetFlaky;

async function api(method, route, body) {
  const res = await fetch(`${base}${route}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* empty */ }
  return { status: res.status, json };
}

async function waitForJob(jobId, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { json } = await api('GET', `/api/jobs/${jobId}?limit=200`);
    if (json?.job && ['completed', 'partly_completed', 'cancelled', 'interrupted'].includes(json.job.status)) return json;
    if (Date.now() > deadline) throw new Error(`job ${jobId} did not finish`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

before(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'pi-bench-retry-test-'));
  const corpusDir = path.join(tmp, 'corpus');
  const problemsDir = path.join(corpusDir, 'problems');
  await mkdir(problemsDir, { recursive: true });
  const files = [];
  for (const [id, slug, title] of [['1', 'one', 'One'], ['2', 'two', 'Two']]) {
    const problem = {
      problem_id: id, frontend_id: id, problem_slug: slug, title,
      difficulty: 'Easy', topics: ['Array'], description: `Solve ${title}.\n`,
      examples: [{ example_num: 1, example_text: 'Input: x = 1\nOutput: 1', images: [] }],
      constraints: ['1 <= x <= 10'], hints: [], code_snippets: {}, solution: 'secret',
    };
    const raw = Buffer.from(JSON.stringify(problem));
    const name = `000${id}-${slug}.json`;
    await writeFile(path.join(problemsDir, name), raw);
    files.push({
      file: name, sha256: createHash('sha256').update(raw).digest('hex'),
      problem_id: id, frontend_id: id, problem_slug: slug,
    });
  }
  const manifestPath = path.join(tmp, 'corpus-manifest.json');
  await writeFile(manifestPath, JSON.stringify({ format: 1, revision: 'test-rev', problemCount: 2, files }));

  process.env.FAKE_PI_FAIL_MODEL = 'fake/model-b';
  app = await createApp({
    dataDir: path.join(tmp, 'app'),
    corpusDir, manifestPath,
    extensionsDir: path.join(tmp, 'extensions'),
    piBin: process.execPath, piPrefixArgs: [fakePi],
    timeLimitS: 10,
    limits: { cpus: 2, memoryMb: 2048, pidMax: 256, timeLimitS: 10 },
  });
  server = app.app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;

  const set = await api('POST', '/api/task-sets', { name: 'RetrySett', problemIds: ['1', '2'] });
  taskSetId = set.json.id;
  presetOk = (await api('POST', '/api/presets', { name: 'OK', provider: 'fake', modelId: 'fake/model-a' })).json;
  presetFlaky = (await api('POST', '/api/presets', { name: 'Flaky', provider: 'fake', modelId: 'fake/model-b' })).json;
});

after(async () => {
  delete process.env.FAKE_PI_FAIL_MODEL;
  await new Promise((r) => server.close(r));
  app.close();
});

test('failed executions skip ahead, retry once automatically, then manual retry of not-succeeded slots completes the set', async () => {
  const job = await api('POST', '/api/jobs', {
    taskSetId, presetIds: [presetOk.id, presetFlaky.id], iterations: 1,
  });
  assert.equal(job.status, 201, JSON.stringify(job.json));
  const finished = await waitForJob(job.json.id);

  // The failing configuration does not stop the other tasks: both OK slots pass.
  assert.equal(finished.job.status, 'partly_completed');
  assert.equal(finished.job.successful, 2);
  assert.equal(finished.job.planned, 4);

  // Automatic retry at the end: flaky slots have attempt 1 and 2, both failed.
  const okConfigId = finished.configurations.find((c) => c.modelId === 'fake/model-a').snapshotId;
  const flaky = finished.executions.filter((e) => e.configSnapshotId !== okConfigId);
  assert.equal(flaky.length, 4);
  assert.deepEqual(flaky.map((e) => e.attempt).sort(), [1, 1, 2, 2]);
  assert.ok(flaky.every((e) => e.status === 'failed' && e.error === 'fake provider failure'));

  // Manual retry after the failure cause is gone completes the whole set.
  delete process.env.FAKE_PI_FAIL_MODEL;
  const retry = await api('POST', `/api/jobs/${job.json.id}/retry-failed`);
  assert.equal(retry.status, 200, JSON.stringify(retry.json));
  assert.equal(retry.json.retriedCount, 2);
  const completed = await waitForJob(job.json.id);
  assert.equal(completed.job.status, 'completed');
  assert.equal(completed.job.successful, 4);

  // Aggregates count only the latest attempt per slot.
  const comparison = await api('GET', `/api/jobs/${job.json.id}/comparison`);
  const flakyCfg = comparison.json.configurations.find((c) => c.modelId === 'fake/model-b');
  assert.equal(flakyCfg.duration.executionCount, 2);
  assert.equal(flakyCfg.duration.benchmarkEligible, false);

  // Nothing left to retry on a completed job.
  const again = await api('POST', `/api/jobs/${job.json.id}/retry-failed`);
  assert.equal(again.status, 409);
});

// Shape an ended job into a stopped-job state. API flows in one process
// cannot produce interrupted/planned/cancelled latest slots on an ended
// job (those come from restart recovery), so flip rows directly.
function flipSlotStatus(jobId, ordinal, iteration, status) {
  app.store.db.prepare("UPDATE executions SET status = ? WHERE job_id = ? AND task_ordinal = ? AND iteration = ? AND attempt = 1")
    .run(status, jobId, ordinal, iteration);
}

function setJobStatus(jobId, status, needsReconfirm = 0) {
  app.store.db.prepare('UPDATE jobs SET status = ?, needs_reconfirm = ?, ended_at = ? WHERE id = ?')
    .run(status, needsReconfirm, status === 'waiting' ? null : new Date().toISOString(), jobId);
}

async function completedJob(iterations) {
  const job = await api('POST', '/api/jobs', { taskSetId, presetIds: [presetOk.id], iterations });
  assert.equal(job.status, 201, JSON.stringify(job.json));
  const finished = await waitForJob(job.json.id);
  assert.equal(finished.job.status, 'completed');
  return finished;
}

test('manual retry on a stopped job reruns interrupted, not-started, cancelled, aborted and timed-out slots', async () => {
  const finished = await completedJob(3); // 2 problems x 1 config x 3 iterations = 6 slots
  const id = finished.job.id;
  // Keep ordinal 1 / iteration 1 succeeded; give every other slot a
  // not-succeeded latest status, as an ended (stopped) job can have.
  flipSlotStatus(id, 1, 2, 'interrupted');
  flipSlotStatus(id, 1, 3, 'planned');
  flipSlotStatus(id, 2, 1, 'cancelled');
  flipSlotStatus(id, 2, 2, 'aborted');
  flipSlotStatus(id, 2, 3, 'timed_out');
  setJobStatus(id, 'partly_completed');

  const retry = await api('POST', `/api/jobs/${id}/retry-failed`);
  assert.equal(retry.status, 200, JSON.stringify(retry.json));
  assert.equal(retry.json.retriedCount, 5);

  const done = await waitForJob(id);
  assert.equal(done.job.status, 'completed');
  assert.equal(done.job.successful, 6);
  assert.equal(done.job.planned, 6);

  const interruptedSlot = done.executions.filter((e) => e.taskOrdinal === 1 && e.iteration === 2);
  assert.deepEqual(interruptedSlot.map((e) => [e.attempt, e.status]).sort(), [[1, 'interrupted'], [2, 'succeeded']]);
});

test('resume-confirm on a waiting stopped job also reruns the interrupted slot', async () => {
  const finished = await completedJob(1); // 2 slots
  const id = finished.job.id;
  flipSlotStatus(id, 2, 1, 'interrupted');
  setJobStatus(id, 'waiting', 1);

  const resumed = await api('POST', `/api/jobs/${id}/resume-confirm`);
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json));

  const done = await waitForJob(id);
  assert.equal(done.job.status, 'completed');
  assert.equal(done.job.successful, 2);
});

test('scheduler stops claiming batches when the job was finalized externally', async () => {
  process.env.FAKE_PI_DELAY_MS = '1500';
  try {
    const job = await api('POST', '/api/jobs', { taskSetId, presetIds: [presetOk.id], iterations: 2 });
    assert.equal(job.status, 201, JSON.stringify(job.json));
    const id = job.json.id;
    await waitForJobTerminalCounts(id);
    setJobStatus(id, 'partly_completed');
    delete process.env.FAKE_PI_DELAY_MS;
    await new Promise((r) => setTimeout(r, 6000));
    const after = await api('GET', `/api/jobs/${id}?limit=200`);
    assert.equal(after.json.job.status, 'partly_completed');
    assert.equal(after.json.job.counts.planned, 2);
  } finally {
    delete process.env.FAKE_PI_DELAY_MS;
  }
});

test('continue runs only unstarted slots; retry failed then runs the failed slot', async () => {
  const finished = await completedJob(2); // 4 slots, all succeeded
  const id = finished.job.id;
  flipSlotStatus(id, 1, 2, 'planned');
  flipSlotStatus(id, 2, 1, 'failed');
  setJobStatus(id, 'partly_completed');

  const before = await api('GET', `/api/jobs/${id}`);
  assert.equal(before.json.job.unstarted, 1);
  assert.equal(before.json.job.failedAttempts, 1);

  const continued = await api('POST', `/api/jobs/${id}/continue`);
  assert.equal(continued.status, 200, JSON.stringify(continued.json));
  assert.equal(continued.json.continuedCount, 1);
  const afterContinue = await waitForJob(id);
  assert.equal(afterContinue.job.status, 'partly_completed');
  assert.equal(afterContinue.job.successful, 3);

  const retried = await api('POST', `/api/jobs/${id}/retry-failed`, { mode: 'failed' });
  assert.equal(retried.status, 200, JSON.stringify(retried.json));
  assert.equal(retried.json.retriedCount, 1);
  const done = await waitForJob(id);
  assert.equal(done.job.status, 'completed');
  assert.equal(done.job.successful, 4);
});

test('retry failed mode finds nothing when only unstarted slots remain', async () => {
  const finished = await completedJob(2);
  const id = finished.job.id;
  flipSlotStatus(id, 1, 2, 'planned');
  setJobStatus(id, 'cancelled');
  const retry = await api('POST', `/api/jobs/${id}/retry-failed`, { mode: 'failed' });
  assert.equal(retry.status, 409);
});

test('complete stores the job as-is and blocks continue and retry', async () => {
  const finished = await completedJob(2);
  const id = finished.job.id;
  flipSlotStatus(id, 1, 2, 'planned');
  flipSlotStatus(id, 2, 1, 'failed');
  setJobStatus(id, 'cancelled');
  const completed = await api('POST', `/api/jobs/${id}/complete`);
  assert.equal(completed.status, 200, JSON.stringify(completed.json));
  assert.equal(completed.json.status, 'partly_completed');
  assert.equal(completed.json.finalized, true);
  assert.equal((await api('POST', `/api/jobs/${id}/continue`)).status, 409);
  assert.equal((await api('POST', `/api/jobs/${id}/retry-failed`)).status, 409);
  assert.equal((await api('POST', `/api/jobs/${id}/complete`)).status, 409);
});

async function waitForJobTerminalCounts(jobId) {
  const deadline = Date.now() + 30000;
  for (;;) {
    const { json } = await api('GET', `/api/jobs/${jobId}?limit=200`);
    const c = json?.job?.counts;
    if (c && c.succeeded >= 1 && c.running >= 1) return;
    if (Date.now() > deadline) throw new Error('job never reached mid-run state');
    await new Promise((r) => setTimeout(r, 100));
  }
}

test('Equaliser replaces only the selected sleep slot and rejects stale retries', async () => {
  const finished = await completedJob(1);
  const [first, other] = finished.executions;
  const route = '/api/jobs/' + finished.job.id + '/equalize-sleep';
  const body = { executionIds: [first.id] };
  const t = Date.parse(first.startedAt);
  app.store.db.prepare('UPDATE executions SET ended_at=? WHERE id=?').run(new Date(t+5000).toISOString(),first.id);
  const intervals = [{start:t-1500,end:t+1}];
  app.store.recordSleep(intervals);
  assert.equal(app.store.recordSleep(intervals),0);
  assert.equal(app.store.getExecution(first.id).environmentExclusion.reason,'system_sleep');
  assert.equal((await api('POST',route,body)).json.retriedCount,1);
  const done = await waitForJob(finished.job.id);
  assert.equal(done.executions.length,3);
  assert.equal(done.executions.filter(e => e.taskOrdinal === other.taskOrdinal).length,1);
  assert.equal((await api('POST',route,body)).status,409);
});
