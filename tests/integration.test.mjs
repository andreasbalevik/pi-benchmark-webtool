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
    examples: [{ example_num: 1, example_text: 'Input: nums = [2,7,11,15], target = 9\nOutput: [0,1]', images: [] }],
    code_snippets: { python3: 'class Solution:\n    def solve(self, nums: List[int], target: int) -> List[int]:\n        pass\n' },
    constraints: ['1 <= x <= 10'],
    hints: [], solution: 'secret',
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
  const balanced = (await generate({ count: 2, balanced: true })).json;
  assert.equal(balanced.problemIds.length, 2);
  assert.equal(Object.values(balanced.difficultyCounts).reduce((a, b) => a + b, 0), 2);
  for (const invalid of [{ count: 0 }, { difficulty: 'Other' }, { topic: 'Array' }, { perTopic: 'false' }, { balanced: true, difficulty: 'Easy' }]) {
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

  const patched = await api('PATCH', `/api/presets/${preset.id}`, { extensionPaths: ['ext.ts'] });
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

  const patched = await api('PATCH', `/api/presets/${preset.id}`, { extensionPaths: ['ext.ts'] });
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
    const patched = await api('PATCH', `/api/presets/${preset.id}`, { extensionPaths: ['ext.ts'] });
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

test('equalize-minimum fills only the minimum basis gaps in the strongest task set', async () => {
  const setRes = await api('POST', '/api/task-sets', { name: 'EqMinSett', problemIds: ['1', '2'] });
  assert.equal(setRes.status, 201, JSON.stringify(setRes.json));
  const groupRes = await api('POST', '/api/configuration-groups', { name: 'EqMinGroup', provider: 'fake', modelId: 'fake/model-a' });
  assert.equal(groupRes.status, 201, JSON.stringify(groupRes.json));
  const group = groupRes.json;
  const presetRes = await api('POST', '/api/presets', { name: 'EqMinPreset', groupId: group.id });
  assert.equal(presetRes.status, 201, JSON.stringify(presetRes.json));
  const preset = presetRes.json;

  const job1 = await api('POST', '/api/jobs', { taskSetId: setRes.json.id, presetIds: [preset.id], iterations: 5 });
  assert.equal(job1.status, 201, JSON.stringify(job1.json));
  await waitForJob(job1.json.id);

  const patched = await api('PATCH', `/api/presets/${preset.id}`, { extensionPaths: ['ext.ts'] });
  assert.equal(patched.status, 200, JSON.stringify(patched.json));
  const job2 = await api('POST', '/api/jobs', { taskSetId: setRes.json.id, presetIds: [preset.id], iterations: 1 });
  assert.equal(job2.status, 201, JSON.stringify(job2.json));
  const job2Finished = await waitForJob(job2.json.id);

  const plan = await api('GET', `/api/results/equalize-minimum?groupId=${group.id}&presetId=${preset.id}`);
  assert.equal(plan.status, 200, JSON.stringify(plan.json));
  assert.equal(plan.json.primarySet.setName, 'EqMinSett');
  const v2 = plan.json.versions.find(v => v.version === 2);
  assert.equal(v2.coveragePct, 0);
  assert.equal(v2.missingCount, 8);
  assert.deepEqual(v2.missing, [1,2].flatMap(ordinal => [2,3,4,5].map(iteration => ({ ordinal, iteration }))));

  const created = await api('POST', '/api/results/equalize-minimum', { groupId: group.id, presetId: preset.id });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.jobs.length, 1);
  assert.equal(created.json.jobs[0].planned, 8);

  const finished = await waitForJob(created.json.jobs[0].id);
  assert.equal(finished.job.status, 'completed');
  assert.deepEqual(finished.executions.map(e => e.iteration).sort(), [2,2,3,3,4,4,5,5]);
  assert.equal(finished.configurations[0].conditionManifest, job2Finished.configurations[0].conditionManifest);
});

