import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sampleTopics, sampleBalanced, difficulties } from '../src/topic-sampling.mjs';

const problem = (problemId, topics, difficulty = 'Hard') => ({ problemId, topics, difficulty });

test('sample two per topic for each difficulty or for one selected level', () => {
  const topics = ['Array', 'Math'];
  const tasks = difficulties.flatMap(level => Array.from({ length: 5 }, (_, i) => problem(level + i, topics, level)));
  for (const levels of [difficulties, ...difficulties.map(level => [level])]) {
    const draft = sampleTopics(tasks, topics, levels, 2);
    assert.equal(draft.requested, levels.length * 4);
    assert.ok(draft.satisfied);
    assert.equal(new Set(draft.problemIds).size, draft.requested);
    for (const row of draft.coverage) {
      assert.equal(row.problemIds.length, 2);
      assert.ok(levels.includes(row.difficulty));
      assert.ok(row.problemIds.every(id => id.startsWith(row.difficulty)));
    }
  }
});

test('sample evenly across difficulties, then fill from remaining pools', () => {
  const tasks = [
    ...Array.from({ length: 2 }, (_, i) => problem('Easy' + i, [], 'Easy')),
    ...Array.from({ length: 5 }, (_, i) => problem('Medium' + i, [], 'Medium')),
    ...Array.from({ length: 3 }, (_, i) => problem('Hard' + i, [], 'Hard')),
  ];
  const picked = sampleBalanced(tasks, difficulties, 7);
  assert.deepEqual(picked.difficultyCounts, { Easy: 2, Medium: 3, Hard: 2 });
  assert.equal(new Set(picked.problemIds).size, 7);
  const all = sampleBalanced(tasks, difficulties, 99);
  assert.equal(all.problemIds.length, 10);
  assert.deepEqual(all.difficultyCounts, { Easy: 2, Medium: 5, Hard: 3 });
});

test('move a shared problem to cover a topic that would otherwise be skipped', () => {
  const tasks = [problem('1', ['A', 'C']), problem('2', ['B', 'C']), problem('3', ['A']) , problem('4', ['B'])];
  const draft = sampleTopics(tasks, ['A', 'B', 'C'], ['Hard'], 1);
  assert.equal(draft.matched, 3);
  for (const row of draft.coverage) {
    assert.equal(row.problemIds.length, 1);
    assert.ok(tasks.find(p => p.problemId === row.problemIds[0]).topics.includes(row.topic));
  }
});

test('prioritize breadth, retain missing topics, and never duplicate tasks when supply is limited', () => {
  const tasks = [problem('1', ['A','B']), problem('2', ['A','B'])];
  const draft = sampleTopics(tasks, ['A','B','C'], ['Hard'], 2);
  assert.equal(draft.satisfied, false);
  assert.deepEqual(draft.coverage.map(r => r.problemIds.length), [1,1,0]);
  assert.equal(draft.requested, 6);
  assert.equal(new Set(draft.problemIds).size, 2);
});
