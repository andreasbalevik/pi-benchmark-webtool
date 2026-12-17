import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, referenceTimeoutMs } from '../src/server.mjs';

const fakePi = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-pi.mjs');
let tmp;
let app;
let server;
let base;
let setOneId;
let setTwoId;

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
  tmp = await mkdtemp(path.join(os.tmpdir(), 'pi-bench-groups-test-'));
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

  app = await createApp({
    dataDir: path.join(tmp, 'app'),
    corpusDir, manifestPath,
    extensionsDir: path.join(tmp, 'extensions'),
    skillsDir: path.join(tmp, 'skills'),
    piBin: process.execPath, piPrefixArgs: [fakePi],
    timeLimitS: 10, stallTimeoutS: 2,
    limits: { cpus: 2, memoryMb: 2048, pidMax: 256, timeLimitS: 10 },
  });
  server = app.app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;

  const one = await api('POST', '/api/task-sets', { name: 'GroupSett1', problemIds: ['1'] });
  const two = await api('POST', '/api/task-sets', { name: 'GroupSett2', problemIds: ['2'] });
  setOneId = one.json.id;
  setTwoId = two.json.id;
});

after(async () => {
  delete process.env.FAKE_PI_FAIL_MODEL;
  delete process.env.FAKE_PI_FAIL_NO_EXTENSIONS;
  await new Promise((r) => server.close(r));
  app.close();
});