test('equalize-group-minimum gives a newly added configuration its basis', async () => {
  const setRes = await api('POST', '/api/task-sets', { name: 'EqNewSet', problemIds: ['1', '2'] });
  assert.equal(setRes.status, 201, JSON.stringify(setRes.json));
  const groupRes = await api('POST', '/api/configuration-groups', { name: 'EqNewGroup', provider: 'fake', modelId: 'fake/model-a' });
  assert.equal(groupRes.status, 201, JSON.stringify(groupRes.json));
  const group = groupRes.json;
  const reference = group.members.find(m => !m.libraryId);
  const presetBRes = await api('POST', '/api/presets', { name: 'EqNewPreset', groupId: group.id });
  assert.equal(presetBRes.status, 201, JSON.stringify(presetBRes.json));
  const presetB = presetBRes.json;

  const job1 = await api('POST', '/api/jobs', { taskSetId: setRes.json.id, presetIds: [reference.id], iterations: 5 });
  assert.equal(job1.status, 201, JSON.stringify(job1.json));
  await waitForJob(job1.json.id);

  const plan = await api('GET', `/api/results/equalize-group-minimum?groupId=${group.id}`);
  assert.equal(plan.status, 200, JSON.stringify(plan.json));
  const fresh = plan.json.presets.find(p => p.presetId === presetB.id);
  assert.ok(fresh, JSON.stringify(plan.json.presets));
  assert.equal(fresh.unmeasured, true);
  assert.equal(fresh.coveragePct, 0);
  assert.equal(fresh.missingCount, 10);

  const created = await api('POST', '/api/results/equalize-group-minimum', { groupId: group.id });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.jobs.length, 1);
  assert.equal(created.json.jobs[0].planned, 10);
  const finished = await waitForJob(created.json.jobs[0].id);
  assert.equal(finished.job.status, 'completed');
  assert.equal(finished.configurations[0].name, 'EqNewPreset');

  const after = await api('GET', `/api/results/equalize-group-minimum?groupId=${group.id}`);
  const settled = after.json.presets.find(p => p.presetId === presetB.id);
  assert.equal(settled.coveragePct, 100);
  assert.equal(settled.unmeasured, undefined);
});

test('executions fail when the configured skill is never loaded', async () => {
  const skillDir = path.join(tmp, 'app', 'skills', 'my-skill');
  await mkdir(skillDir, { recursive: true });
  await writeFile(path.join(skillDir, 'SKILL.md'), '---\nname: my-skill\ndescription: test skill\n---\n# Do the thing\n');
  const setRes = await api('POST', '/api/task-sets', { name: 'SkillSet', problemIds: ['1'] });
  assert.equal(setRes.status, 201, JSON.stringify(setRes.json));
  const presetRes = await api('POST', '/api/presets', {
    name: 'WithSkill', provider: 'fake', modelId: 'fake/model-a', skillPaths: ['my-skill'],
  });
  assert.equal(presetRes.status, 201, JSON.stringify(presetRes.json));

  const job1 = await api('POST', '/api/jobs', { taskSetId: setRes.json.id, presetIds: [presetRes.json.id], iterations: 1 });
  assert.equal(job1.status, 201, JSON.stringify(job1.json));
  const done1 = await waitForJob(job1.json.id);
  assert.equal(done1.job.status, 'partly_completed');
  assert.equal(done1.job.successful, 0);
  assert.equal(done1.executions.length, 2);
  for (const e of done1.executions) assert.match(e.error ?? '', /skill not loaded: my-skill/);

  try {
    for (const mode of ['error', 'unfinished']) {
      process.env.FAKE_PI_READ_SKILL = mode;
      const attempt = await api('POST', '/api/jobs', { taskSetId: setRes.json.id, presetIds: [presetRes.json.id], iterations: 1 });
      const rejected = await waitForJob(attempt.json.id);
      assert.equal(rejected.job.successful, 0);
      for (const e of rejected.executions) {
        assert.deepEqual(e.qualityStats.skillRootsLoaded, []);
        assert.match(e.error, /skill not loaded/);
      }
    }
    process.env.FAKE_PI_READ_SKILL = '1';
    const job2 = await api('POST', '/api/jobs', { taskSetId: setRes.json.id, presetIds: [presetRes.json.id], iterations: 1 });
    assert.equal(job2.status, 201, JSON.stringify(job2.json));
    const done2 = await waitForJob(job2.json.id);
    assert.equal(done2.job.status, 'completed');
    const exec = done2.executions.find(e => e.status === 'succeeded');
    assert.deepEqual(exec.qualityStats.skillRootsExpected, ['my-skill']);
    assert.deepEqual(exec.qualityStats.skillRootsLoaded, ['my-skill']);
  } finally {
    delete process.env.FAKE_PI_READ_SKILL;
  }
});

