import test from 'node:test';
import assert from 'node:assert/strict';
import { sleepIntervals, compactionStats, observations } from '../src/observations.mjs';
import { matchSamples, rankingExecutions, exclusionReason } from '../src/reports.mjs';

test('sleep requires an actual wake and respects time zones', () => {
  const intervals = sleepIntervals(`2026-12-19 05:42:19 +0100 Sleep  Entering Sleep state due to idle
2026-12-19 05:42:20 +0100 Wake Requests  Wake from timer
2026-12-19 05:58:56 +0100 DarkWake   DarkWake from Deep Idle
2026-12-19 06:00:00 +0100 Sleep  Entering Sleep state`);
  assert.deepEqual(intervals, [{start:Date.parse('2026-12-19T04:42:19Z'),end:Date.parse('2026-12-19T04:58:56Z')}]);
});

test('count only completed compactions and keep missing transcripts unknown', () => {
  const compaction = compactionStats([
    {type:'compaction_start'}, {type:'extension_ui_request'},
    {type:'compaction_end',aborted:true}, {type:'compaction_end',errorMessage:'failure'},
    {type:'compaction_end',result:{tokensBefore:900,estimatedTokensAfter:140,summary:'private'}},
  ].map(r => JSON.stringify(r)));
  assert.equal(compaction.events[2].estimatedTokensAfter,140);
  assert.equal(observations([{compaction}]).completed,1);
  assert.equal(observations([{compaction}]).unsuccessful,2);
  assert.equal(compactionStats([]),null);
  assert.equal(compactionStats(['broken']),null);
});

test('sleep cannot change quality or charge a replacement', () => {
  const bad = {status:'timed_out',attempt:1,environmentExclusion:{reason:'system_sleep'},durationMs:900000};
  const good = {status:'succeeded',attempt:2,durationMs:100};
  assert.equal(exclusionReason(bad),'system_sleep');
  assert.deepEqual(matchSamples([{samples:[{execution:bad,reason:'system_sleep'}]}],true),[[]]);
  assert.deepEqual(rankingExecutions([bad,good]),[good]);
});
