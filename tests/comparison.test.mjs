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
  tmp = await mkdtemp(path.join(os.tmpdir(), 'pi-bench-cmp-test-'));
  const corpusDir = path.join(tmp, 'corpus');
  const problemsDir = path.join(corpusDir, 'problems');
  await mkdir(problemsDir, { recursive: true });
  const problem = {
    problem_id: '1', frontend_id: '1', problem_slug: 'one', title: 'One',
    difficulty: 'Easy', topics: ['Array'], description: 'Solve One.\n',
    examples: [{ example_num: 1, example_text: 'Input: x = 1\nOutput: 1', images: [] }],
    constraints: ['1 <= x <= 10'], hints: [], code_snippets: {}, solution: 'secret',
  };
  const raw = Buffer.from(JSON.stringify(problem));
  await writeFile(path.join(problemsDir, '0001-one.json'), raw);
  const manifestPath = path.join(tmp, 'corpus-manifest.json');
  await writeFile(manifestPath, JSON.stringify({
    format: 1, revision: 'test-rev', problemCount: 1,
    files: [{
      file: '0001-one.json', sha256: createHash('sha256').update(raw).digest('hex'),
      problem_id: '1', frontend_id: '1', problem_slug: 'one',
    }],
  }));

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
});

after(async () => {
  await new Promise((r) => server.close(r));
  app.close();
});

test('comparison endpoints return one entry per job with both configurations', async () => {
  const set = await api('POST', '/api/task-sets', { name: 'CmpSett', problemIds: ['1'] });
  const presetA = await api('POST', '/api/presets', { name: 'A', provider: 'fake', modelId: 'fake/model-a' });
  const presetB = await api('POST', '/api/presets', { name: 'B', provider: 'fake', modelId: 'fake/model-b' });
  const job = await api('POST', '/api/jobs', {
    taskSetId: set.json.id, presetIds: [presetA.json.id, presetB.json.id], iterations: 2,
  });
  assert.equal(job.status, 201, JSON.stringify(job.json));
  const finished = await waitForJob(job.json.id);
  assert.equal(finished.job.status, 'completed');

  const comparison = await api('GET', `/api/jobs/${job.json.id}/comparison`);
  assert.equal(comparison.status, 200);
  assert.equal(comparison.json.configurations.length, 2);
  assert.ok(comparison.json.configurations.every((c) => c.successful === 2 && c.planned === 2));
  assert.equal(comparison.json.perProblem.length, 1);
  assert.equal(comparison.json.comparison.level, 'benchmark');
  assert.ok(['cfg-a', 'cfg-b', 'tie'].includes(
    comparison.json.comparison.reason === 'tie' ? 'tie'
      : comparison.json.configurations.find((c) => c.snapshotId === comparison.json.comparison.winnerSnapshotId)?.modelId === 'fake/model-a' ? 'cfg-a' : 'cfg-b',
  ));

  const jobs = await api('GET', '/api/results/jobs');
  assert.equal(jobs.status, 200);
  assert.equal(jobs.json.items.length, 1);
  assert.equal(jobs.json.items[0].jobId, job.json.id);
  assert.equal(jobs.json.items[0].configurations.length, 2);

  const missing = await api('GET', '/api/jobs/nope/comparison');
  assert.equal(missing.status, 404);
});