test('executions fail when the solution does not pass the problem examples', async () => {
  const setRes = await api('POST', '/api/task-sets', { name: 'VerifySet', problemIds: ['1'] });
  assert.equal(setRes.status, 201, JSON.stringify(setRes.json));
  const presetRes = await api('POST', '/api/presets', { name: 'VerifyPreset', provider: 'fake', modelId: 'fake/model-a' });
  assert.equal(presetRes.status, 201, JSON.stringify(presetRes.json));

  process.env.FAKE_PI_SOLUTION = 'wrong';
  try {
    const job1 = await api('POST', '/api/jobs', { taskSetId: setRes.json.id, presetIds: [presetRes.json.id], iterations: 1 });
    assert.equal(job1.status, 201, JSON.stringify(job1.json));
    const done1 = await waitForJob(job1.json.id);
    assert.equal(done1.job.status, 'partly_completed');
    assert.equal(done1.job.successful, 0);
    for (const e of done1.executions) assert.match(e.error ?? '', /verification failed: 0 of 1 examples passed/);
  } finally {
    delete process.env.FAKE_PI_SOLUTION;
  }

  process.env.FAKE_PI_SOLUTION = 'correct';
  try {
    const job2 = await api('POST', '/api/jobs', { taskSetId: setRes.json.id, presetIds: [presetRes.json.id], iterations: 1 });
    assert.equal(job2.status, 201, JSON.stringify(job2.json));
    const done2 = await waitForJob(job2.json.id);
    assert.equal(done2.job.status, 'completed');
    const exec = done2.executions.find(e => e.status === 'succeeded');
    assert.equal(exec.qualityStats.verification.status, 'passed');
    assert.equal(exec.qualityStats.verification.passed, 1);
    assert.equal(exec.qualityStats.verification.total, 1);
  } finally {
    delete process.env.FAKE_PI_SOLUTION;
  }
});

test('a job can override the model for that run only', async () => {
  const setRes = await api('POST', '/api/task-sets', { name: 'ModelRunSett', problemIds: ['1', '2'] });
  assert.equal(setRes.status, 201, JSON.stringify(setRes.json));
  const groupRes = await api('POST', '/api/configuration-groups', { name: 'ModelRunGroup', provider: 'fake', modelId: 'fake/model-a' });
  assert.equal(groupRes.status, 201, JSON.stringify(groupRes.json));
  const group = groupRes.json;
  const presetRes = await api('POST', '/api/presets', { name: 'ModelRunPreset', groupId: group.id });
  assert.equal(presetRes.status, 201, JSON.stringify(presetRes.json));
  const preset = presetRes.json;

  const plain = await api('POST', '/api/jobs', { taskSetId: setRes.json.id, presetIds: [preset.id], iterations: 2 });
  assert.equal(plain.status, 201, JSON.stringify(plain.json));
  const plainDone = await waitForJob(plain.json.id);
  assert.equal(plainDone.configurations[0].modelId, 'fake/model-a');

  const overridden = await api('POST', '/api/jobs', {
    taskSetId: setRes.json.id, presetIds: [preset.id], iterations: 1,
    provider: 'fake', modelId: 'fake/model-b',
  });
  assert.equal(overridden.status, 201, JSON.stringify(overridden.json));
  const overriddenDone = await waitForJob(overridden.json.id);
  assert.equal(overriddenDone.configurations[0].modelId, 'fake/model-b');
  assert.equal(overriddenDone.configurations[0].provider, 'fake');

  const after = await api('POST', '/api/jobs', { taskSetId: setRes.json.id, presetIds: [preset.id], iterations: 1 });
  assert.equal(after.status, 201, JSON.stringify(after.json));
  const afterDone = await waitForJob(after.json.id);
  assert.equal(afterDone.configurations[0].modelId, 'fake/model-a', 'group model is unchanged by a per-run override');
});

test('group-models lists measured models most tested first', async () => {
  const setRes = await api('POST', '/api/task-sets', { name: 'GroupModelsSett', problemIds: ['1', '2'] });
  assert.equal(setRes.status, 201, JSON.stringify(setRes.json));
  const groupRes = await api('POST', '/api/configuration-groups', { name: 'GroupModelsGroup', provider: 'fake', modelId: 'fake/model-a' });
  assert.equal(groupRes.status, 201, JSON.stringify(groupRes.json));
  const group = groupRes.json;
  const presetRes = await api('POST', '/api/presets', { name: 'GroupModelsPreset', groupId: group.id });
  assert.equal(presetRes.status, 201, JSON.stringify(presetRes.json));
  const preset = presetRes.json;

  const a = await api('POST', '/api/jobs', { taskSetId: setRes.json.id, presetIds: [preset.id], iterations: 2 });
  assert.equal(a.status, 201, JSON.stringify(a.json));
  await waitForJob(a.json.id);
  const b = await api('POST', '/api/jobs', {
    taskSetId: setRes.json.id, presetIds: [preset.id], iterations: 1,
    provider: 'fake', modelId: 'fake/model-b',
  });
  assert.equal(b.status, 201, JSON.stringify(b.json));
  await waitForJob(b.json.id);

  const models = await api('GET', `/api/results/group-models?groupId=${group.id}`);
  assert.equal(models.status, 200, JSON.stringify(models.json));
  assert.equal(models.json.items[0].modelId, 'fake/model-a');
  assert.equal(models.json.items[0].executions, 4);
  assert.equal(models.json.items[1].modelId, 'fake/model-b');
  assert.equal(models.json.items[1].executions, 2);

  const scoped = await api('GET', `/api/results/group-models?groupId=${group.id}&taskSetId=${setRes.json.id}`);
  assert.equal(scoped.json.items[0].modelId, 'fake/model-a');
  assert.equal((await api('GET', '/api/results/group-models')).status, 400);
  assert.equal((await api('GET', '/api/results/group-models?groupId=missing')).status, 404);
});

