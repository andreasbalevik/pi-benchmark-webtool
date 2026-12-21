import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { catalog, seed, stage, suiteId, verifyTask } from '../src/real-world/index.mjs';
import { Store } from '../src/store.mjs';
import answers from './fixtures/real-world-answers.json' with { type: 'json' };

test('default suite is balanced and respects edits and deletion', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  seed(store);
  assert.deepEqual(store.getTaskSet(suiteId).problemIds, [...catalog.keys()]);
  const items = [...catalog.values()];
  assert.deepEqual(['Easy','Medium','Hard'].map(level => items.filter(t => t.difficulty === level).length), [10,10,10]);
  assert.equal(items.filter(t => t.turns.length === 2).length, 3);
  store.updateTaskSet(suiteId, { name: 'Edited', problemIds: ['rwd-01'] });
  seed(store);
  assert.deepEqual(store.getTaskSet(suiteId).problemIds, ['rwd-01']);
  store.deleteTaskSet(suiteId);
  seed(store);
  assert.equal(store.getTaskSet(suiteId), null);
});

for (const [id, task] of catalog) test(id + ' ' + task.title, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rwd-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await stage(task, dir);
  const file = path.join(dir, ({ tests:'cases.json', review:'findings.json', docs:'README.md' })[task.verification.kind] ?? 'service.mjs');
  assert.equal((await verifyTask(task, dir)).status, 'failed');
  await writeFile(file, task.verification.kind === 'tests' ? '[[0,false]]' : task.verification.kind === 'review' ? '[]' : 'export function run(){ return null }');
  assert.equal((await verifyTask(task, dir)).status, 'failed');
  await writeFile(file, answers[id]);
  const result = await verifyTask(task, dir);
  assert.equal(result.status, 'passed', JSON.stringify(result));
});

test('adding an unused helper or editing the public fixture cannot pass a refactor', async t => {
  const task = catalog.get('rwd-11');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rwd-refactor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await stage(task, dir);
  const file = path.join(dir, 'service.mjs');
  await writeFile(file, task.workspace['service.mjs'] + 'export function convert(v){return v.trim().toLowerCase()}');
  assert.equal((await verifyTask(task,dir)).status,'failed');
  await writeFile(file, answers['rwd-11']);
  await writeFile(path.join(dir, 'smoke.mjs'), '');
  assert.equal((await verifyTask(task,dir)).status,'failed');
});
