import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';

const execFileAsync = promisify(execFile);
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.mjs';
import { buildPiArgs } from '../src/pi-runner.mjs';

const fakePi = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-pi.mjs');
let tmp;
let app;
let server;
let base;
let taskSetId;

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
  tmp = await mkdtemp(path.join(os.tmpdir(), 'pi-bench-skills-test-'));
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

  const skillsDir = path.join(tmp, 'skills');
  await mkdir(path.join(skillsDir, 'ponytail', 'references'), { recursive: true });
  await writeFile(path.join(skillsDir, 'ponytail', 'SKILL.md'), '---\nname: ponytail\ndescription: Test skill.\n---\n\nBe minimal.\n');
  await writeFile(path.join(skillsDir, 'ponytail', 'references', 'guide.md'), '# Guide\n');
  await mkdir(path.join(skillsDir, 'no-skill-md'), { recursive: true });
  await writeFile(path.join(skillsDir, 'no-skill-md', 'notes.md'), '# No skill here\n');

  app = await createApp({
    dataDir: path.join(tmp, 'app'),
    corpusDir, manifestPath,
    extensionsDir: path.join(tmp, 'extensions'),
    skillsDir,
    piBin: process.execPath, piPrefixArgs: [fakePi],
    timeLimitS: 10,
    limits: { cpus: 2, memoryMb: 2048, pidMax: 256, timeLimitS: 10 },
  });
  server = app.app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;

  const set = await api('POST', '/api/task-sets', { name: 'SkillSett', problemIds: ['1', '2'] });
  taskSetId = set.json.id;
});

after(async () => {
  await new Promise((r) => server.close(r));
  app.close();
});

test('buildPiArgs omits --no-context-files only when includeContextFiles is set', () => {
  const base = { provider: 'fake', modelId: 'fake/model-a', noExtensions: false, noBuiltinTools: false };
  assert.ok(buildPiArgs({ ...base, includeContextFiles: false }).includes('--no-context-files'));
  assert.ok(buildPiArgs({ ...base }).includes('--no-context-files'));
  const withGlobal = buildPiArgs({ ...base, includeContextFiles: true });
  assert.ok(!withGlobal.includes('--no-context-files'));
  assert.ok(withGlobal.includes('--no-skills'));
});

test('buildPiArgs appends the staged global instructions file', () => {
  const base = { provider: 'fake', modelId: 'fake/model-a', noExtensions: false, noBuiltinTools: false };
  assert.ok(!buildPiArgs(base).includes('--append-system-prompt'));
  const withFile = buildPiArgs(base, [], [], '/ws/.bench/global-instructions.md');
  const at = withFile.indexOf('--append-system-prompt');
  assert.ok(at >= 0);
  assert.equal(withFile[at + 1], '/ws/.bench/global-instructions.md');
});

test('preset includeContextFiles defaults to false and round-trips', async () => {
  const plain = await api('POST', '/api/presets', { name: 'NoGlobal', provider: 'fake', modelId: 'fake/model-a' });
  assert.equal(plain.json.includeContextFiles, false);
  const global = await api('POST', '/api/presets', { name: 'WithGlobal', provider: 'fake', modelId: 'fake/model-a', includeContextFiles: true });
  assert.equal(global.status, 201, JSON.stringify(global.json));
  assert.equal(global.json.includeContextFiles, true);
});

test('buildPiArgs passes --skill for staged skills and keeps --no-skills', () => {
  const args = buildPiArgs(
    { provider: 'fake', modelId: 'fake/model-a', noExtensions: false, noBuiltinTools: false },
    [],
    ['/ws/.bench/skills/ponytail'],
  );
  const skillAt = args.indexOf('--skill');
  assert.notEqual(skillAt, -1);
  assert.equal(args[skillAt + 1], '/ws/.bench/skills/ponytail');
  assert.ok(args.includes('--no-skills'));
});