test('run recommendations count coverage only under the requested model', async () => {
  const setRes = await api('POST', '/api/task-sets', { name: 'RecModelSett', problemIds: ['1', '2'] });
  assert.equal(setRes.status, 201, JSON.stringify(setRes.json));
  const groupRes = await api('POST', '/api/configuration-groups', { name: 'RecModelGroup', provider: 'fake', modelId: 'fake/model-a' });
  assert.equal(groupRes.status, 201, JSON.stringify(groupRes.json));
  const group = groupRes.json;
  const presetRes = await api('POST', '/api/presets', { name: 'RecModelPreset', groupId: group.id });
  assert.equal(presetRes.status, 201, JSON.stringify(presetRes.json));
  const preset = presetRes.json;

  const job = await api('POST', '/api/jobs', { taskSetId: setRes.json.id, presetIds: [preset.id], iterations: 2 });
  assert.equal(job.status, 201, JSON.stringify(job.json));
  await waitForJob(job.json.id);

  const base = `/api/run-recommendations?taskSetId=${setRes.json.id}&groupId=${group.id}&iterations=2`;
  const mine = await api('GET', `${base}&provider=fake&modelId=fake/model-a`);
  assert.equal(mine.status, 200, JSON.stringify(mine.json));
  const mineItem = mine.json.items.find((i) => i.presetId === preset.id);
  assert.ok(mineItem, JSON.stringify(mine.json.items));
  assert.equal(mineItem.coverage, 1);
  assert.ok(mine.json.items.some((i) => i.name === 'Plain Pi (reference)'), 'reference is included');

  const other = await api('GET', `${base}&provider=fake&modelId=fake/model-b`);
  const otherItem = other.json.items.find((i) => i.presetId === preset.id);
  assert.equal(otherItem.coverage, 0, 'measurements under model-a do not count for model-b');

  const any = await api('GET', base);
  assert.equal(any.json.items.find((i) => i.presetId === preset.id).coverage, 1);
});

test('standard development suite runs, ranks and equalizes with multi-turn usage', async () => {
  const sets = (await api('GET','/api/task-sets')).json.items;
  const set = sets.find(s => s.name === 'Real World Development');
  assert.equal(set.problemIds.length, 30);
  assert.deepEqual(set.development, { levels: [10,10,10], multiTurn: 3 });
  const detail = (await api('GET','/api/corpus/problems/rwd-28')).json;
  assert.equal(detail.followUps.length, 2);
  assert.ok(detail.workspace['service.mjs']);
  assert.equal(detail.verification, undefined);
  const library = await api('GET', '/api/corpus/problems?topic=Real%20World%20Development');
  assert.equal(library.json.total, 30);
  const group = (await api('POST','/api/configuration-groups',{ name:'Development suite', provider:'fake', modelId:'fake/model-a' })).json;
  await api('POST','/api/presets',{ name:'Second setup', groupId:group.id });
  process.env.FAKE_PI_REAL_WORLD = '1';
  try {
    const job = await api('POST','/api/jobs',{taskSetId:set.id, groupId:group.id, iterations:1});
    assert.equal(job.status,201,job.text);
    const finished = await waitForJob(job.json.id, 90000);
    assert.equal(finished.job.status,'completed', JSON.stringify(finished.executions.filter(e=>e.error).slice(0,1)));
    assert.equal(finished.executions.length,60);
    const long = finished.executions.find(e => e.taskOrdinal === 28);
    const execution = (await api('GET','/api/executions/' + long.id)).json;
    assert.deepEqual(execution.task.followUps, detail.followUps);
    assert.equal(execution.artifacts.filter(a => a.name?.startsWith('batch-')).length, 3);
    for (const e of finished.executions) {
      assert.equal(e.inputProof,true);
      assert.equal(e.qualityStats.verification.status,'passed');
      assert.equal(e.usage.totalTokens,e.taskOrdinal > 27 ? 39 : 13);
    }
    const report = (await api('GET','/api/jobs/'+job.json.id+'/comparison')).json;
    assert.equal(report.comparison.level,'preview');
    assert.equal(Object.keys(report.comparison.scores).length,2);
    assert.equal(report.configurations[0].evidence.verifiedTasks,30);
    const plan = (await api('GET','/api/results/equalize-group-minimum?groupId='+group.id)).json;
    assert.deepEqual(plan.presets.map(p=>p.missingCount),[120,120]);
  } finally { delete process.env.FAKE_PI_REAL_WORLD; }
});
