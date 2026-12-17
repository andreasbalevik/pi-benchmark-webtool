import { test } from 'node:test';
import assert from 'node:assert/strict';
import { winningMargin } from '../src/ui/winningMargin.ts';

const row = (score, median) => ({ score, duration: { median } });

test('the winning margin uses second place as baseline even when the winner is slower', () => {
  assert.equal(winningMargin(row(5, 200), row(6, 100), 'Pi'), '16.7% lower rank sum than Pi.');
});

test('equal ranks use the median time difference without rounding a narrow win to zero', () => {
  assert.equal(winningMargin(row(4, 75), row(4, 100), 'v2'), '25% lower median time than v2.');
  assert.equal(winningMargin(row(4, 9999), row(4, 10000), 'v2'), '<0.1% lower median time than v2.');
  assert.equal(winningMargin(row(4, 10), row(4, null), 'v2'), 'v2 placed second.');
});