async function makePreset(name, modelId, extra = {}) {
  const r = await api('POST', '/api/presets', { name, provider: 'fake', modelId, ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json;
}

async function makeGroup(name, modelId = 'fake/model-a') {
  const r = await api('POST', '/api/configuration-groups', { name, provider: 'fake', modelId });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json;
}

test('presets without a group get singleton groups; group CRUD re-homes members', async () => {
  const a = await makePreset('SoloA', 'fake/model-a');
  const b = await makePreset('SoloB', 'fake/model-b');
  assert.ok(a.groupId);
  assert.ok(b.groupId);
  assert.notEqual(a.groupId, b.groupId);

  const groups = await api('GET', '/api/configuration-groups');
  assert.equal(groups.status, 200);
  const soloA = groups.json.items.find((g) => g.id === a.groupId);
  assert.equal(soloA.members.length, 2, 'new singleton group starts with the plain-Pi reference');
  assert.equal(soloA.members[0].name, 'Plain Pi (reference)');
  assert.equal(soloA.members[0].noExtensions, true);
  assert.equal(soloA.members[0].provider, 'fake');
  assert.equal(soloA.members[0].modelId, 'fake/model-a');
  assert.equal(soloA.members[1].id, a.id);

  const group = await makeGroup('Benchmark Gruppe');
  assert.equal(group.members.length, 1, 'new group starts with the plain-Pi reference');
  assert.equal(group.members[0].name, 'Plain Pi (reference)');
  assert.equal(group.members[0].noExtensions, true);
  assert.equal(group.members[0].noBuiltinTools, false);
  assert.deepEqual(group.members[0].skillPaths, []);
  assert.deepEqual(group.members[0].packages, []);
  assert.equal(group.members[0].provider, 'fake');
  assert.equal(group.provider, 'fake');
  assert.equal(group.modelId, 'fake/model-a');
  const c = await makePreset('MemberC', 'fake/model-a', { groupId: group.id });
  assert.equal(c.groupId, group.id);

  // Provider/model are chosen on the group; members inherit them.
  const d = await makePreset('MemberD', 'fake/model-b', { groupId: group.id });
  assert.equal(d.provider, 'fake');
  assert.equal(d.modelId, 'fake/model-a', 'preset inherits group model');
  const regrouped = await api('PATCH', `/api/configuration-groups/${group.id}`, { modelId: 'fake/model-b' });
  assert.equal(regrouped.json.modelId, 'fake/model-b');
  const membersNow = (await api('GET', '/api/configuration-groups')).json.items.find((g) => g.id === group.id);
  assert.ok(membersNow.members.every((m) => m.modelId === 'fake/model-b'), 'group model cascades to members');
  const backAgain = await api('PATCH', `/api/configuration-groups/${group.id}`, { modelId: 'fake/model-a' });
  assert.equal(backAgain.json.modelId, 'fake/model-a');

  const bad = await api('POST', '/api/presets', { name: 'BadGroup', provider: 'fake', modelId: 'fake/model-a', groupId: 'nope' });
  assert.equal(bad.status, 400);

  const renamed = await api('PATCH', `/api/configuration-groups/${group.id}`, { name: 'Benchmark Gruppe 2' });
  assert.equal(renamed.json.name, 'Benchmark Gruppe 2');

  // Deleting a preset keeps its group, even when the group becomes empty.
  const gone = await makePreset('ToDelete', 'fake/model-a');
  const delPreset = await api('DELETE', `/api/presets/${gone.id}`);
  assert.equal(delPreset.status, 204);
  const afterDelete = await api('GET', '/api/configuration-groups');
  assert.ok(afterDelete.json.items.some((g) => g.id === gone.groupId), 'empty group kept after preset delete');

  // Moving the last member out of a group keeps the group.
  const moved = await api('PATCH', `/api/presets/${c.id}`, { groupId: a.groupId });
  assert.equal(moved.status, 200, JSON.stringify(moved.json));
  const afterMove = await api('GET', '/api/configuration-groups');
  const emptied = afterMove.json.items.find((g) => g.id === group.id);
  assert.ok(emptied, 'group kept after member moved out');
  assert.ok(!emptied.members.some((m) => m.id === c.id), 'moved member left the group');

  // Deleting the group deletes its remaining members with it; c was
  // moved out earlier and survives in its new group.
  const delGroup = await api('DELETE', `/api/configuration-groups/${group.id}`);
  assert.equal(delGroup.status, 204);
  const cNow = await api('GET', '/api/presets');
  const cPreset = cNow.json.items.find((p) => p.id === c.id);
  assert.ok(cPreset);
  assert.notEqual(cPreset.groupId, group.id);
  assert.ok(!cNow.json.items.some((p) => p.id === d.id), 'group members are deleted with the group');
  const groupsAfter = await api('GET', '/api/configuration-groups');
  assert.ok(!groupsAfter.json.items.some((g) => g.id === group.id));
  assert.ok(groupsAfter.json.items.some((g) => g.members.some((m) => m.id === c.id)));
});

test('reference timeout is factor times reference median, floored and capped', () => {
  assert.equal(referenceTimeoutMs(20000, 600000), 40000);
  assert.equal(referenceTimeoutMs(2000, 600000), 30000);
  assert.equal(referenceTimeoutMs(600000, 600000), 600000);
  assert.equal(referenceTimeoutMs(400000, 600000), 600000);
  assert.equal(referenceTimeoutMs(null, 600000), 600000);
  assert.equal(referenceTimeoutMs(20000, 600000, 3, 1000), 60000);
});

test('job created by group runs all members in order', async () => {
  const group = await makeGroup('RunGruppe');
  const a = await makePreset('RunA', 'fake/model-a', { groupId: group.id });
  const b = await makePreset('RunB', 'fake/model-a', { groupId: group.id, noExtensions: true });

  const job = await api('POST', '/api/jobs', { taskSetId: setOneId, groupId: group.id, iterations: 1 });
  assert.equal(job.status, 201, JSON.stringify(job.json));
  assert.equal(job.json.planned, 3);
  const finished = await waitForJob(job.json.id);
  assert.equal(finished.job.status, 'completed');
  assert.deepEqual(finished.configurations.map((c) => c.name), ['Plain Pi (reference)', 'RunA', 'RunB']);
  const claims = app.store.db.prepare("SELECT payload FROM events WHERE type = 'batch_claimed' AND entity_id = ? ORDER BY id")
    .all(job.json.id).map((r) => JSON.parse(r.payload));
  assert.equal(claims[0].configSnapshotId, finished.configurations[0].snapshotId, 'reference batch runs first');

  // Non-reference members run with the reference-derived time limit.
  const timeoutEvents = app.store.db.prepare("SELECT payload FROM events WHERE type = 'timeout_applied'").all();
  assert.equal(timeoutEvents.length, 2);
  for (const row of timeoutEvents) {
    const payload = JSON.parse(row.payload);
    assert.equal(payload.timeoutMs, 10000); // test limit cap (10 s) below the 30 s floor
    assert.equal(payload.factor, 2);
    assert.equal(typeof payload.referenceMedianMs, 'number');
  }

  const unknown = await api('POST', '/api/jobs', { taskSetId: setOneId, groupId: 'nope', iterations: 1 });
  assert.equal(unknown.status, 400);

  const empty = await makeGroup('TomGruppe');
  const emptyJob = await api('POST', '/api/jobs', { taskSetId: setOneId, groupId: empty.id, iterations: 1 });
  assert.equal(emptyJob.status, 201, JSON.stringify(emptyJob.json));
  assert.equal(emptyJob.json.planned, 1, 'a new group job runs only its reference preset');
  await waitForJob(emptyJob.json.id);
  assert.ok(a && b);
});

test('plain Pi reference is moved first in a job created by presetIds', async () => {
  const solo = await makePreset('SoloRef', 'fake/model-a');
  const groups = await api('GET', '/api/configuration-groups');
  const reference = groups.json.items.find((g) => g.id === solo.groupId).members[0];
  assert.equal(reference.name, 'Plain Pi (reference)');
  const job = await api('POST', '/api/jobs', { taskSetId: setOneId, presetIds: [solo.id, reference.id], iterations: 1 });
  assert.equal(job.status, 201, JSON.stringify(job.json));
  const finished = await waitForJob(job.json.id);
  assert.deepEqual(finished.configurations.map((c) => c.name), ['Plain Pi (reference)', 'SoloRef']);
});

test('deleted group archives its jobs; rerunning the same setup retrieves them', async () => {
  // Own task set: other tests share this server and run identical
  // condition setups on setOneId, which would count as the same setup.
  const own = await api('POST', '/api/task-sets', { name: 'ArkivSett', problemIds: ['1'] });
  assert.equal(own.status, 201, JSON.stringify(own.json));
  const ownSetId = own.json.id;
  const group = await makeGroup('ArkivGruppe');
  const p1 = await makePreset('ArkivA', 'fake/model-a', { groupId: group.id });
  const p2 = await makePreset('ArkivB', 'fake/model-a', { groupId: group.id, noExtensions: true, noBuiltinTools: true });
  const job1 = await api('POST', '/api/jobs', { taskSetId: ownSetId, groupId: group.id, iterations: 1 });
  assert.equal(job1.status, 201, JSON.stringify(job1.json));
  await waitForJob(job1.json.id);

  const del = await api('DELETE', `/api/configuration-groups/${group.id}`);
  assert.equal(del.status, 204, JSON.stringify(del.json));
  const presets = await api('GET', '/api/presets');
  assert.ok(!presets.json.items.some((p) => [p1.id, p2.id].includes(p.id)), 'configurations deleted with group');
  const jobDetail = await api('GET', `/api/jobs/${job1.json.id}`);
  assert.ok(jobDetail.json.job.archivedAt, 'job archived instead of deleted');
  const archived = await api('GET', '/api/results/archived');
  assert.equal(archived.status, 200, JSON.stringify(archived.json));
  assert.ok(archived.json.items.some((i) => i.jobId === job1.json.id), 'job listed under archived results');
  const byGroupBefore = await api('GET', `/api/results/dashboard?groupId=${group.id}`);
  assert.equal(byGroupBefore.status, 404, 'archived job is out of the active result views');

  // Recreate the same setup (new preset IDs, same conditions) and rerun:
  // the archived job is retrieved into the new group's pooled results.
  const group2 = await makeGroup('ArkivGruppe');
  await makePreset('ArkivA', 'fake/model-a', { groupId: group2.id });
  await makePreset('ArkivB', 'fake/model-a', { groupId: group2.id, noExtensions: true, noBuiltinTools: true });
  const job2 = await api('POST', '/api/jobs', { taskSetId: ownSetId, groupId: group2.id, iterations: 1 });
  assert.equal(job2.status, 201, JSON.stringify(job2.json));
  await waitForJob(job2.json.id);

  const byGroup = await api('GET', `/api/results/dashboard?groupId=${group2.id}`);
  assert.equal(byGroup.status, 200, JSON.stringify(byGroup.json));
  const item = byGroup.json.items[0];
  assert.ok(item, 'new group present in results');
  assert.deepEqual(item.runs.map((r) => r.id).sort(), [job1.json.id, job2.json.id].sort(),
    'archived run retrieved alongside the new run');
  const archivedAfter = await api('GET', '/api/results/archived');
  assert.ok(!archivedAfter.json.items.some((i) => i.jobId === job1.json.id),
    'retrieved job leaves the archive list');
});

test('running execution exposes last activity', async () => {
  const group = await makeGroup('AktGruppe');
  const preset = await makePreset('AktA', 'fake/model-a', { groupId: group.id });
  process.env.FAKE_PI_DELAY_MS = '6000';
  try {
    const job = await api('POST', '/api/jobs', { taskSetId: setOneId, presetIds: [preset.id], iterations: 1 });
    assert.equal(job.status, 201, JSON.stringify(job.json));
    let sawRunning = false;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && !sawRunning) {
      const detail = await api('GET', `/api/jobs/${job.json.id}`);
      const running = (detail.json.executions ?? []).find((e) => e.status === 'running');
      if (running) {
        sawRunning = true;
        assert.ok(running.lastActivityAt, 'job detail exposes last activity for the running execution');
        const execDetail = await api('GET', `/api/executions/${running.id}`);
        assert.ok(execDetail.json.lastActivityAt, 'execution detail exposes last activity');
        assert.ok(Math.abs(Date.now() - Date.parse(execDetail.json.lastActivityAt)) < 10000, 'activity is recent');
      } else {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    assert.ok(sawRunning, 'observed the execution while running');
    await waitForJob(job.json.id);
  } finally {
    delete process.env.FAKE_PI_DELAY_MS;
  }
});

test('stalled execution times out early as stall and the job moves on', async () => {
  const group = await makeGroup('StallGruppe');
  await makePreset('StallA', 'fake/model-a', { groupId: group.id });
  process.env.FAKE_PI_STALL = '1';
  try {
    const job = await api('POST', '/api/jobs', { taskSetId: setOneId, groupId: group.id, iterations: 1 });
    assert.equal(job.status, 201, JSON.stringify(job.json));
    const finished = await waitForJob(job.json.id);
    assert.equal(finished.job.status, 'partly_completed');
    // Both slots stall, then stall again on the automatic retry attempt.
    assert.equal(finished.executions.length, 4);
    for (const e of finished.executions) {
      assert.equal(e.status, 'timed_out');
      assert.equal(e.reason, 'stall');
      assert.ok(e.durationMs < 10000, `stall aborted early, took ${e.durationMs}ms`);
    }
    const stalls = app.store.db.prepare("SELECT COUNT(*) n FROM events WHERE type = 'stall_timeout'").get();
    assert.ok(stalls.n >= 2, `expected stall events, got ${stalls.n}`);
  } finally {
    delete process.env.FAKE_PI_STALL;
  }
});

test('library links reuse settings across models, preserve scoped IDs and survive group deletion', async () => {
  const definition = { name: 'Reusable', packages: [{ source: 'https://github.com/example/pi-addon' }],
    skillPaths: ['https://github.com/example/skills/blob/main/sample/SKILL.md'] };
  const saved = await api('POST', '/api/configurations', definition);
  assert.equal(saved.status, 201);
  const libraryIds = [saved.json.id];
  const make = modelId => api('POST', '/api/configuration-groups', { name: modelId, provider: 'fake', modelId, libraryIds });
  const { json: a } = await make('fake/model-a');
  const { json: b } = await make('fake/model-b');
  assert.equal(a.members[1].modelId, 'fake/model-a');
  assert.equal(b.members[1].modelId, 'fake/model-b');
  assert.notEqual(a.members[1].id, b.members[1].id);
  assert.equal((await api('DELETE', '/api/configurations/' + saved.json.id)).status, 409);
  const route = '/api/configuration-groups/' + a.id;
  assert.equal((await api('PATCH', route, { name: 'Invalid', libraryIds: ['missing'] })).status, 400);
  assert.equal(app.store.getGroup(a.id).name, a.name);
  assert.equal((await api('PATCH', route, { libraryIds: [] })).json.members.length, 1);
  const unlinked = await api('POST', '/api/jobs', { taskSetId: setOneId, presetIds: [a.members[1].id], iterations: 1 });
  assert.equal(unlinked.status, 404);
  const changed = await api('PUT', '/api/configurations/' + saved.json.id, { ...definition, name: 'Updated' });
  assert.equal(changed.status, 200);
  assert.equal(app.store.getGroup(b.id).members[1].name, 'Updated');
  const restored = (await api('PATCH', route, { libraryIds })).json.members[1];
  assert.equal(restored.id, a.members[1].id);
  assert.equal(restored.name, 'Updated');
  assert.deepEqual(restored.skillPaths, definition.skillPaths);
  const scoped = await api('PATCH', '/api/presets/' + restored.id, { name: 'Only in A' });
  assert.equal(scoped.status, 200);
  const fork = app.store.getGroup(a.id).members[1];
  assert.notEqual(fork.libraryId, saved.json.id);
  assert.equal(app.store.listDefinitions().find(d => d.id === fork.libraryId).name, 'Only in A');
  assert.equal(app.store.getGroup(b.id).members[1].name, 'Updated');
  await api('DELETE', route);
  assert.equal(app.store.getGroup(b.id).members[1].name, 'Updated');
  assert.ok((await api('GET', '/api/configurations')).json.items.some(d => d.id === saved.json.id));
});
