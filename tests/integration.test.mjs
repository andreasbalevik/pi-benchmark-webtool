import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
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

function problemFixture(problemId, frontendId, slug, title) {
  return {
    problem_id: problemId, frontend_id: frontendId, problem_slug: slug, title,
    difficulty: 'Easy', topics: ['Array'],
    description: `Solve ${title}.\n`,
    examples: [{ example_num: 1, example_text: 'Input: x = 1\nOutput: 1', images: [] }],
    constraints: ['1 <= x <= 10'],
    hints: [], code_snippets: {}, solution: 'secret',
  };
}

async function api(method, route, body) {
  const res = await fetch(`${base}${route}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 204 etc */ }
  return { status: res.status, json, text };
}

async function waitForJob(jobId, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { json } = await api('GET', `/api/jobs/${jobId}?limit=200`);
    if (json?.job && ['completed', 'partly_completed', 'cancelled', 'interrupted'].includes(json.job.status)) {
      return json;
    }
    if (Date.now() > deadline) throw new Error(`job ${jobId} did not finish in time`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

before(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'pi-bench-test-'));
  const corpusDir = path.join(tmp, 'corpus');
  const problemsDir = path.join(corpusDir, 'problems');
  await mkdir(problemsDir, { recursive: true });
  const problems = [
    problemFixture('1', '1', 'one', 'One'),
    problemFixture('2', '2', 'two', 'Two'),
  ];
  const files = [];
  for (const problem of problems) {
    const name = `${problem.frontend_id}-${problem.problem_slug}.json`;
    const raw = Buffer.from(JSON.stringify(problem));
    await writeFile(path.join(problemsDir, name), raw);
    files.push({
      file: name, sha256: createHash('sha256').update(raw).digest('hex'),
      problem_id: problem.problem_id, frontend_id: problem.frontend_id, problem_slug: problem.problem_slug,
    });
  }
  const manifestPath = path.join(tmp, 'corpus-manifest.json');
  await writeFile(manifestPath, JSON.stringify({ format: 1, revision: 'test-rev', problemCount: 2, files }));

  const extensionsDir = path.join(tmp, 'extensions');
  await mkdir(extensionsDir, { recursive: true });
  await writeFile(path.join(extensionsDir, 'ext.ts'), "import './helper.ts';\nexport const x = 1;\n");
  await writeFile(path.join(extensionsDir, 'helper.ts'), 'export const y = 2;\n');

  app = await createApp({
    dataDir: path.join(tmp, 'app'),
    corpusDir, manifestPath, extensionsDir,
    piBin: process.execPath, piPrefixArgs: [fakePi],
    timeLimitS: 10,
    limits: { cpus: 2, memoryMb: 2048, pidMax: 256, timeLimitS: 10 },
  });
  server = app.app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((r) => server.close(r));
  app.close();
});

test('end to end: corpus, sets, presets, job execution and results', async () => {
  const health = await api('GET', '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.corpus.available, true);
  assert.equal(health.json.corpus.problemCount, 2);

  const setRes = await api('POST', '/api/task-sets', { name: 'Testsett', problemIds: ['1', '2'] });
  assert.equal(setRes.status, 201);
  const taskSetId = setRes.json.id;

  const presetA = await api('POST', '/api/presets', {
    name: 'Fake A', provider: 'fake', modelId: 'fake/model-a',
    noExtensions: false, noBuiltinTools: true, extensionPaths: ['ext.ts'],
  });
  assert.equal(presetA.status, 201);
  const presetB = await api('POST', '/api/presets', {
    name: 'Fake B', provider: 'fake', modelId: 'fake/model-b',
    noExtensions: true, noBuiltinTools: false, extensionPaths: [],
  });
  assert.equal(presetB.status, 201);

  const bad = await api('POST', '/api/jobs', { taskSetId, presetIds: [presetA.json.id], iterations: 0 });
  assert.equal(bad.status, 400);

  const jobRes = await api('POST', '/api/jobs', {
    taskSetId, presetIds: [presetA.json.id, presetB.json.id], iterations: 2,
  });
  assert.equal(jobRes.status, 201, JSON.stringify(jobRes.json));
  assert.equal(jobRes.json.planned, 8);
  const jobId = jobRes.json.id;

  const finished = await waitForJob(jobId);
  assert.equal(finished.job.status, 'completed');
  assert.equal(finished.job.successful, 8);
  for (const execution of finished.executions) {
    assert.equal(execution.status, 'succeeded', execution.id);
    assert.equal(execution.inputProof, true, execution.id);
    assert.equal(typeof execution.durationMs, 'number');
  }

  const oneExecution = finished.executions[0];
  const detail = await api('GET', `/api/executions/${oneExecution.id}`);
  assert.equal(detail.status, 200);
  assert.match(detail.json.task.text, /Solve One\./);
  const outputArtifact = detail.json.artifacts.find((a) => a.kind === 'output');
  assert.ok(outputArtifact);
  const outputRes = await fetch(`${base}/api/executions/${oneExecution.id}/artifacts/${outputArtifact.id}`);
  assert.match(await outputRes.text(), /fake solution/);
  assert.ok(detail.json.artifacts.some((a) => a.kind === 'file' && a.name === 'solution.txt'));

  const comparison = await api('GET', `/api/jobs/${jobId}/comparison`);
  assert.equal(comparison.status, 200);
  assert.equal(comparison.json.configurations.length, 2);
  for (const cfg of comparison.json.configurations) {
    assert.equal(cfg.duration.benchmarkEligible, true);
    assert.equal(cfg.duration.executionCount, 4);
    assert.equal(cfg.duration.distinctIterationCount, 2);
  }

  // Cancellation of a waiting job: slow fake keeps the first job busy.
  process.env.FAKE_PI_DELAY_MS = '900';
  try {
    const slowJob = await api('POST', '/api/jobs', { taskSetId, presetIds: [presetB.json.id], iterations: 1 });
    assert.equal(slowJob.status, 201);
    const waitingJob = await api('POST', '/api/jobs', { taskSetId, presetIds: [presetB.json.id], iterations: 1 });
    assert.equal(waitingJob.status, 201);
    const cancel = await api('POST', `/api/jobs/${waitingJob.json.id}/cancel`);
    assert.equal(cancel.status, 200);
    assert.equal(cancel.json.status, 'cancelled');
    assert.equal(cancel.json.counts.cancelled, 2);
    const slowFinished = await waitForJob(slowJob.json.id);
    assert.equal(slowFinished.job.status, 'completed');
  } finally {
    delete process.env.FAKE_PI_DELAY_MS;
  }

  // Replay joins the same condition groups and records provenance.
  const replay = await api('POST', `/api/jobs/${jobId}/replay`);
  assert.equal(replay.status, 201, JSON.stringify(replay.json));
  assert.equal(replay.json.replayedFromJobId, jobId);
  const replayFinished = await waitForJob(replay.json.id);
  assert.equal(replayFinished.job.status, 'completed');
  const resultsAfter = await api('GET', '/api/results/jobs');
  assert.equal(resultsAfter.status, 200);
  // Model A: initial 4 + replay 4 = 8. Model B: initial 4 + slow job 2 + replay 4 = 10.
  const byModel = {};
  for (const item of resultsAfter.json.items) {
    for (const cfg of item.configurations) byModel[cfg.modelId] = (byModel[cfg.modelId] ?? 0) + cfg.successful;
  }
  assert.equal(byModel['fake/model-a'], 8);
  assert.equal(byModel['fake/model-b'], 10);

  // Cancellation of a running job aborts the in-flight execution and
  // ends the job as cancelled without starting later iterations.
  process.env.FAKE_PI_DELAY_MS = '30000';
  try {
    const cancellable = await api('POST', '/api/jobs', { taskSetId, presetIds: [presetB.json.id], iterations: 2 });
    assert.equal(cancellable.status, 201);
    const cancellableId = cancellable.json.id;
    let runningSeen = false;
    for (let i = 0; i < 100 && !runningSeen; i++) {
      const { json } = await api('GET', `/api/jobs/${cancellableId}?limit=50`);
      runningSeen = (json?.executions ?? []).some((e) => e.status === 'running');
      if (!runningSeen) await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(runningSeen, 'cancellable job reached running state');
    const startedAt = Date.now();
    const cancelRun = await api('POST', `/api/jobs/${cancellableId}/cancel`);
    assert.equal(cancelRun.status, 200);
    const cancelledFinished = await waitForJob(cancellableId, 10000);
    assert.ok(Date.now() - startedAt < 10000, 'cancellation finalized promptly');
    assert.equal(cancelledFinished.job.status, 'cancelled');
    const statuses = cancelledFinished.executions.map((e) => e.status);
    assert.ok(statuses.includes('aborted'), `running execution aborted, got ${statuses.join(',')}`);
    assert.ok(!statuses.includes('succeeded'));
  } finally {
    delete process.env.FAKE_PI_DELAY_MS;
  }

  // Rejections keep state readable and do not fabricate success.
  const missing = await api('GET', '/api/jobs/nope');
  assert.equal(missing.status, 404);
  const badLimit = await api('GET', '/api/jobs?limit=999');
  assert.equal(badLimit.status, 400);
  const cancelDone = await api('POST', `/api/jobs/${jobId}/cancel`);
  assert.equal(cancelDone.status, 409);
});

test('per-topic draft includes missing levels and can be saved as a unique task set', async () => {
  const generate = body => api('POST', '/api/task-sets/generate', body);
  const { json: draft } = await generate({ count: 2, perTopic: true });
  assert.equal(draft.requested, 6);
  assert.equal(draft.satisfied, false);
  assert.deepEqual(draft.coverage.map(r => r.problemIds.length), [2, 0, 0]);
  assert.ok(draft.titles['1']);
  const saved = await api('POST', '/api/task-sets', { name: 'By topic', problemIds: draft.problemIds });
  assert.equal(saved.status, 201);
  assert.deepEqual(saved.json.problemIds, draft.problemIds);
  assert.equal((await generate({ count: 2, perTopic: true, difficulty: 'Easy' })).json.satisfied, true);
  assert.equal((await generate({ count: 1, topic: 'Array' })).json.problemIds.length, 1);
  for (const invalid of [{ count: 0 }, { difficulty: 'Other' }, { topic: 'Array' }, { perTopic: 'false' }]) {
    assert.equal((await generate({ count: 1, perTopic: true, ...invalid })).status, 400);
  }
});

test('equalize creates a custom run with only the missing tests of a frozen version', async () => {
  const setRes = await api('POST', '/api/task-sets', { name: 'EqualizeSett', problemIds: ['1', '2'] });
  assert.equal(setRes.status, 201, JSON.stringify(setRes.json));
  const groupRes = await api('POST', '/api/configuration-groups', { name: 'EqualizeGroup', provider: 'fake', modelId: 'fake/model-a' });
  assert.equal(groupRes.status, 201, JSON.stringify(groupRes.json));
  const group = groupRes.json;
  const presetRes = await api('POST', '/api/presets', { name: 'EqPreset', groupId: group.id });
  assert.equal(presetRes.status, 201, JSON.stringify(presetRes.json));
  const preset = presetRes.json;

  const job1 = await api('POST', '/api/jobs', { taskSetId: setRes.json.id, presetIds: [preset.id], iterations: 2 });
  assert.equal(job1.status, 201, JSON.stringify(job1.json));
  await waitForJob(job1.json.id);

  const patched = await api('PATCH', `/api/presets/${preset.id}`, { noExtensions: true });
  assert.equal(patched.status, 200, JSON.stringify(patched.json));
  const job2 = await api('POST', '/api/jobs', { taskSetId: setRes.json.id, presetIds: [preset.id], iterations: 1 });
  assert.equal(job2.status, 201, JSON.stringify(job2.json));
  const job2Finished = await waitForJob(job2.json.id);

  const plan = await api('GET', `/api/results/equalize?groupId=${group.id}&presetId=${preset.id}`);
  assert.equal(plan.status, 200, JSON.stringify(plan.json));
  const entry = plan.json.entries.find(e => e.version === 2);
  assert.ok(entry, JSON.stringify(plan.json.entries));
  assert.equal(entry.missingCount, 2);
  assert.deepEqual(entry.missing, [{ ordinal: 1, iteration: 2 }, { ordinal: 2, iteration: 2 }]);

  const created = await api('POST', '/api/results/equalize', {
    groupId: group.id, presetId: preset.id, versionId: entry.versionId, setKey: entry.setKey,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.planned, 2);

  const finished = await waitForJob(created.json.id);
  assert.equal(finished.job.status, 'completed');
  assert.deepEqual(finished.executions.map(e => [e.taskOrdinal, e.iteration]).sort((a, b) => a[0] - b[0]), [[1, 2], [2, 2]]);
  assert.equal(finished.configurations[0].conditionManifest, job2Finished.configurations[0].conditionManifest);
});

test('equalize-group creates a custom run bringing the newest version up to speed', async () => {
  const setRes = await api('POST', '/api/task-sets', { name: 'EqGroupSett', problemIds: ['1', '2'] });
  assert.equal(setRes.status, 201, JSON.stringify(setRes.json));
  const groupRes = await api('POST', '/api/configuration-groups', { name: 'EqGroup2', provider: 'fake', modelId: 'fake/model-a' });
  assert.equal(groupRes.status, 201, JSON.stringify(groupRes.json));
  const group = groupRes.json;
  const presetRes = await api('POST', '/api/presets', { name: 'EqGroupPreset', groupId: group.id });
  assert.equal(presetRes.status, 201, JSON.stringify(presetRes.json));
  const preset = presetRes.json;

  const job1 = await api('POST', '/api/jobs', { taskSetId: setRes.json.id, presetIds: [preset.id], iterations: 2 });
  assert.equal(job1.status, 201, JSON.stringify(job1.json));
  await waitForJob(job1.json.id);

  const patched = await api('PATCH', `/api/presets/${preset.id}`, { noExtensions: true });
  assert.equal(patched.status, 200, JSON.stringify(patched.json));
  const job2 = await api('POST', '/api/jobs', { taskSetId: setRes.json.id, presetIds: [preset.id], iterations: 1 });
  assert.equal(job2.status, 201, JSON.stringify(job2.json));
  const job2Finished = await waitForJob(job2.json.id);

  const plan = await api('GET', `/api/results/equalize-group?groupId=${group.id}`);
  assert.equal(plan.status, 200, JSON.stringify(plan.json));
  const entry = plan.json.entries.find(e => e.presetId === preset.id && e.version === 2);
  assert.ok(entry, JSON.stringify(plan.json.entries));
  assert.equal(entry.missingCount, 2);
  assert.deepEqual(entry.missing, [{ ordinal: 1, iteration: 2 }, { ordinal: 2, iteration: 2 }]);

  const created = await api('POST', '/api/results/equalize-group', {
    groupId: group.id, presetId: preset.id, versionId: entry.versionId, setKey: entry.setKey,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.planned, 2);

  const finished = await waitForJob(created.json.id);
  assert.equal(finished.job.status, 'completed');
  assert.deepEqual(finished.executions.map(e => [e.taskOrdinal, e.iteration]).sort((a, b) => a[0] - b[0]), [[1, 2], [2, 2]]);
  assert.equal(finished.configurations[0].conditionManifest, job2Finished.configurations[0].conditionManifest);
});

test('equalize-group-all fills every configuration gap in one run per task set', async () => {
  const setRes = await api('POST', '/api/task-sets', { name: 'EqAllSett', problemIds: ['1', '2'] });
  assert.equal(setRes.status, 201, JSON.stringify(setRes.json));
  const groupRes = await api('POST', '/api/configuration-groups', { name: 'EqAllGroup', provider: 'fake', modelId: 'fake/model-a' });
  assert.equal(groupRes.status, 201, JSON.stringify(groupRes.json));
  const group = groupRes.json;
  const presetA = (await api('POST', '/api/presets', { name: 'EqAllA', groupId: group.id })).json;
  const presetB = (await api('POST', '/api/presets', { name: 'EqAllB', groupId: group.id })).json;

  const job1 = await api('POST', '/api/jobs', { taskSetId: setRes.json.id, presetIds: [presetA.id, presetB.id], iterations: 2 });
  assert.equal(job1.status, 201, JSON.stringify(job1.json));
  await waitForJob(job1.json.id);

  for (const preset of [presetA, presetB]) {
    const patched = await api('PATCH', `/api/presets/${preset.id}`, { noExtensions: true });
    assert.equal(patched.status, 200, JSON.stringify(patched.json));
  }
  const job2 = await api('POST', '/api/jobs', { taskSetId: setRes.json.id, presetIds: [presetA.id, presetB.id], iterations: 1 });
  assert.equal(job2.status, 201, JSON.stringify(job2.json));
  const job2Finished = await waitForJob(job2.json.id);

  const plan = await api('GET', `/api/results/equalize-group?groupId=${group.id}`);
  assert.equal(plan.status, 200, JSON.stringify(plan.json));
  const entries = plan.json.entries.filter(e => e.version === 2);
  assert.equal(entries.length, 2, JSON.stringify(plan.json.entries));
  const setKey = entries[0].setKey;
  assert.equal(entries[1].setKey, setKey);

  const created = await api('POST', '/api/results/equalize-group-all', { groupId: group.id, setKey });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.planned, 4);

  const finished = await waitForJob(created.json.id);
  assert.equal(finished.job.status, 'completed');
  assert.equal(finished.configurations.length, 2);
  const byConfig = new Map();
  for (const e of finished.executions) {
    if (!byConfig.has(e.configSnapshotId)) byConfig.set(e.configSnapshotId, []);
    byConfig.get(e.configSnapshotId).push([e.taskOrdinal, e.iteration]);
  }
  assert.equal(byConfig.size, 2);
  for (const slots of byConfig.values()) {
    assert.deepEqual(slots.sort((a, b) => a[0] - b[0]), [[1, 2], [2, 2]]);
  }
  const manifests = finished.configurations.map(c => c.conditionManifest).sort();
  const job2Manifests = job2Finished.configurations.map(c => c.conditionManifest).sort();
  assert.deepEqual(manifests, job2Manifests);
});
