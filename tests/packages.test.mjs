import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, captureSkillBundle } from '../src/server.mjs';

const execFileAsync = promisify(execFile);
const fakePi = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-pi.mjs');
const git = (args, cwd) => execFileAsync('git', args, { cwd });

let tmp;
let app;
let server;
let base;
let repoDir;
let taskSetId;
let presetId;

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

async function commitPackageRepo(version, marker) {
  await writeFile(path.join(repoDir, 'package.json'), JSON.stringify({
    name: 'fixture-pkg', version, type: 'module', pi: { extensions: ['./extensions/*.ts'] },
  }));
  await mkdir(path.join(repoDir, 'extensions'), { recursive: true });
  await writeFile(path.join(repoDir, 'extensions', 'main.ts'), `import './helper.ts';\n// ${marker}\nexport const x = 1;\n`);
  await writeFile(path.join(repoDir, 'extensions', 'helper.ts'), 'export const y = 2;\n');
  await git(['add', '-A'], repoDir);
  await git(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', `v${version}`], repoDir);
  const { stdout } = await git(['rev-parse', 'HEAD'], repoDir);
  return stdout.trim();
}

before(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'pi-bench-pkg-test-'));
  repoDir = path.join(tmp, 'fixture-pkg');
  await mkdir(repoDir, { recursive: true });
  await git(['init', '-b', 'main'], repoDir);
  const commit1 = await commitPackageRepo('9.9.9', 'first');
  assert.match(commit1, /^[0-9a-f]{40}$/);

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

  const set = await api('POST', '/api/task-sets', { name: 'PkgSett', problemIds: ['1'] });
  taskSetId = set.json.id;
  const preset = await api('POST', '/api/presets', {
    name: 'Kun fixture-pkg', provider: 'fake', modelId: 'fake/model-a',
    noExtensions: true, noBuiltinTools: false, extensionPaths: [],
    packages: [{ source: `file://${repoDir}` }],
  });
  assert.equal(preset.status, 201, JSON.stringify(preset.json));
  presetId = preset.json.id;
});

after(async () => {
  await new Promise((r) => server.close(r));
  app.close();
});

test('package preset fetches latest at run time and records resolved version and commit', async () => {
  const localDir = path.join(tmp, 'extensions', 'packages', 'fixture-pkg');
  await mkdir(localDir, { recursive: true });
  const localFile = path.join(localDir, 'local.txt');
  await writeFile(localFile, 'keep');
  const { stdout: head1 } = await git(['rev-parse', 'HEAD'], repoDir);
  const job1 = await api('POST', '/api/jobs', { taskSetId, presetIds: [presetId], iterations: 1 });
  assert.equal(job1.status, 201, JSON.stringify(job1.json));
  assert.equal(await readFile(localFile, 'utf8'), 'keep');
  const finished1 = await waitForJob(job1.json.id);
  assert.equal(finished1.job.status, 'completed');
  const execution1 = finished1.executions[0];
  const detail1 = await api('GET', `/api/executions/${execution1.id}`);
  assert.equal(detail1.json.configuration.revisions[0].commit, head1.trim());
  assert.ok(Number.isFinite(Date.parse(detail1.json.configuration.revisions[0].committedAt)));
  assert.equal(detail1.json.configuration.packagesResolved.length, 1);
  assert.equal(detail1.json.configuration.packagesResolved[0].version, '9.9.9');
  assert.equal(detail1.json.configuration.packagesResolved[0].commit, head1.trim());
  assert.ok(detail1.json.configuration.extensions.some((f) => f.path === 'packages/fixture-pkg/extensions/main.ts'));
  assert.ok(detail1.json.configuration.extensions.some((f) => f.path === 'packages/fixture-pkg/extensions/helper.ts'));

  // New upstream commit: the next run fetches it and records the new version.
  const commit2 = await commitPackageRepo('9.9.10', 'second');
  const job2 = await api('POST', '/api/jobs', { taskSetId, presetIds: [presetId], iterations: 1 });
  assert.equal(job2.status, 201, JSON.stringify(job2.json));
  const finished2 = await waitForJob(job2.json.id);
  assert.equal(finished2.job.status, 'completed');
  const detail2 = await api('GET', `/api/executions/${finished2.executions[0].id}`);
  assert.equal(detail2.json.configuration.packagesResolved[0].version, '9.9.10');
  assert.equal(detail2.json.configuration.packagesResolved[0].commit, commit2);

  // Different recorded package versions partition the preset versions.
  const groups = await api('GET', '/api/configuration-groups');
  const group = groups.json.items.find((g) => g.members.some((m) => m.id === presetId));
  const dash = await api('GET', `/api/results/dashboard?groupId=${group.id}`);
  assert.equal(dash.status, 200, JSON.stringify(dash.json));
  const row = dash.json.items[0].overall.rows.find((r) => r.id === presetId);
  assert.equal(row.versions.rows.length, 2);
});

test('GitHub skill links resolve a moving branch and a pinned commit independently', async () => {
  const source = 'https://github.com/example/fixture';
  const env = {
    GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'url.file://' + repoDir + '.insteadOf', GIT_CONFIG_VALUE_0: source + '.git',
  };
  const previous = { ...process.env };
  Object.assign(process.env, env);
  try {
    const folder = path.join(repoDir, 'skills', 'review');
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'SKILL.md'), 'original');
    const first = await commitPackageRepo('10.0.0', 'original');
    await writeFile(path.join(folder, 'SKILL.md'), 'updated');
    const last = await commitPackageRepo('10.0.1', 'updated');
    for (const [link, sha, content] of [
      ['/tree/main/skills/review', last, 'updated'],
      ['/blob/' + first + '/skills/review/SKILL.md', first, 'original'],
    ]) {
      const revisions = [];
      const files = await captureSkillBundle({}, [source + link], revisions);
      assert.equal(files[0].content, content);
      assert.equal(revisions[0].commit, sha);
      assert.equal(revisions[0].source, source);
      assert.ok(Number.isFinite(Date.parse(revisions[0].committedAt)));
    }
  } finally {
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});