test('preset skillPaths are validated and default to empty', async () => {
  const plain = await api('POST', '/api/presets', { name: 'Plain', provider: 'fake', modelId: 'fake/model-a' });
  assert.equal(plain.status, 201, JSON.stringify(plain.json));
  assert.deepEqual(plain.json.skillPaths, []);

  const outside = await api('POST', '/api/presets', { name: 'Escape', provider: 'fake', modelId: 'fake/model-a', skillPaths: ['../outside'] });
  assert.equal(outside.status, 400);

  const missing = await api('POST', '/api/presets', { name: 'Missing', provider: 'fake', modelId: 'fake/model-a', skillPaths: ['does-not-exist'] });
  assert.equal(missing.status, 400);

  const noSkillMd = await api('POST', '/api/presets', { name: 'NoSkillMd', provider: 'fake', modelId: 'fake/model-a', skillPaths: ['no-skill-md'] });
  assert.equal(noSkillMd.status, 400);
});

test('job snapshot records staged skill files with digests', async () => {
  const preset = await api('POST', '/api/presets', {
    name: 'WithSkill', provider: 'fake', modelId: 'fake/model-a', skillPaths: ['ponytail'],
  });
  assert.equal(preset.status, 201, JSON.stringify(preset.json));
  assert.deepEqual(preset.json.skillPaths, ['ponytail']);

  process.env.FAKE_PI_READ_SKILL = '1';
  try {
    const job = await api('POST', '/api/jobs', { taskSetId, presetIds: [preset.json.id], iterations: 1 });
    assert.equal(job.status, 201, JSON.stringify(job.json));
    const finished = await waitForJob(job.json.id);
    assert.equal(finished.job.status, 'completed');

    const config = finished.configurations[0];
    const paths = (config.skills ?? []).map((f) => f.path).sort();
    assert.deepEqual(paths, ['ponytail/SKILL.md', 'ponytail/references/guide.md']);
    const skillMd = config.skills.find((f) => f.path === 'ponytail/SKILL.md');
    assert.equal(skillMd.sha256, createHash('sha256').update(skillMd.content).digest('hex'));
    assert.ok(config.conditionManifest.includes(skillMd.sha256));
  } finally {
    delete process.env.FAKE_PI_READ_SKILL;
  }
});

test('global instructions file is frozen into the run snapshot', async () => {
  const repoDir = path.join(tmp, 'instructions-repo');
  await mkdir(repoDir, { recursive: true });
  const content = '# Agent instructions\n\nAlways write tests first.\n';
  await writeFile(path.join(repoDir, 'AGENTS.md'), content);
  const git = (args) => execFileAsync('git', ['-C', repoDir, '-c', 'user.email=test@example.com', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false', ...args]);
  await git(['init']);
  await git(['add', 'AGENTS.md']);
  await git(['commit', '-m', 'instructions']);
  const url = `file://${repoDir}#AGENTS.md`;

  const bad = await api('POST', '/api/presets', {
    name: 'BadGlobalUrl', provider: 'fake', modelId: 'fake/model-a',
    globalInstructionsUrl: 'https://example.com/AGENTS.md',
  });
  assert.equal(bad.status, 400, JSON.stringify(bad.json));

  const preset = await api('POST', '/api/presets', {
    name: 'WithGlobalFile', provider: 'fake', modelId: 'fake/model-a', globalInstructionsUrl: url,
  });
  assert.equal(preset.status, 201, JSON.stringify(preset.json));
  assert.equal(preset.json.globalInstructionsUrl, url);

  const plain = await api('POST', '/api/presets', { name: 'NoGlobalFile', provider: 'fake', modelId: 'fake/model-a' });
  assert.equal(plain.json.globalInstructionsUrl, '');

  const job = await api('POST', '/api/jobs', { taskSetId, presetIds: [preset.json.id], iterations: 1 });
  assert.equal(job.status, 201, JSON.stringify(job.json));
  const finished = await waitForJob(job.json.id);
  assert.equal(finished.job.status, 'completed');

  const gi = finished.configurations[0].globalInstructions;
  assert.ok(gi, 'snapshot carries the frozen global instructions');
  assert.equal(gi.content, content);
  assert.equal(gi.path, 'AGENTS.md');
  assert.equal(gi.url, url);
  assert.match(gi.commit, /^[a-f0-9]{40}$/);
  assert.equal(gi.sha256, createHash('sha256').update(content).digest('hex'));
  assert.ok(finished.configurations[0].conditionManifest.includes(gi.sha256));
});
