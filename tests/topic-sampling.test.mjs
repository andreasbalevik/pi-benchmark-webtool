import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sampleTopics, difficulties } from '../src/topic-sampling.mjs';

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
