import { test } from 'node:test';
import assert from 'node:assert/strict';
import { winningMargin, referenceSummary } from '../src/ui/winningMargin.ts';

test('The margin names the deciding metric even when the winner is slower', () => {
  assert.equal(winningMargin({ metric: 'usable', advantage: 12.5 }, 'Pi'),
    '12.5 percentage points more usable results than Pi.');
  assert.equal(winningMargin({ metric: 'time', advantage: 25 }, 'v2'), '25% less time per task than v2.');
});

test('The reference summary distinguishes missing tokens from a zero change', () => {
  assert.equal(referenceSummary({ timePct: 0, tokensPct: null, faster: 1, tasks: 3 }),
    '0% time · tokens unavailable · faster on 1/3 tasks');
});
