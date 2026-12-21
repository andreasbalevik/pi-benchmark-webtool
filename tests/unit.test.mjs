import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import assert from 'node:assert/strict';
import { formatTaskText } from '../src/corpus.mjs';
import { executionIdFor, summarizeExecutions, compareJob, partitionArchivedJobs, skillAndExtensionVersions, taskActivityStats, presetCoverage, skillVersionOrder, exclusionReason, sha256, snapshotKeyOf } from '../src/reports.mjs';
import { skillRootUsed } from '../src/pi-runner.mjs';
import { parseExamples, stubEntry, verifySolution } from '../src/verify.mjs';
import { inflateRawSync } from 'node:zlib';
import { zipArchive, crc32 } from '../src/zip.mjs';
import { planningJobs, remainingSlots, dashboardResults, taskResults, equalizationPlan, groupEqualizationPlan, firstIterationPerTask, minimumBasisPlan, groupMinimumBasisPlan, versionSource, projectedComparison } from '../src/dashboard.mjs';
import { parseSkillUrl, relaxSkillInvocation, newerSources, parseGlobalInstructionsUrl } from '../src/server.mjs';

test('formatter leetcode-task-text/v1 preserves text and sections exactly', () => {
  const problem = {
    description: 'Given an array.\nReturn indices.\n',
    examples: [{ example_num: 1, example_text: 'Input: [1,2]\nOutput: [0,1]\n' }],
    constraints: ['2 <= n', 'n <= 10'],
  };
  assert.equal(
    formatTaskText(problem),
    'Given an array.\nReturn indices.\n\nExample 1:\nInput: [1,2]\nOutput: [0,1]\n\nConstraints:\n2 <= n\nn <= 10\n',
  );
});

test('formatter omits empty example and constraint sections', () => {
  const problem = { description: 'Only text.', examples: [], constraints: [] };
  assert.equal(formatTaskText(problem), 'Only text.\n');
});

test('execution IDs are deterministic and distinct for identical-content configurations', () => {
  const a = executionIdFor('job-1', 'snapshot-a', 1, 1);
  assert.equal(a, executionIdFor('job-1', 'snapshot-a', 1, 1));
  assert.notEqual(a, executionIdFor('job-1', 'snapshot-b', 1, 1));
  assert.notEqual(a, executionIdFor('job-1', 'snapshot-a', 1, 2));
  assert.notEqual(a, executionIdFor('job-1', 'snapshot-a', 2, 1));
  assert.notEqual(a, executionIdFor('job-2', 'snapshot-a', 1, 1));
});

function succeeded(id, jobId, iteration, durationMs, ordinal = 1, sha = 'sha-task') {
  return {
    id, jobId, iteration, taskOrdinal: ordinal, status: 'succeeded',
    durationMs, inputProof: true, inputSha256: sha, configSnapshotId: 'c1',
  };
}

test('duration summary excludes timeout and computes median 3s for 2s and 4s', () => {
  const executions = [
    succeeded('e1', 'job-a', 1, 2000),
    succeeded('e2', 'job-a', 2, 4000),
    { ...succeeded('e3', 'job-a', 3, 60000), status: 'timed_out' },
  ];
  const byOrdinal = new Map([[1, { sha256: 'sha-task' }]]);
  const summary = summarizeExecutions(executions, byOrdinal);
  assert.equal(summary.duration.median, 3000);
  assert.equal(summary.duration.executionCount, 2);
  assert.equal(summary.duration.distinctIterationCount, 2);
  assert.equal(summary.duration.benchmarkEligible, true);
  assert.equal(summary.exclusions.timed_out, 1);
});

test('overall median over two problems and two iterations is 4s from four executions', () => {
  const executions = [
    succeeded('e1', 'job-a', 1, 2000, 1, 'sha-1'),
    succeeded('e2', 'job-a', 1, 6000, 2, 'sha-2'),
    succeeded('e3', 'job-a', 2, 2000, 1, 'sha-1'),
    succeeded('e4', 'job-a', 2, 6000, 2, 'sha-2'),
  ];
  const byOrdinal = new Map([[1, { sha256: 'sha-1' }], [2, { sha256: 'sha-2' }]]);
  const summary = summarizeExecutions(executions, byOrdinal);
  assert.equal(summary.duration.median, 4000);
  assert.equal(summary.duration.executionCount, 4);
  assert.equal(summary.duration.distinctIterationCount, 2);
});

test('input mismatch is incomplete and excluded even when succeeded', () => {
  const executions = [{ ...succeeded('e1', 'job-a', 1, 1000), inputSha256: 'other' }];
  const byOrdinal = new Map([[1, { sha256: 'sha-task' }]]);
  const summary = summarizeExecutions(executions, byOrdinal);
  assert.equal(summary.duration.executionCount, 0);
  assert.equal(summary.exclusions.incomplete, 1);
});

function fakeJob(id, { name = 'Sett A', modelId = 'fake/model-a', snapshotId = 'snap-1', sha = 'sha-1' } = {}) {
  return {
    id, createdAt: '2026-12-15T00:00:00.000Z', status: 'completed',
    taskSetSnapshot: {
      taskSetId: 'set-1', name,
      items: [{ ordinal: 1, problemId: '1', sha256: sha }],
    },
    configSnapshots: [{
      snapshotId, name: 'Cfg', provider: 'fake', modelId,
      conditionManifest: modelId === 'fake/model-a' ? '{"model":"a"}' : '{"model":"b"}',
    }],
    executions: [{
      id: `exec-${id}`, jobId: id, taskOrdinal: 1, problemId: '1', configSnapshotId: snapshotId,
      iteration: 1, status: 'succeeded', durationMs: 1000, inputProof: true, inputSha256: sha,
    }],
  };
}

test('execution ID includes attempt so retries get distinct IDs', () => {
  assert.notEqual(
    executionIdFor('job-1', 'snap-a', 1, 1, 1),
    executionIdFor('job-1', 'snap-a', 1, 1, 2),
  );
});

test('store migrates a pre-attempt executions table and preserves rows', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pi-bench-migrate-'));
  const file = path.join(dir, 'old.sqlite');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE executions (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL, batch_id TEXT NOT NULL,
    task_ordinal INTEGER NOT NULL, problem_id TEXT NOT NULL,
    config_snapshot_id TEXT NOT NULL, iteration INTEGER NOT NULL, status TEXT NOT NULL,
    input_sha256 TEXT NOT NULL, input_proof INTEGER, started_at TEXT, ended_at TEXT,
    duration_ms REAL, stop_reason TEXT, error TEXT, reason TEXT,
    usage_json TEXT, cost_json TEXT, workspace_path TEXT,
    UNIQUE (job_id, task_ordinal, config_snapshot_id, iteration)
  )`);
  old.prepare(`INSERT INTO executions (id, job_id, batch_id, task_ordinal, problem_id,
    config_snapshot_id, iteration, status, input_sha256) VALUES ('e1', 'j1', 'b1', 1, '1', 'c1', 1, 'failed', 'sha')`).run();
  old.close();

  const store = new Store(file);
  const migrated = store.getExecution('e1');
  assert.equal(migrated.status, 'failed');
  assert.equal(migrated.attempt, 1);
  assert.equal(store.slotLatest('j1').length, 1);
  store.close();
});

test('new singleton groups start with the plain-Pi reference', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pi-bench-ref-'));
  const store = new Store(path.join(dir, 'bench.sqlite'));
  const first = store.createPreset({ name: 'First', provider: 'fake', modelId: 'fake/model-a' });
  const members = store.getGroup(first.groupId).members;
  assert.equal(members.length, 2);
  assert.equal(members[0].name, 'Plain Pi (reference)');
  assert.equal(members[0].noExtensions, true);
  assert.equal(members[1].id, first.id);
  store.close();
});

test('restart recovery resumes waiting and running jobs and logs job state to a file', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pi-bench-recover-'));
  const store = new Store(path.join(dir, 'bench.sqlite'));
  const snapshot = { taskSetId: 'set-1', name: 'Set', items: [{ ordinal: 1, problemId: '1', sha256: 's1' }] };
  const makeJob = (id, createdAt) => {
    store.createJob(
      {
        id, taskSetId: 'set-1', taskSetSnapshot: snapshot,
        configSnapshots: [{ snapshotId: id + '-cfg', presetId: 'preset-x', name: 'X' }],
        conditionManifest: '{}', iterations: 1, plannedCount: 1, createdAt,
      },
      [{
        id: id + '-e1', jobId: id, batchId: id + '-b1', taskOrdinal: 1, problemId: '1',
        configSnapshotId: id + '-cfg', iteration: 1, inputSha256: 'sha', attempt: 1,
      }],
    );
  };
  makeJob('job-running', '2026-12-16T00:00:00.000Z');
  makeJob('job-waiting', '2026-12-16T01:00:00.000Z');
  store.db.prepare("UPDATE jobs SET status = 'running' WHERE id = 'job-running'").run();
  store.db.prepare("UPDATE executions SET status = 'running' WHERE id = 'job-running-e1'").run();
  store.db.prepare("UPDATE jobs SET needs_reconfirm = 1 WHERE id = 'job-waiting'").run();

  store.recoverInterrupted();

  const running = store.getJob('job-running');
  assert.equal(running.status, 'waiting');
  assert.equal(running.needsReconfirm, false);
  assert.equal(store.getExecution('job-running-e1').status, 'interrupted');
  assert.equal(store.getJob('job-waiting').needsReconfirm, false);
  assert.equal(store.nextWaitingJob().id, 'job-running');

  const lines = readFileSync(path.join(dir, 'job-log.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.ok(lines.some(l => l.event === 'job_created' && l.entityId === 'job-running'));
  assert.ok(lines.some(l => l.event === 'job_recovered' && l.entityId === 'job-running'));
  assert.ok(lines.some(l => l.event === 'recovery_complete' && l.resumed === 2));
  store.close();
});

test('archived jobs rejoin the visible set only when the same setup ran again', () => {
  const snapshot = { taskSetId: 'set-1', items: [{ ordinal: 1, problemId: '1', sha256: 's1' }] };
  const jobWith = (id, manifests, extra = {}) => ({
    id, status: 'completed', archivedAt: null, taskSetSnapshot: snapshot,
    configSnapshots: manifests.map((conditionManifest) => ({ conditionManifest })),
    ...extra,
  });
  const active = jobWith('active', ['m-a', 'm-b']);
  const twin = jobWith('archived-twin', ['m-b', 'm-a'], { archivedAt: '2026-01-01T00:00:00.000Z' });
  const orphan = jobWith('archived-orphan', ['m-x'], { archivedAt: '2026-01-01T00:00:00.000Z' });
  const runningArchived = jobWith('archived-running', ['m-a', 'm-b'], { status: 'running', archivedAt: '2026-01-01T00:00:00.000Z' });
  const { visible, archived } = partitionArchivedJobs([active, twin, orphan, runningArchived]);
  assert.deepEqual(visible.map((j) => j.id).sort(), ['active', 'archived-twin']);
  assert.deepEqual(archived.map((j) => j.id).sort(), ['archived-orphan', 'archived-running']);
});

test('reference sorts first in a group whose members predate it', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pi-bench-ref-'));
  const store = new Store(path.join(dir, 'bench.sqlite'));
  const first = store.createPreset({ name: 'First', provider: 'fake', modelId: 'fake/model-a' });
  const second = store.createPreset({ name: 'Second', provider: 'fake', modelId: 'fake/model-a' });
  const group = store.createGroup({ name: 'Gathered', provider: 'fake', modelId: 'fake/model-a' });
  store.deletePreset(group.members[0].id);
  store.updatePreset(first.id, { groupId: group.id });
  store.updatePreset(second.id, { groupId: group.id });
  store.createPreset({
    name: 'Plain Pi (reference)', noExtensions: true, groupId: group.id,
  });
  const names = store.getGroup(group.id).members.map((m) => m.name);
  assert.deepEqual(names, ['Plain Pi (reference)', 'First', 'Second']);
  store.close();
});

let cmpCounter = 0;
function cmpExec(configSnapshotId, ordinal, { status = 'succeeded', durationMs = 1000, iteration = 1, attempt = 1, usage = undefined } = {}) {
  const sha = 's' + ordinal;
  return {
    id: `cmp-exec-${cmpCounter++}`, jobId: 'job-1', taskOrdinal: ordinal, problemId: String(ordinal),
    configSnapshotId, iteration, attempt, status, durationMs,
    inputProof: status === 'succeeded', inputSha256: sha,
    ...(usage ? { usage } : {}),
  };
}
function cmpJob(configDefs, executions) {
  return {
    id: 'job-1', taskSetId: 'set-1', status: 'completed', createdAt: '2026-12-15T00:00:00.000Z',
    taskSetSnapshot: {
      taskSetId: 'set-1', name: 'Sett',
      items: [
        { ordinal: 1, problemId: '1', title: 'One', sha256: 's1' },
        { ordinal: 2, problemId: '2', title: 'Two', sha256: 's2' },
      ],
    },
    configSnapshots: configDefs.map((c) => ({ snapshotId: c.id, conditionManifest: '{}', name: c.name, provider: 'fake', modelId: c.modelId })),
    executions,
  };
}
const cfgA = { id: 'cfg-a', name: 'A', modelId: 'fake/model-a' };
const cfgB = { id: 'cfg-b', name: 'B', modelId: 'fake/model-a' };

test('compareJob numbers skill versions from the supplied global order', () => {
  const older = cmpJob([cfgA], [cmpExec('cfg-a', 1)]);
  older.id = 'older';
  older.createdAt = '2026-12-14T00:00:00.000Z';
  older.configSnapshots[0].skills = [{ path: 'myskill/SKILL.md', sha256: 'aaa' }];
  const newer = cmpJob([cfgA], [cmpExec('cfg-a', 1)]);
  newer.configSnapshots[0].skills = [{ path: 'myskill/SKILL.md', sha256: 'bbb' }];
  const order = skillVersionOrder([older, newer]);
  assert.equal(compareJob(newer, order).configurations[0].skillVersions[0].version, 2);
  assert.equal(compareJob(newer).configurations[0].skillVersions[0].version, 1);
});

test('comparison: repeated tasks with equal completion are decided by time', () => {
  const job = cmpJob([cfgA, cfgB], [
    cmpExec('cfg-a', 1, { durationMs: 1000 }), cmpExec('cfg-a', 2, { durationMs: 1000 }),
    cmpExec('cfg-b', 1, { durationMs: 3000 }), cmpExec('cfg-b', 2, { durationMs: 3000 }),
  ]);
  job.executions.push(...job.executions.map(e => ({ ...e, id: e.id + '-2', iteration: 2 })));
  const result = compareJob(job);
  assert.equal(result.comparison.leaderSnapshotId, 'cfg-a');
  assert.equal(result.comparison.winnerSnapshotId, null);
  assert.equal(result.comparison.reason, 'score');
  assert.equal(result.comparison.medianDiffPct, 66.7);
  assert.equal(result.comparison.level, 'benchmark');
});

test('comparison: finished job normalizes slots where a configuration failed', () => {
  const executions = [
    cmpExec('cfg-a', 1, { durationMs: 500 }), cmpExec('cfg-a', 2, { status: 'failed', durationMs: 500 }),
    cmpExec('cfg-b', 1, { durationMs: 9000 }), cmpExec('cfg-b', 2, { durationMs: 9000 }),
  ];
  const result = compareJob(cmpJob([cfgA, cfgB], executions));
  // Slot (task 2, iter 1) is removed for both configurations: equal basis,
  // a single remaining measurement cannot establish a winner.
  assert.equal(result.normalization.applied, true);
  assert.deepEqual(result.normalization.droppedSlots.map((s) => [s.ordinal, s.iteration]), [[2, 1]]);
  assert.deepEqual(result.normalization.droppedExecutionIds, [executions[3].id]);
  assert.equal(result.comparison.winnerSnapshotId, null);
  assert.equal(result.comparison.level, 'preview');
  assert.equal(result.comparison.successDiff, 0);
  const byId = Object.fromEntries(result.configurations.map((c) => [c.snapshotId, c]));
  assert.equal(byId['cfg-a'].successful, 1);
  assert.equal(byId['cfg-a'].planned, 1);
  assert.equal(byId['cfg-a'].normalizedOut, 0);
  assert.equal(byId['cfg-a'].statusCounts.failed, 1);
  assert.equal(byId['cfg-b'].successful, 1);
  assert.equal(byId['cfg-b'].planned, 1);
  assert.equal(byId['cfg-b'].normalizedOut, 1);
  assert.equal(byId['cfg-b'].exclusions.normalized, 1);
  assert.equal(result.perProblem[1].normalizedOut, true);
  assert.equal(result.perProblem[1].medians['cfg-a'], null);
  assert.equal(result.perProblem[1].medians['cfg-b'], null);
});

test('comparison: unfinished job is not normalized', () => {
  const job = cmpJob([cfgA, cfgB], [
    cmpExec('cfg-a', 1, { durationMs: 500 }), cmpExec('cfg-a', 2, { status: 'failed', durationMs: 500 }),
    cmpExec('cfg-b', 1, { durationMs: 9000 }), cmpExec('cfg-b', 2, { durationMs: 9000 }),
  ]);
  const result = compareJob({ ...job, status: 'running' });
  assert.equal(result.normalization.applied, false);
  assert.equal(result.comparison.winnerSnapshotId, null);
  assert.equal(result.comparison.level, 'observations');
});

test('comparison: fully successful job is not normalized', () => {
  const job = cmpJob([cfgA, cfgB], [
    cmpExec('cfg-a', 1, { durationMs: 500 }), cmpExec('cfg-a', 2, { durationMs: 500 }),
    cmpExec('cfg-b', 1, { durationMs: 9000 }), cmpExec('cfg-b', 2, { durationMs: 9000 }),
  ]);
  const result = compareJob(job);
  assert.equal(result.normalization.applied, false);
  assert.deepEqual(result.normalization.droppedSlots, []);
});

test('comparison: identical completion and median is a tie', () => {
  const job = cmpJob([cfgA, cfgB], [
    cmpExec('cfg-a', 1), cmpExec('cfg-a', 2),
    cmpExec('cfg-b', 1), cmpExec('cfg-b', 2),
  ]);
  const result = compareJob(job);
  assert.equal(result.comparison.winnerSnapshotId, null);
  assert.equal(result.comparison.reason, 'tie');
});

test('comparison: a large time saving outweighs a tiny token and spread difference', () => {
  const job = cmpJob([cfgA, cfgB], [
    cmpExec('cfg-a', 1, { durationMs: 1000, usage: { totalTokens: 1001 } }),
    cmpExec('cfg-a', 1, { iteration: 2, durationMs: 1002, usage: { totalTokens: 1001 } }),
    cmpExec('cfg-b', 1, { durationMs: 10000, usage: { totalTokens: 1000 } }),
    cmpExec('cfg-b', 1, { iteration: 2, durationMs: 10001, usage: { totalTokens: 1000 } }),
  ]);
  const result = compareJob(job);
  assert.equal(result.comparison.leaderSnapshotId, 'cfg-a');
  assert.equal(result.comparison.winnerSnapshotId, null);
  assert.equal(result.configurations[0].decision.metric, 'time');
  assert.deepEqual(result.comparison.scores, { 'cfg-a': 0, 'cfg-b': 1 });
});

test('comparison: a single configuration has no winner', () => {
  const job = cmpJob([cfgA], [cmpExec('cfg-a', 1), cmpExec('cfg-a', 2)]);
  const result = compareJob(job);
  assert.equal(result.comparison.winnerSnapshotId, null);
  assert.equal(result.comparison.reason, 'single');
});

test('comparison: head-to-head counts per-problem wins', () => {
  const job = cmpJob([cfgA, cfgB], [
    cmpExec('cfg-a', 1, { durationMs: 100 }), cmpExec('cfg-a', 2, { durationMs: 9000 }),
    cmpExec('cfg-b', 1, { durationMs: 5000 }), cmpExec('cfg-b', 2, { durationMs: 200 }),
  ]);
  const result = compareJob(job);
  assert.equal(result.headToHead.problemsCompared, 2);
  assert.equal(result.headToHead.wins['cfg-a'], 1);
  assert.equal(result.headToHead.wins['cfg-b'], 1);
  assert.equal(result.perProblem[0].winnerSnapshotId, 'cfg-a');
  assert.equal(result.perProblem[1].winnerSnapshotId, 'cfg-b');
});

function comboJob(id, { refSnapshotId, otherSnapshotId, otherName, otherManifest, refDurationMs, otherDurationMs }) {
  const sha = 'sha-task-1';
  const exec = (suffix, configSnapshotId, durationMs) => ({
    id: `exec-${id}-${suffix}`, jobId: id, taskOrdinal: 1, problemId: '1583',
    configSnapshotId, iteration: 1, attempt: 1, status: 'succeeded',
    durationMs, inputProof: true, inputSha256: sha,
  });
  return {
    id, createdAt: '2026-12-16T00:00:00.000Z', status: 'completed', plannedCount: 2,
    taskSetSnapshot: {
      taskSetId: 'set-hard', name: 'Hard',
      items: [{ ordinal: 1, problemId: '1583', title: 'Paint House III', sha256: sha }],
    },
    configSnapshots: [
      { snapshotId: refSnapshotId, presetId: 'preset-ref', noExtensions: true, name: 'Plain Pi (reference)', provider: 'fake', modelId: 'fake/m', conditionManifest: '{"ref":true}' },
      { snapshotId: otherSnapshotId, presetId: `preset-${otherName}`, name: otherName, provider: 'fake', modelId: 'fake/m', conditionManifest: otherManifest },
    ],
    executions: [
      exec('ref', refSnapshotId, refDurationMs),
      exec('other', otherSnapshotId, otherDurationMs),
    ],
  };
}

test('zip archive round-trips entries through inflate', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  const transcript = 'line1\nline2\n'.repeat(100);
  const zip = zipArchive([
    { name: 'manifest.json', data: Buffer.from('{"a":1}') },
    { name: 'task-07/transcript.jsonl', data: Buffer.from(transcript) },
  ]);
  const found = [];
  let off = 0;
  while (zip.readUInt32LE(off) === 0x04034b50) {
    const compressedSize = zip.readUInt32LE(off + 18);
    const nameLen = zip.readUInt16LE(off + 26);
    const extraLen = zip.readUInt16LE(off + 28);
    const name = zip.subarray(off + 30, off + 30 + nameLen).toString();
    const data = inflateRawSync(zip.subarray(off + 30 + nameLen + extraLen, off + 30 + nameLen + extraLen + compressedSize));
    found.push([name, data.toString()]);
    off += 30 + nameLen + extraLen + compressedSize;
  }
  assert.deepEqual(found.map(([n]) => n), ['manifest.json', 'task-07/transcript.jsonl']);
  assert.equal(found[0][1], '{"a":1}');
  assert.equal(found[1][1], transcript);
  assert.ok(zip.includes(Buffer.from([0x50, 0x4b, 0x01, 0x02])));
});

test('skill versions are labelled by folder hash and keep separate pools', () => {
  const mk = (id, shaChar, durationMs) => {
    const job = comboJob(id, {
      refSnapshotId: `snap-ref-${id}`, otherSnapshotId: `snap-bal-${id}`,
      otherName: 'Pi + balevikit-guidelines', otherManifest: `{"skill":"balevikit","sha":"${shaChar}"}`,
      refDurationMs: 10000, otherDurationMs: durationMs,
    });
    job.configSnapshots[1].skills = [
      { path: 'balevikit-guidelines/SKILL.md', sha256: shaChar.repeat(64), content: `version ${shaChar}` },
      { path: 'balevikit-guidelines/agents/openai.yaml', sha256: `${shaChar}xyz`, content: 'policy' },
    ];
    job.createdAt = id === 'job-va' ? '2026-12-15T00:00:00.000Z' : '2026-12-17T00:00:00.000Z';
    return job;
  };
  const jobs = [mk('job-va', 'a', 8000), mk('job-vb', 'b', 4000)];
  const group = {
    id: 'g-version', name: 'Versions', createdAt: '2026-12-16T00:00:00.000Z',
    members: [{ id: 'preset-ref' }, { id: 'preset-Pi + balevikit-guidelines' }],
  };
  const [item] = dashboardResults(jobs, [group], group.id);
  const row = item.overall.rows.find((r) => r.id === 'preset-Pi + balevikit-guidelines');
  assert.equal(row.versions.rows.length, 2);
  for (const v of row.versions.rows) {
    assert.equal(v.skills.length, 1);
    assert.equal(v.skills[0].folder, 'balevikit-guidelines');
    assert.ok(!('content' in v.skills[0]));
  }
  assert.deepEqual(row.versions.rows.map((c) => c.skills[0].sha256).sort(), ['a'.repeat(64), 'b'.repeat(64)]);
  // Display versions number by first appearance: the older sha is v1.
  const bySha = Object.fromEntries(row.versions.rows.map((c) => [c.skills[0].sha256, c.skills[0].version]));
  assert.equal(bySha['a'.repeat(64)], 1);
  assert.equal(bySha['b'.repeat(64)], 2);
});

test('staged skills drop model-invocation blockers from frontmatter only', () => {
  const input = [
    '---',
    'name: balevikit-guidelines',
    'description: "Guidelines."',
    'disable-model-invocation: true',
    'allow_implicit_invocation: false',
    'allow-implicit-invocation: false',
    'license: Balevik',
    '---',
    '',
    '# Goal',
    'disable-model-invocation: true in body text stays.',
  ].join('\n');
  const relaxed = relaxSkillInvocation(input);
  const frontmatter = relaxed.split('---')[1];
  assert.ok(!frontmatter.includes('disable-model-invocation'));
  assert.ok(!frontmatter.includes('allow_implicit_invocation'));
  assert.ok(!frontmatter.includes('allow-implicit-invocation'));
  assert.ok(frontmatter.includes('name: balevikit-guidelines'));
  assert.ok(frontmatter.includes('license: Balevik'));
  assert.ok(relaxed.includes('disable-model-invocation: true in body text stays.'));
  assert.equal(relaxSkillInvocation('no frontmatter'), 'no frontmatter');
  assert.equal(relaxSkillInvocation('---\nname: x\n'), '---\nname: x\n');
  assert.equal(relaxSkillInvocation('---\nname: x\n---\nbody'), '---\nname: x\n---\nbody');
});

test('skill GitHub URLs parse to owner, repo, ref and folder', () => {
  assert.deepEqual(parseSkillUrl('https://github.com/andreasbalevik/copilot-skill/blob/main/skills/balevikit-guidelines/SKILL.md'), {
    owner: 'andreasbalevik', repo: 'copilot-skill', ref: 'main',
    folderPath: 'skills/balevikit-guidelines', folder: 'balevikit-guidelines',
    repoUrl: 'https://github.com/andreasbalevik/copilot-skill.git',
  });
  assert.equal(parseSkillUrl('https://github.com/multica-ai/andrej-karpathy-skills/tree/main/skills/karpathy-guidelines').folder, 'karpathy-guidelines');
  assert.equal(parseSkillUrl('https://github.com/multica-ai/andrej-karpathy-skills/tree/main/skills/karpathy-guidelines/').folder, 'karpathy-guidelines');
  assert.equal(parseSkillUrl('balevikit-developer'), null);
  assert.equal(parseSkillUrl('https://example.com/skills/x'), null);
  assert.equal(parseSkillUrl('https://github.com/andreasbalevik/copilot-skill/blob/main/../etc/SKILL.md'), null);
});

test('global instructions URLs parse to repo, ref and file path', () => {
  assert.deepEqual(parseGlobalInstructionsUrl('https://github.com/andreasbalevik/copilot-skill/blob/main/.github/copilot-instructions.md'), {
    owner: 'andreasbalevik', repo: 'copilot-skill', ref: 'main',
    filePath: '.github/copilot-instructions.md',
    repoUrl: 'https://github.com/andreasbalevik/copilot-skill.git',
    source: 'https://github.com/andreasbalevik/copilot-skill',
    url: 'https://github.com/andreasbalevik/copilot-skill/blob/main/.github/copilot-instructions.md',
  });
  assert.equal(parseGlobalInstructionsUrl('https://github.com/o/r/blob/main/AGENTS.md').filePath, 'AGENTS.md');
  assert.equal(parseGlobalInstructionsUrl(''), null);
  assert.equal(parseGlobalInstructionsUrl('https://example.com/AGENTS.md'), null);
  assert.equal(parseGlobalInstructionsUrl('https://github.com/o/r/tree/main/AGENTS.md'), null);
  assert.equal(parseGlobalInstructionsUrl('https://github.com/o/r/blob/main/../AGENTS.md'), null);
  assert.deepEqual(parseGlobalInstructionsUrl('file:///tmp/repo#AGENTS.md'), {
    repoUrl: '/tmp/repo', ref: null, filePath: 'AGENTS.md', source: '/tmp/repo', url: 'file:///tmp/repo#AGENTS.md',
  });
});

test('comparison preview: running job reports partial figures without normalization', () => {
  const job = cmpJob([cfgA, cfgB], [
    cmpExec('cfg-a', 1, { durationMs: 1000 }),
    cmpExec('cfg-a', 2, { status: 'running', durationMs: null }),
    cmpExec('cfg-b', 1, { durationMs: 3000 }),
    cmpExec('cfg-b', 2, { status: 'planned', durationMs: null }),
  ]);
  job.status = 'running';
  const result = compareJob(job);
  assert.equal(result.status, 'running');
  const a = result.configurations.find((c) => c.snapshotId === 'cfg-a');
  assert.equal(a.successful, 1);
  assert.equal(a.planned, 2);
  assert.equal(a.duration.median, 1000);
  assert.equal(result.normalization.applied, false);
});

test('comparison aggregates token usage and cost over eligible executions', () => {
  const job = cmpJob([cfgA], [
    { ...cmpExec('cfg-a', 1, { durationMs: 1000 }), usage: { input: 100, output: 50, cacheRead: 10, cacheWrite: 0, totalTokens: 160 }, cost: { total: 0.25 } },
    { ...cmpExec('cfg-a', 2, { durationMs: 2000 }), usage: { input: 200, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 300 }, cost: { total: 0.75 } },
  ]);
  const result = compareJob(job);
  const a = result.configurations[0];
  assert.deepEqual(a.usage, {
    basis: 'eligible_executions', executions: 2, input: 300, output: 150,
    cacheRead: 10, cacheWrite: 0, total: 460, meanPerExecution: 230,
  });
  assert.equal(a.cost.total, 1);
  assert.equal(a.cost.meanPerExecution, 0.5);
});

test('skillAndExtensionVersions numbers versions by first appearance and keeps frozen content', () => {
  const job = (id, createdAt, cfg) => ({
    id,
    createdAt,
    configSnapshots: [cfg],
    executions: [{ id: `exec-${id}`, configSnapshotId: cfg.snapshotId, createdAt }],
  });
  const cfg = (snapshotId, skills, extensions) => ({ snapshotId, skills, extensions });
  const jobs = [
    job('j1', '2026-01-01T00:00:00Z', cfg('s1',
      [{ path: 'myskill/SKILL.md', sha256: 'aaa', content: 'one\ntwo' }],
      [{ path: 'packages/myext/index.ts', sha256: 'eee', content: 'old ext' }])),
    job('j2', '2026-01-02T00:00:00Z', cfg('s2',
      [{ path: 'myskill/SKILL.md', sha256: 'bbb', content: 'one\nchanged' }],
      [{ path: 'packages/myext/index.ts', sha256: 'fff', content: 'new ext' }])),
    job('j3', '2026-01-03T00:00:00Z', cfg('s3',
      [{ path: 'myskill/SKILL.md', sha256: 'aaa', content: 'one\ntwo' }],
      [])),
  ];
  jobs[0].configSnapshots[0].revisions = [{ source: 'https://github.com/o/r', commit: 'aaaa111122223333444455556666777788889999', path: 'skills/myskill' }];
  jobs[1].configSnapshots[0].revisions = [{ source: 'https://github.com/o/r', commit: 'bbbb111122223333444455556666777788889999', path: 'skills/myskill' }];
  jobs[0].configSnapshots[0].packagesResolved = [{ source: 'https://github.com/o/myext', slug: 'myext', commit: 'cccc111122223333444455556666777788889999' }];
  const { skills, extensions } = skillAndExtensionVersions(jobs);
  assert.equal(skills.length, 1);
  assert.equal(skills[0].name, 'myskill');
  assert.deepEqual(skills[0].versions.map((v) => [v.version, v.sha256, v.content]), [
    [1, 'aaa', 'one\ntwo'],
    [2, 'bbb', 'one\nchanged'],
  ]);
  assert.equal(skills[0].versions[1].executionId, 'exec-j2');
  assert.equal(extensions.length, 1);
  assert.deepEqual(extensions[0].versions.map((v) => v.version), [1, 2]);
  assert.match(extensions[0].versions[1].content, /new ext/);
  assert.equal(skills[0].versions[0].commit, 'aaaa111122223333444455556666777788889999');
  assert.equal(skills[0].versions[0].source, 'https://github.com/o/r');
  assert.equal(skills[0].versions[1].commit, 'bbbb111122223333444455556666777788889999');
  assert.equal(extensions[0].versions[0].commit, 'cccc111122223333444455556666777788889999');
  assert.equal(extensions[0].versions[1].commit, null);
});

function dashboardJob(id, version, duration, set = 'set-hard') {
  const job = comboJob(id, {
    refSnapshotId: id + '-ref', otherSnapshotId: id + '-variant',
    otherName: 'Candidate', otherManifest: '{"candidate":true}',
    refDurationMs: 5000, otherDurationMs: duration,
  });
  // Version identity follows skill content, so the fixture version rides
  // in the candidate's skill file hash, not in the manifest.
  job.configSnapshots[1].skills = [
    { path: 'candidate/SKILL.md', sha256: `sha-v${version}`, content: `skill version ${version}` },
  ];
  job.taskSetSnapshot.taskSetId = set;
  job.iterations = 2;
  job.plannedCount = 4;
  job.executions.push(...job.executions.map(e => ({ ...e, id: e.id + '-2', iteration: 2 })));
  return job;
}

const dashboardGroup = { id: 'group-a', name: 'Group A', members: [{ id: 'preset-ref' }, { id: 'preset-Candidate' }] };

test('Dashboard selects the faster older version on shared iterations and ranks presets once', () => {
  const first = dashboardJob('a', 1, 1000);
  const second = dashboardJob('b', 2, 7000);
  second.configSnapshots[1].name = 'Renamed';
  const extra = dashboardJob('c', 2, 5, 'unmatched');
  extra.configSnapshots[1].name = 'Renamed';
  const jobs = [first, second, extra];
  const original = structuredClone(jobs);
  const [group] = dashboardResults(jobs, [dashboardGroup], 'group-a');
  assert.equal(group.taskSets.length, 2);
  assert.equal(group.overall.rows.length, 2);
  // Versions are independent: the Candidate row ranks only the selected
  // version (job a, two iterations), not pooled samples from every version.
  assert.equal(group.overall.iterations, 2);
  assert.equal(group.overall.leaderId, 'preset-Candidate');
  assert.equal(group.overall.winnerId, null);
  const candidate = group.overall.rows.find(row => row.id === 'preset-Candidate');
  assert.equal(candidate.version, 1);
  assert.equal(candidate.name, 'Renamed');
  assert.equal(candidate.versions.rows.length, 2);
  assert.equal(candidate.versions.rows[1].duration.median, 7000);
  const [older, newer] = candidate.versions.rows;
  assert.equal(older.reference.timeDelta, -80);
  assert.equal(newer.reference.timeDelta, 100 * 2000 / 7000);
  assert.equal(older.reference.tasks, 1);
  assert.deepEqual(older.record, { wins: 1, draws: 0, losses: 0 });
  assert.deepEqual(newer.record, { wins: 0, draws: 0, losses: 1 });
  assert.equal(candidate.versions.rows[1].excluded, 2);
  // Matched basis follows the selected version only: job c ran the
  // unmatched set under the newer version, so its Plain Pi executions
  // are not part of the overall comparison.
  assert.deepEqual(group.overall.rows.find(row => row.id === 'preset-ref').executionIds, ['exec-a-ref', 'exec-a-ref-2', 'exec-b-ref', 'exec-b-ref-2']);
  assert.deepEqual(jobs, original);
});

test('presetCoverage counts latest succeeded slots per preset and task set', () => {
  const job = (id, createdAt, execs, snap) => ({
    id, createdAt,
    taskSetSnapshot: { taskSetId: 'set-1', items: [{ ordinal: 1 }, { ordinal: 2 }] },
    configSnapshots: [{ presetId: 'p1', snapshotId: snap }],
    executions: execs.map((e) => ({ configSnapshotId: snap, ...e })),
  });
  const jobs = [
    job('j1', '2026-01-01T00:00:00Z', [
      { taskOrdinal: 1, iteration: 1, status: 'succeeded' },
      { taskOrdinal: 2, iteration: 1, status: 'succeeded' },
      { taskOrdinal: 1, iteration: 2, status: 'succeeded' },
      { taskOrdinal: 2, iteration: 2, status: 'failed' },
    ], 's1'),
    job('j2', '2026-01-02T00:00:00Z', [
      { taskOrdinal: 2, iteration: 2, status: 'succeeded' },
    ], 's2'),
  ];
  const cov = presetCoverage(jobs, 'set-1', 2).get('p1');
  assert.equal(cov.totalSlots, 4);
  assert.equal(cov.coveredSlots, 4);
  assert.equal(cov.coverage, 1);
  assert.equal(cov.latestSnapshot.snapshotId, 's2');
  assert.equal(presetCoverage(jobs, 'other', 2).size, 0);
});

test('taskActivityStats aggregates durations and idle measures per problem', () => {
  const job = (id, executions) => ({
    id,
    taskSetSnapshot: {
      taskSetId: 'set-1', name: 'Set',
      items: [{ ordinal: 1, problemId: 'p1', frontendId: '1114', slug: 'print-in-order', title: 'Print in Order' }],
    },
    executions,
  });
  const jobs = [job('j1', [
    { taskOrdinal: 1, problemId: 'p1', status: 'succeeded', durationMs: 40000, activityStats: { maxIdleToolMs: 10000, maxIdleStreamingMs: 2000, medianToolMs: 3000, toolErrors: 1, testRuns: 2, reworkEdits: 1 }, qualityStats: { solutionLoc: 30, files: [] } },
    { taskOrdinal: 1, problemId: 'p1', status: 'succeeded', durationMs: 60000, activityStats: { maxIdleToolMs: 20000, maxIdleStreamingMs: 4000, medianToolMs: 5000, toolErrors: 3, testRuns: 4, reworkEdits: 2 }, qualityStats: { solutionLoc: 50, files: [] } },
    { taskOrdinal: 1, problemId: 'p1', status: 'timed_out', durationMs: 331000, activityStats: null },
  ])];
  const [stats] = taskActivityStats(jobs);
  assert.equal(stats.frontendId, '1114');
  assert.equal(stats.runs, 3);
  assert.equal(stats.succeeded, 2);
  assert.equal(stats.measuredRuns, 2);
  assert.equal(stats.medianDurationMs, 50000);
  assert.equal(stats.p90IdleToolMs, 20000);
  assert.equal(stats.p90IdleStreamingMs, 4000);
  assert.equal(stats.medianToolMs, 4000);
  assert.equal(stats.medianLoc, 40);
  assert.equal(stats.qualityRuns, 2);
  assert.equal(stats.medianToolErrors, 2);
  assert.equal(stats.medianTestRuns, 3);
  assert.equal(stats.medianReworkEdits, 1.5);
});

test('Dashboard rows carry median lines of code from measured executions', () => {
  const first = dashboardJob('a', 1, 1000);
  const second = dashboardJob('b', 1, 9000);
  for (const [job, loc, activityStats] of [
    [first, 30, { toolErrors: 1, testRuns: 2, reworkEdits: 1 }],
    [second, 50, { toolErrors: 3, testRuns: 4, reworkEdits: 2 }],
  ]) {
    for (const e of job.executions.filter((x) => x.configSnapshotId.endsWith('variant'))) {
      e.qualityStats = { solutionLoc: loc, files: [] };
      e.activityStats = activityStats;
    }
  }
  const [group] = dashboardResults([first, second], [dashboardGroup], 'group-a');
  const candidate = group.overall.rows.find(row => row.id === 'preset-Candidate');
  assert.equal(candidate.loc.median, 40);
  assert.equal(candidate.loc.executions, 4);
  assert.equal(candidate.process.toolErrors, 2);
  assert.equal(candidate.process.testRuns, 3);
  assert.equal(candidate.process.reworkEdits, 1.5);
  assert.equal(candidate.process.executions, 4);
});

test('Dashboard keeps one version when manifests differ only by absent default fields', () => {
  const first = dashboardJob('a', 1, 1000);
  const second = dashboardJob('b', 1, 9000);
  second.configSnapshots[1].conditionManifest = JSON.stringify({
    version: 1, includeContextFiles: false, noExtensions: false, noBuiltinTools: false,
    skills: [], extensions: [], packagesResolved: [],
  });
  const [group] = dashboardResults([first, second], [dashboardGroup], 'group-a');
  const candidate = group.overall.rows.find(row => row.id === 'preset-Candidate');
  assert.equal(candidate.versions.rows.length, 1);
  assert.equal(candidate.versions.rows[0].version, 1);
});

test('Dashboard version rows keep own samples when versions ran disjoint task sets', () => {
  const first = dashboardJob('a', 1, 1000);
  const second = dashboardJob('b', 2, 9000, 'unmatched');
  const [group] = dashboardResults([first, second], [dashboardGroup], 'group-a');
  const candidate = group.overall.rows.find(row => row.id === 'preset-Candidate');
  assert.equal(candidate.versions.comparable, false);
  assert.ok(candidate.versions.rows.every(row => row.executionIds?.length > 0));
});

test('Dashboard representative prefers a two-iteration version over a newer one-iteration version', () => {
  const oldJob = dashboardJob('a', 1, 1000);
  const newJob = dashboardJob('b', 2, 9000);
  newJob.executions = newJob.executions.filter(e => e.iteration === 1);
  newJob.taskSetSnapshot.items.push({ ordinal: 2, problemId: '1584', title: 'Other task', sha256: 'sha-task-2' });
  const otherExec = newJob.executions.find(e => e.configSnapshotId.endsWith('variant'));
  newJob.executions.push({ ...otherExec, id: 'exec-b-other-task2', taskOrdinal: 2, problemId: '1584', inputSha256: 'sha-task-2' });
  const refExec = newJob.executions.find(e => e.configSnapshotId.endsWith('ref'));
  newJob.executions.push({ ...refExec, id: 'exec-b-ref-task2', taskOrdinal: 2, problemId: '1584', inputSha256: 'sha-task-2' });
  const [group] = dashboardResults([oldJob, newJob], [dashboardGroup], 'group-a');
  const candidate = group.overall.rows.find(row => row.id === 'preset-Candidate');
  assert.equal(candidate.version, 1);
  assert.equal(group.overall.comparable, true);
});

test('Task leaderboard pools preset versions across groups and names the best solver', () => {
  const first = dashboardJob('a', 1, 1000);
  const second = dashboardJob('b', 2, 7000);
  const tasks = taskResults([first, second], [dashboardGroup]);
  assert.equal(tasks.length, 1);
  const [task] = tasks;
  assert.equal(task.report.comparable, true);
  assert.equal(task.report.rows.length, 3);
  assert.equal(task.report.rows[0].name, 'Candidate · Group A');
  assert.equal(task.report.rows[0].version, 1);
  assert.equal(task.report.leaderId, task.report.rows[0].id);
  assert.equal(task.report.winnerId, null);
  assert.ok(task.report.rows[0].executionIds.length > 0);
  const scores = task.report.rows.map(r => r.score);
  assert.deepEqual(scores, [...scores].sort((x, y) => x - y));
});

test('Task leaderboard shows fastest first but no winner after one iteration', () => {
  const first = dashboardJob('a', 1, 1000);
  const second = dashboardJob('b', 2, 7000);
  for (const job of [first, second]) job.executions = job.executions.filter(e => e.iteration === 1);
  const [task] = taskResults([first, second], []);
  assert.equal(task.report.comparable, true);
  assert.equal(task.report.winnerId, null);
  assert.equal(task.report.rows[0].duration.median, 1000);
});

test('Equalization plan finds the tests a preset version lacks in a shared task set', () => {
  const first = dashboardJob('a', 1, 1000);
  const second = dashboardJob('b', 2, 7000);
  second.executions = second.executions.filter(e => e.iteration === 1);
  const plan = equalizationPlan([first, second], [dashboardGroup], 'group-a', 'preset-Candidate');
  assert.deepEqual(plan.entries.map(e => [e.version, e.missingCount]), [[2, 1]]);
  assert.deepEqual(plan.entries[0].missing, [{ ordinal: 1, iteration: 2 }]);
  assert.equal(plan.entries[0].recommended, true);
  assert.equal(plan.entries[0].reason, 'newest');
  const source = versionSource([first, second], [dashboardGroup], 'group-a', 'preset-Candidate',
    plan.entries[0].versionId, plan.entries[0].setKey);
  assert.equal(source.snapshot.name, 'Candidate');
  assert.equal(source.snapshot.presetId, 'preset-Candidate');
  assert.equal(source.taskSetSnapshot.items.length, 1);
  assert.equal(source.taskSetId, 'set-hard');
});

test('Equalization plan skips outdated versions but keeps newest and close ones', () => {
  const withIter3 = job => {
    job.executions.push(...job.executions.filter(e => e.iteration === 2).map(e => ({ ...e, id: e.id + '-3', iteration: 3 })));
    return job;
  };
  // Close contest: v1 is mid-ranked in a comparable ranking, v3 is newest.
  const closePlan = equalizationPlan([
    dashboardJob('a', 1, 4500),
    withIter3(dashboardJob('b', 2, 9000)),
    dashboardJob('c', 3, 4000),
  ], [dashboardGroup], 'group-a', 'preset-Candidate');
  assert.deepEqual(closePlan.entries.map(e => [e.version, e.recommended, e.reason]),
    [[1, true, 'close'], [3, true, 'newest']]);

  // Clearly worst and superseded: v1 ranks last by a wide margin.
  const outdatedPlan = equalizationPlan([
    dashboardJob('a', 1, 9000),
    withIter3(dashboardJob('b', 2, 4000)),
    dashboardJob('c', 3, 5000),
  ], [dashboardGroup], 'group-a', 'preset-Candidate');
  assert.deepEqual(outdatedPlan.entries.map(e => [e.version, e.recommended, e.reason]),
    [[1, false, 'outdated'], [3, true, 'newest']]);

  // Not comparable at all: only the newest version is worth equalizing.
  const sparse = [dashboardJob('a', 1, 10000), dashboardJob('b', 2, 5000), dashboardJob('c', 3, 1000)];
  sparse[0].executions = sparse[0].executions.filter(e => e.iteration === 1);
  sparse[2].executions = sparse[2].executions.filter(e => e.iteration === 1);
  const sparsePlan = equalizationPlan(sparse, [dashboardGroup], 'group-a', 'preset-Candidate');
  assert.deepEqual(sparsePlan.entries.map(e => [e.version, e.recommended, e.reason]),
    [[1, false, 'outdated'], [3, true, 'newest']]);
});

test('versionSource finds the version snapshot and task set independently', () => {
  const jobs = [
    dashboardJob('a', 1, 1000),
    dashboardJob('c', 3, 500, 'unmatched'),
  ];
  const plan = minimumBasisPlan(jobs, [dashboardGroup], 'group-a', 'preset-Candidate');
  const newest = plan.versions.find(v => v.isNewest);
  const source = versionSource(jobs, [dashboardGroup], 'group-a', 'preset-Candidate', newest.versionId, plan.primarySet.setKey);
  assert.ok(source, 'snapshot for a version measured in another task set must be found');
  assert.equal(source.snapshot.presetId, 'preset-Candidate');
  assert.equal(source.taskSetSnapshot.taskSetId, 'set-hard');
});

test('Dashboard shows the newest version beside the representative with shared-test delta', () => {
  const first = dashboardJob('a', 1, 1000);
  const second = dashboardJob('b', 2, 2000);
  second.executions = second.executions.filter(e => e.iteration === 2);
  const [group] = dashboardResults([first, second], [dashboardGroup], 'group-a');
  const candidate = group.overall.rows.find(r => r.id === 'preset-Candidate');
  assert.equal(candidate.version, 1);
  assert.equal(candidate.newest.version, 2);
  assert.equal(candidate.newest.sharedExecutions, 1);
  assert.equal(candidate.newest.deltaPct, 100);

  const disjoint = dashboardJob('b', 2, 2000, 'unmatched');
  disjoint.executions = disjoint.executions.filter(e => e.iteration === 1);
  const [disjointGroup] = dashboardResults([dashboardJob('a', 1, 1000), disjoint], [dashboardGroup], 'group-a');
  const disjointCandidate = disjointGroup.overall.rows.find(r => r.id === 'preset-Candidate');
  assert.equal(disjointCandidate.newest.version, 2);
  assert.equal(disjointCandidate.newest.sharedExecutions, 0);
  assert.equal(disjointCandidate.newest.deltaPct, null);
});

test('Minimum basis picks the strongest task set and five-round gaps', () => {
  const third = dashboardJob('c', 3, 500, 'unmatched');
  third.executions = third.executions.filter(e => e.iteration === 1);
  const jobs = [
    dashboardJob('a', 1, 1000),
    dashboardJob('b', 2, 7000),
    third,
  ];
  const plan = minimumBasisPlan(jobs, [dashboardGroup], 'group-a', 'preset-Candidate');
  assert.equal(plan.primarySet.taskCount, 1);
  assert.equal(plan.newestVersion, 3);
  const byVersion = Object.fromEntries(plan.versions.map(v => [v.version, v]));
  assert.equal(byVersion[1].coveragePct, 0);
  assert.equal(byVersion[1].missingCount, 3);
  assert.equal(byVersion[3].coveragePct, 0);
  assert.equal(byVersion[3].isNewest, true);
  assert.deepEqual(byVersion[3].missing, [1,2,3,4,5].map(iteration => ({ ordinal: 1, iteration })));

  const groupPlan = groupMinimumBasisPlan(jobs, [dashboardGroup], 'group-a');
  assert.equal(groupPlan.primarySet.taskCount, 1);
  const byPreset = Object.fromEntries(groupPlan.presets.map(p => [p.presetId, p]));
  assert.equal(byPreset['preset-ref'].coveragePct, 0);
  assert.equal(byPreset['preset-Candidate'].version, 3);
  assert.equal(byPreset['preset-Candidate'].coveragePct, 0);
  assert.equal(byPreset['preset-Candidate'].missingCount, 5);
});

test('Minimum basis gives an unmeasured group configuration the group basis', () => {
  const group = {
    id: 'group-a', name: 'Group A',
    members: [{ id: 'preset-ref' }, { id: 'preset-Candidate' }, { id: 'preset-new', name: 'Newby' }],
  };
  const jobs = [dashboardJob('a', 1, 1000), dashboardJob('b', 2, 7000)];

  const plan = minimumBasisPlan(jobs, [group], 'group-a', 'preset-new');
  assert.equal(plan.primarySet.taskCount, 1);
  assert.equal(plan.versions.length, 1);
  assert.equal(plan.versions[0].versionId, null);
  assert.equal(plan.versions[0].unmeasured, true);
  assert.equal(plan.versions[0].coveragePct, 0);
  assert.deepEqual(plan.versions[0].missing, [1,2,3,4,5].map(iteration => ({ ordinal: 1, iteration })));

  const groupPlan = groupMinimumBasisPlan(jobs, [group], 'group-a');
  const fresh = groupPlan.presets.find(p => p.presetId === 'preset-new');
  assert.equal(fresh.unmeasured, true);
  assert.equal(fresh.presetName, 'Newby');
  assert.equal(fresh.missingCount, 5);

  const source = versionSource(jobs, [group], 'group-a', 'preset-new', null, plan.primarySet.setKey);
  assert.equal(source.snapshot, null);
  assert.equal(source.taskSetSnapshot.taskSetId, 'set-hard');
});

test('Minimum basis references queued jobs that cover the gaps', () => {
  const first = dashboardJob('a', 1, 1000);
  const second = dashboardJob('b', 2, 7000);
  second.executions = second.executions.filter(e => e.iteration === 1);
  const third = dashboardJob('c', 3, 500);
  third.executions = third.executions.filter(e => e.iteration === 1);
  const pending = dashboardJob('p', 2, 7000);
  pending.status = 'waiting';
  pending.executions = pending.executions.filter(e => e.iteration === 2).map(e => ({ ...e, status: 'planned' }));
  const jobs = [first, second, third, pending];

  const plan = minimumBasisPlan(jobs, [dashboardGroup], 'group-a', 'preset-Candidate');
  const v2 = plan.versions.find(v => v.version === 2);
  assert.equal(v2.missingCount, 4);
  assert.equal(v2.pendingCount, 1);
  assert.deepEqual(v2.pendingJobIds, ['p']);
  const v1 = plan.versions.find(v => v.version === 1);
  assert.equal(v1.missingCount, 3);
  assert.equal(v1.pendingCount, 0);
  // A pending job for v2 must not count toward v3's gap on the same slot.
  const v3 = plan.versions.find(v => v.version === 3);
  assert.equal(v3.missingCount, 4);
  assert.equal(v3.pendingCount, 0);
  assert.deepEqual(v3.pendingJobIds, []);

  const groupPlan = groupMinimumBasisPlan(jobs, [dashboardGroup], 'group-a');
  const candidate = groupPlan.presets.find(p => p.presetId === 'preset-Candidate');
  assert.equal(candidate.version, 3);
  assert.equal(candidate.pendingCount, 0);
  assert.deepEqual(candidate.pendingJobIds, []);
});

test('A different model does not start a new version for the same skill content', () => {
  const first = dashboardJob('a', 1, 1000);
  const otherModel = dashboardJob('b', 1, 2000);
  otherModel.configSnapshots[1].modelId = 'fake/other';
  otherModel.configSnapshots[1].provider = 'fake';
  const jobs = [first, otherModel];

  const [group] = dashboardResults(jobs, [dashboardGroup], 'group-a');
  const candidate = group.overall.rows.find(r => r.id === 'preset-Candidate');
  assert.equal(candidate.versions.rows.length, 1);
  assert.equal(candidate.version, 1);
  // Samples pool across models within the one skill version.
  assert.equal(candidate.versions.rows[0].duration.median, 1500);

  const plan = minimumBasisPlan(jobs, [dashboardGroup], 'group-a', 'preset-Candidate');
  assert.equal(plan.newestVersion, 1);
  assert.equal(plan.versions.length, 1);
  assert.equal(plan.versions[0].coveragePct, 0);
  assert.deepEqual(plan.versions[0].missing, [{ ordinal: 1, iteration: 5 }]);
});

test('Dashboard model labels come from measured snapshots, not the group model', () => {
  const other = dashboardJob('x', 1, 1000);
  other.configSnapshots.forEach(c => { c.modelId = 'fake/other-model'; });
  const [group] = dashboardResults([other], [dashboardGroup], 'group-a');
  assert.equal(group.modelId, 'fake/other-model');
  assert.deepEqual(group.taskSets[0].modelIds, ['fake/other-model']);
});

test('Group minimum basis can be forced to one task set', () => {
  const jobs = [
    dashboardJob('a', 1, 1000, 'unmatched'),
    dashboardJob('b', 2, 2000),
    dashboardJob('c', 3, 3000),
  ];
  const unmatchedKey = sha256(snapshotKeyOf(jobs[0].taskSetSnapshot));
  const forced = groupMinimumBasisPlan(jobs, [dashboardGroup], 'group-a', unmatchedKey);
  assert.equal(forced.primarySet.setKey, unmatchedKey);
  assert.equal(forced.primarySet.taskCount, 1);
  const byPreset = Object.fromEntries(forced.presets.map(p => [p.presetId, p]));
  assert.equal(byPreset['preset-ref'].coveragePct, 0);
  assert.equal(byPreset['preset-Candidate'].version, 3);
  assert.equal(byPreset['preset-Candidate'].provider, 'fake');
  assert.equal(byPreset['preset-Candidate'].modelId, 'fake/m');
  assert.equal(byPreset['preset-Candidate'].coveragePct, 0);
  assert.equal(byPreset['preset-Candidate'].missingCount, 5);

  const unknown = groupMinimumBasisPlan(jobs, [dashboardGroup], 'group-a', 'no-such-set');
  assert.equal(unknown.primarySet, null);
});

test('Preset version numbers are canonical across scoped pools', () => {
  const second = dashboardJob('b', 2, 2000);
  second.executions = second.executions.filter(e => e.iteration === 1);
  const jobs = [
    dashboardJob('a', 1, 1000, 'unmatched'),
    second,
    dashboardJob('c', 3, 3000),
  ];
  const running = dashboardJob('r', 3, 3000);
  running.status = 'running';
  const all = [...jobs, running];

  const [group] = dashboardResults(all, [dashboardGroup], 'group-a');
  const candidate = group.overall.rows.find(r => r.id === 'preset-Candidate');
  assert.deepEqual(candidate.versions.rows.map(r => r.version).sort(), [1, 2, 3]);

  // The projection pools only the running job's task set, where version 1
  // never ran. Numbering inside that pool would label version 3 as v2.
  const projection = projectedComparison(all, [dashboardGroup], 'group-a', 'r');
  const row = projection.rows.find(r => r.preset === 'preset-Candidate' && r.provisional);
  assert.equal(row.version, 3);
  assert.equal(row.version, candidate.versions.rows.find(r => r.version === 3).version);
});

test('A version measured under two models carries both models', () => {
  const first = dashboardJob('a', 1, 1000);
  const otherModel = dashboardJob('b', 1, 2000);
  otherModel.configSnapshots[1].modelId = 'fake/other';
  const [group] = dashboardResults([first, otherModel], [dashboardGroup], 'group-a');
  const candidate = group.overall.rows.find(r => r.id === 'preset-Candidate');
  assert.deepEqual(candidate.models.map(m => m.modelId).sort(), ['fake/m', 'fake/other']);
});

test('Dashboard newest sub-row shows a running setup version as provisional', () => {
  const finished = [dashboardJob('a', 1, 1000), dashboardJob('b', 2, 2000)];
  const running = dashboardJob('r', 3, 3000);
  running.status = 'running';
  const [group] = dashboardResults([...finished, running], [dashboardGroup], 'group-a');
  const candidate = group.overall.rows.find(r => r.id === 'preset-Candidate');
  assert.deepEqual(candidate.versions.rows.map(r => r.version), [1, 2]);
  assert.equal(candidate.newest.version, 3);
  assert.equal(candidate.newest.provisional, true);
  assert.equal(candidate.newest.duration.median, null);
});

test('newerSources flags sources whose current commit moved', () => {
  const current = new Map([['https://github.com/o/r', 'bbb'], ['https://github.com/o/s', 'ccc']]);
  assert.deepEqual(newerSources(current, [{ source: 'https://github.com/o/r', commit: 'BBB' }, { source: 'https://github.com/o/s', commit: 'aaa' }]), ['https://github.com/o/s']);
  assert.deepEqual(newerSources(current, []), ['https://github.com/o/r', 'https://github.com/o/s']);
  assert.deepEqual(newerSources(new Map(), [{ source: 'x', commit: 'y' }]), []);
});

test('skillRootUsed detects SKILL.md loads but not directory listings', () => {
  const roots = ['/ws/.bench/skills/ponytail'];
  const rec = (toolName, args) => ({ type: 'tool_execution_start', toolCallId: '1', toolName, args });
  assert.deepEqual(skillRootUsed(rec('read', { path: '/ws/.bench/skills/ponytail/SKILL.md' }), roots), ['ponytail']);
  assert.deepEqual(skillRootUsed(rec('bash', { command: 'cat .bench/skills/ponytail/SKILL.md' }), roots), ['ponytail']);
  assert.deepEqual(skillRootUsed(rec('bash', { command: 'ls .bench/skills/ponytail' }), roots), []);
  assert.deepEqual(skillRootUsed(rec('read', { path: '/wrong/.bench/skills/ponytail/SKILL.md' }), roots), []);
  assert.deepEqual(skillRootUsed(rec('write', { path: '.bench/skills/ponytail/SKILL.md' }), roots), []);
  assert.deepEqual(skillRootUsed(rec('bash', { command: 'echo .bench/skills/ponytail/SKILL.md' }), roots), []);
  assert.deepEqual(skillRootUsed(rec('read', { path: '/ws/solution.py' }), roots), []);
  assert.deepEqual(skillRootUsed({ type: 'tool_execution_end', toolName: 'read', args: { path: '/ws/.bench/skills/ponytail/SKILL.md' } }, roots), []);
});

test('exclusionReason flags executions whose configured skill was never loaded', () => {
  const item = { sha256: 'sha1' };
  const base = { status: 'succeeded', inputProof: true, inputSha256: 'sha1', durationMs: 100 };
  assert.equal(exclusionReason({ ...base, qualityStats: { skillRootsExpected: ['ponytail'], skillRootsLoaded: [] } }, item), 'skill_not_used');
  assert.equal(exclusionReason({ ...base, qualityStats: { skillRootsExpected: ['ponytail'], skillRootsLoaded: ['ponytail'] } }, item), null);
  assert.equal(exclusionReason(base, item), null);
  assert.equal(exclusionReason({ ...base, status: 'failed', qualityStats: { skillRootsExpected: ['a'], skillRootsLoaded: [] } }, item), 'skill_not_used');
});

test('example parsing and stub entry extraction handle LeetCode formats', () => {
  const problem = {
    examples: [
      { example_num: 1, example_text: 'Input: nums = [2,7,11,15], target = 9\nOutput: [0,1]\nExplanation: sum' },
      { example_num: 2, example_text: 'Input: s = "a,b", p = "x*y"\nOutput: true' },
    ],
    code_snippets: { python3: 'class Solution:\n    def twoSum(self, nums: List[int], target: int) -> List[int]:\n        pass\n' },
  };
  const parsed = parseExamples(problem);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0].inputs, [{ name: 'nums', value: [2, 7, 11, 15] }, { name: 'target', value: 9 }]);
  assert.deepEqual(parsed[0].output, [0, 1]);
  assert.deepEqual(parsed[1].inputs, [{ name: 's', value: 'a,b' }, { name: 'p', value: 'x*y' }]);
  assert.equal(parsed[1].output, true);
  assert.deepEqual(stubEntry(problem), { className: 'Solution', method: 'twoSum', params: ['nums', 'target'] });
  assert.equal(stubEntry({ code_snippets: { python3: 'class C:\n    def __init__(self):\n        pass\n    def f(self): pass\n' } }), null);
});

test('verifySolution passes correct solutions and fails wrong ones', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pi-bench-verify-'));
  const problem = {
    examples: [{ example_num: 1, example_text: 'Input: nums = [2,7,11,15], target = 9\nOutput: [0,1]' }],
    code_snippets: { python3: 'class Solution:\n    def solve(self, nums: List[int], target: int) -> List[int]:\n        pass\n' },
  };
  const { writeFileSync } = await import('node:fs');
  writeFileSync(path.join(dir, 'solution.py'), 'class Solution:\n    def solve(self, nums, target):\n        seen = {}\n        for i, v in enumerate(nums):\n            if target - v in seen:\n                return [seen[target - v], i]\n            seen[v] = i\n        return []\n');
  const ok = await verifySolution({ workspaceDir: dir, problem });
  assert.equal(ok.status, 'passed');
  assert.equal(ok.passed, 1);

  writeFileSync(path.join(dir, 'solution.py'), 'class Solution:\n    def solve(self, nums, target):\n        return []\n');
  const bad = await verifySolution({ workspaceDir: dir, problem });
  assert.equal(bad.status, 'failed');
  assert.equal(bad.passed, 0);

  writeFileSync(path.join(dir, 'solution.py'), 'class Solution(:\n');
  const broken = await verifySolution({ workspaceDir: dir, problem });
  assert.equal(broken.status, 'failed');

  const { rmSync } = await import('node:fs');
  rmSync(path.join(dir, 'solution.py'));
  const missing = await verifySolution({ workspaceDir: dir, problem });
  assert.equal(missing.status, 'unverifiable');
});

test('Projected comparison ranks the running job against finished results', () => {
  const first = dashboardJob('a', 1, 1000);
  const second = dashboardJob('b', 2, 7000);
  const running = dashboardJob('p', 2, 6000);
  running.status = 'running';
  running.executions = running.executions.map(e =>
    (e.iteration === 2 ? { ...e, status: 'planned', durationMs: undefined } : e));
  const projection = projectedComparison([first, second, running], [dashboardGroup], 'group-a', 'p');
  assert.equal(projection.setName, 'Hard');
  assert.equal(projection.job.succeeded, 2);
  assert.equal(projection.job.planned, 4);

  const provisional = projection.rows.filter(r => r.provisional);
  assert.equal(provisional.length, 2);
  const candidateProv = provisional.find(r => r.preset === 'preset-Candidate');
  assert.equal(candidateProv.version, 2);
  assert.equal(typeof candidateProv.place, 'number');
  assert.equal(typeof candidateProv.score, 'number');

  const solid = projection.rows.filter(r => !r.provisional);
  assert.equal(solid.length, 1);
  assert.equal(solid[0].version, 1);
  assert.equal(projection.comparable, true);
  assert.equal(projection.leaderId, solid[0].id);
  assert.equal(projection.winnerId, null);
  assert.equal(solid[0].place, 1);
  assert.equal(candidateProv.place, 3);
  assert.equal(projection.rows.find(row => row.isReference).place, 2);
});

test('Group equalization plan brings a newest version up to the representatives basis', () => {
  const first = dashboardJob('a', 1, 1000);
  const second = dashboardJob('b', 2, 7000);
  second.executions = second.executions.filter(e => e.iteration === 1);
  const plan = groupEqualizationPlan([first, second], [dashboardGroup], 'group-a');
  assert.deepEqual(plan.entries.map(e => [e.presetId, e.version, e.missingCount]), [['preset-Candidate', 2, 1]]);
  assert.deepEqual(plan.entries[0].missing, [{ ordinal: 1, iteration: 2 }]);
  assert.equal(plan.entries[0].presetName, 'Candidate');
});

test('firstIterationPerTask keeps one iteration per missing test', () => {
  assert.deepEqual(firstIterationPerTask([
    { ordinal: 2, iteration: 3 }, { ordinal: 1, iteration: 2 },
    { ordinal: 2, iteration: 1 }, { ordinal: 1, iteration: 3 },
  ]), [{ ordinal: 1, iteration: 2 }, { ordinal: 2, iteration: 1 }]);
  assert.deepEqual(firstIterationPerTask([]), []);
});

test('Dashboard groups results by task difficulty across task sets', () => {
  const withSecondTask = job => {
    job.taskSetSnapshot.items.push({ ordinal: 2, problemId: '9999', title: 'Second', sha256: 'sha-task-2' });
    job.executions.push(...job.executions.map(e => ({ ...e, id: e.id + '-t2', taskOrdinal: 2, problemId: '9999', inputSha256: 'sha-task-2' })));
    return job;
  };
  const jobs = [withSecondTask(dashboardJob('a', 1, 1000)), withSecondTask(dashboardJob('b', 2, 7000))];
  const difficultyOf = pid => pid === '9999' ? 'Hard' : 'Easy';

  const [group] = dashboardResults(jobs, [dashboardGroup], 'group-a', difficultyOf);
  assert.deepEqual(group.difficulties.map(d => d.difficulty), ['Easy', 'Hard']);
  assert.deepEqual(group.difficulties.map(d => d.taskCount), [1, 1]);
  for (const d of group.difficulties) {
    assert.equal(d.report.rows.length, 2);
    assert.equal(d.report.leaderId, 'preset-Candidate');
    assert.equal(d.report.winnerId, null);
    assert.equal(d.report.comparable, true);
  }

  const [plain] = dashboardResults(jobs, [dashboardGroup], 'group-a');
  assert.equal(plain.difficulties, undefined);
});

test('Dashboard withholds wins for disjoint inputs, incomplete attempts and single iterations', () => {
  const first = dashboardJob('a', 1, 1000);
  const second = dashboardJob('b', 2, 100);
  second.taskSetSnapshot.items[0].sha256 = 'new';
  for (const e of second.executions) e.inputSha256 = 'new';
  first.executions.push({ ...first.executions[0], id: 'retry', status: 'timed_out', attempt: 2 });
  second.executions[1].inputProof = false;
  const [group] = dashboardResults([first, second], [dashboardGroup], 'group-a');
  assert.equal(group.taskSets.length, 2);
  assert.equal(group.overall.winnerId, null);
  const versions = group.overall.rows.find(row => row.id === 'preset-Candidate').versions;
  assert.equal(versions.winnerId, null);
  assert.equal(versions.matched, 0);
  assert.equal(versions.rows[1].exclusions.incomplete, 1);
  assert.equal(group.overall.rows.find(row => row.id === 'preset-ref').exclusions.timed_out, 1);
  // Independent versions: the shared matched basis is the selected
  // version's single eligible iteration, not pooled distinct iterations.
  assert.equal(group.overall.iterations, 1);
});

test('Dashboard preserves every matched execution across different tasks at the same position', () => {
  const first = dashboardJob('a', 1, 1000);
  const second = dashboardJob('b', 1, 9000, 'set-easy');
  second.taskSetSnapshot.items[0].sha256 = 'easy';
  for (const e of second.executions) e.inputSha256 = 'easy';
  const [group, empty] = dashboardResults([first, second], [dashboardGroup, { id: 'empty', members: [] }]);
  assert.equal(group.overall.matched, 4);
  assert.equal(group.overall.iterations, 4);
  for (const row of group.overall.rows) {
    assert.equal(row.duration.executionCount, 4);
    assert.equal(row.duration.median, 5000);
  }
  assert.equal(empty.runCount, 0);
  assert.equal(empty.overall.winnerId, null);
});

test('Git commit dates distinguish newest tested from last run and from best', () => {
  const first = dashboardJob('a', 1, 8000);
  const second = dashboardJob('b', 2, 2000);
  const revision = year => ({ source: 'https://github.com/example/project', path: 'skills/example',
    commit: String(year).repeat(10), committedAt: year + '-02-01T00:00:00.000Z' });
  first.configSnapshots[1].revisions = [revision(2026)];
  second.configSnapshots[1].revisions = [revision(2025)];
  const jobs = [first, second];
  const original = structuredClone(jobs);
  const [group] = dashboardResults(jobs, [dashboardGroup], dashboardGroup.id);
  const best = group.overall.rows.find(r => r.id === 'preset-Candidate');
  assert.equal(best.revisions[0].recency, 'Older');
  assert.equal(best.versions.rows[1].revisions[0].recency, 'Newest tested');
  assert.deepEqual(jobs, original);
});

test('Job and dashboard agree on large time savings with partial token data', () => {
  const job = dashboardJob('paired', 1, 500);
  for (const e of job.executions) e.usage = { totalTokens: e.configSnapshotId.endsWith('ref') ? 100 : 101 };
  delete job.executions[1].usage;
  const result = compareJob(job);
  const [group] = dashboardResults([job], [dashboardGroup]);
  const candidate = group.overall.rows[0];
  assert.equal(result.comparison.leaderSnapshotId, job.configSnapshots[1].snapshotId);
  assert.equal(result.comparison.winnerSnapshotId, null);
  assert.equal(group.overall.leaderId, 'preset-Candidate');
  assert.equal(group.overall.winnerId, null);
  assert.equal(candidate.reference.timePct, -90);
  assert.equal(candidate.reference.tokensPct, null);
  assert.equal(candidate.reference.tokenDelta, null);
  assert.deepEqual(candidate.reference, result.configurations[1].reference);
});

test('Failed attempts count against a faster setup on shared trials', () => {
  const job = dashboardJob('fail', 1, 500);
  job.executions.push(...job.executions.slice(0, 2).map((e, i) => ({
    ...e, iteration: 3, id: e.id + '-3', status: i ? 'timed_out' : 'succeeded',
  })));
  assert.equal(compareJob(job).comparison.leaderSnapshotId, job.configSnapshots[0].snapshotId);
  assert.equal(compareJob(job).comparison.winnerSnapshotId, null);
  const [group] = dashboardResults([job], [dashboardGroup]);
  assert.equal(group.overall.leaderId, 'preset-ref');
  assert.equal(group.overall.winnerId, null);
  assert.equal(group.overall.rows[1].evidence.trials, 3);
});

test('Small differences tie and an unmeasured projection has no places', () => {
  const job = dashboardJob('close', 1, 4990);
  assert.equal(compareJob(job).comparison.winnerSnapshotId, null);
  assert.deepEqual(compareJob(job).configurations[0].record, { wins: 0, draws: 1, losses: 0 });
  job.status = 'running';
  job.executions = job.executions.filter(e => e.configSnapshotId.endsWith('ref'));
  const projection = projectedComparison([job], [dashboardGroup], 'group-a', job.id);
  assert.ok(projection.rows.every(row => row.place == null && row.score == null));
});

test('Unverified submissions neither lose on quality nor win on speed', () => {
  const job = dashboardJob('checks', 1, 500);
  for (const e of job.executions) {
    e.qualityStats = { verification: { status: e.configSnapshotId.endsWith('ref') ? 'passed' : 'unverifiable' } };
  }
  const [group] = dashboardResults([job], [dashboardGroup]);
  assert.equal(group.overall.winnerId, null);
  assert.equal(group.overall.rows[0].score, group.overall.rows[1].score);
  assert.equal(group.overall.rows[1].evidence.passRate, null);
  assert.equal(group.overall.rows[1].evidence.passed, 0);
  assert.equal(group.overall.rows[1].evidence.usable, 2);
});

test('Each task counts once and a cycle of head-to-head wins has no winner', () => {
  const times = [[100, 300, 200], [200, 100, 300], [300, 200, 100]];
  const configs = [cfgA, cfgB, { id: 'cfg-c', name: 'C', modelId: 'fake/model-a' }];
  const job = cmpJob(configs, []);
  job.taskSetSnapshot.items.push({ ordinal: 3, problemId: '3', sha256: 's3' });
  for (const [i, cfg] of configs.entries()) {
    for (const [j, durationMs] of times[i].entries()) {
      for (let iteration = 1; iteration <= (j ? 2 : 10); iteration++) {
        job.executions.push({ ...cmpExec(cfg.id, j + 1, { iteration, durationMs }), inputSha256: 's' + (j + 1) });
      }
    }
  }
  const result = compareJob(job);
  assert.equal(result.comparison.winnerSnapshotId, null);
  assert.deepEqual(Object.values(result.comparison.scores), [1, 1, 1]);
  assert.equal(result.configurations[0].evidence.spread, 0);
});

test('Pooled rankings never pick a winner across models', () => {
  const job = dashboardJob('models', 1, 500);
  job.configSnapshots[1].modelId = 'other';
  const [group] = dashboardResults([job], [dashboardGroup]);
  assert.equal(group.overall.mixedModels, true);
  assert.equal(group.overall.winnerId, null);
  assert.ok(group.overall.rows.every(row => row.score == null));
});

test('The winner explains each opponent even when its overall median is slower', () => {
  const configs = [cfgA, cfgB, { id: 'cfg-c', name: 'C', modelId: 'fake/model-a' }];
  const job = cmpJob(configs, []);
  job.taskSetSnapshot.items.push({ ordinal: 3, problemId: '3', sha256: 's3' });
  const durations = [[100, 200, 300], [110, 120, 310], [100, 200, 300]];
  for (const [i, cfg] of configs.entries()) {
    for (const [j, durationMs] of durations[i].entries()) {
      for (const iteration of [1, 2]) {
        job.executions.push({ ...cmpExec(cfg.id, j + 1, { iteration, durationMs, usage: { totalTokens: i === 2 ? 200 : 100 } }),
          inputSha256: 's' + (j + 1) });
      }
    }
  }
  const { configurations: [a, b], comparison } = compareJob(job);
  assert.equal(comparison.leaderSnapshotId, 'cfg-a');
  assert.equal(comparison.winnerSnapshotId, null);
  assert.ok(a.duration.median > b.duration.median);
  assert.equal(a.matchups['cfg-b'].metric, 'time');
  assert.equal(a.matchups['cfg-b'].faster, 2);
  assert.equal(a.matchups['cfg-c'].metric, 'tokens');
  assert.equal(a.matchups['cfg-c'].advantage, 50);
  assert.equal(a.matchups['cfg-c'].tokenDelta, -50);
  assert.equal(b.matchups['cfg-a'].timeDelta, a.matchups['cfg-b'].advantage);
  assert.deepEqual(a.record, { wins: 2, draws: 0, losses: 0 });
  assert.deepEqual(b.record, { wins: 0, draws: 0, losses: 2 });
});

test('Version deltas use Plain Pi even for a single version and never substitute a competitor', () => {
  const job = dashboardJob('one', 1, 2500);
  const versionRows = jobs => dashboardResults(jobs, [dashboardGroup], 'group-a')[0].overall.rows
    .find(row => row.id === 'preset-Candidate').versions.rows;
  const [only] = versionRows([job]);
  assert.equal(only.reference.timeDelta, -50);
  assert.equal(only.record, undefined);

  const second = dashboardJob('two', 2, 4000);
  for (const run of [job, second]) run.configSnapshots[0].noExtensions = false;
  const rows = versionRows([job, second]);
  assert.ok(rows.every(row => row.record && !row.reference));
});

test('A live candidate ranks against the same Plain Pi and model as the finished group', () => {
  const baseline = dashboardJob('baseline', 1, 9000);
  const other = dashboardJob('other', 1, 500);
  for (const job of [baseline, other]) {
    job.configSnapshots = job.configSnapshots.slice(0, 1);
    job.executions = job.executions.filter(e => e.configSnapshotId.endsWith('ref'));
  }
  other.configSnapshots[0].modelId = 'another-model';
  const job = dashboardJob('live', 1, 2500);
  job.configSnapshots = job.configSnapshots.slice(1);
  job.executions = job.executions.filter(e => e.configSnapshotId.endsWith('variant'));
  const [group] = dashboardResults([baseline, job], [dashboardGroup], 'group-a');
  job.status = 'running';
  const preview = projectedComparison([other, baseline, job], [dashboardGroup], 'group-a', job.id);
  const [candidate, plain] = preview.rows;
  assert.equal(plain.isReference, true);
  assert.equal(plain.modelId, 'fake/m');
  assert.ok(!plain.provisional);
  assert.equal(candidate.provisional, true);
  assert.equal(candidate.reference.timeDelta, -50);
  assert.equal(preview.leaderId, candidate.id);
  assert.equal(preview.winnerId, null);
  assert.deepEqual(preview.rows.map(r => [r.preset, r.score, r.record]), group.overall.rows.map(r => [r.preset, r.score, r.record]));
});

test('Unmeasured live rows have no place and do not suppress measured standings', () => {
  const active = dashboardJob('active', 1, 2000);
  active.status = 'running';
  active.configSnapshots.push({ ...active.configSnapshots[1], snapshotId: 'pending', presetId: 'pending', name: 'Pending' });
  const preview = projectedComparison([active], [dashboardGroup], 'group-a', active.id);
  assert.equal(preview.rows[0].place, 1);
  assert.equal(preview.rows[1].place, 2);
  assert.equal(preview.rows[2].place, undefined);
  assert.equal(preview.rows[2].provisional, true);
});

test('A single pass previews places across shared tasks without claiming a benchmark winner', () => {
  const job = dashboardJob('pass', 1, 2500);
  job.status = 'running';
  job.iterations = 1;
  job.executions = job.executions.filter(e => e.iteration === 1);
  const preview = () => projectedComparison([job], [dashboardGroup], dashboardGroup.id, job.id);
  assert.equal(preview().matched, 1);
  assert.deepEqual(preview().rows.map(r => r.place), [1, 2]);
  const addTask = (ordinal, fail) => {
    job.taskSetSnapshot.items.push({ ordinal, problemId: String(ordinal), sha256: 's' + ordinal });
    job.executions.push(...job.executions.slice(0, 2).map((e, i) => ({
      ...e, id: e.id + '-' + ordinal, taskOrdinal: ordinal, inputSha256: 's' + ordinal,
      status: fail && i ? 'timed_out' : 'succeeded',
    })));
  };
  addTask(2, false);
  const report = preview();
  assert.equal(report.observationsOnly, true);
  assert.equal(report.iterations, 1);
  assert.equal(report.matched, 2);
  assert.equal(report.winnerId, null);
  assert.equal(report.rows[0].place, 1);
  assert.equal(report.rows[0].reference.timeDelta, -50);
  assert.equal(report.rows[0].evidence.spread, null);
  assert.equal(report.rows[1].place, 2);

  addTask(3, true);
  const updated = preview();
  assert.equal(updated.rows[0].isReference, true);
  assert.equal(updated.rows[1].reference.metric, 'usable');
  assert.equal(updated.rows[1].evidence.trials, 3);
  assert.equal(updated.rows[1].evidence.usable, 2);
  job.status = 'partly_completed';
  const final = dashboardResults([job], [dashboardGroup])[0].overall;
  assert.equal(final.comparable, true);
  assert.equal(final.winnerId, null);
  assert.deepEqual(final.rows.map(r => r.score), updated.rows.map(r => r.score));
  assert.equal(compareJob(job).comparison.level, 'preview');
});

test('Repeating one task does not erase the other fourteen or buy extra votes', () => {
  const job = cmpJob([cfgA, cfgB], []);
  job.taskSetSnapshot.items = Array.from({ length: 15 }, (_, i) => ({ ordinal: i+1, sha256: 's'+(i+1) }));
  for (const {ordinal} of job.taskSetSnapshot.items) {
    job.executions.push(cmpExec(cfgA.id, ordinal, { durationMs: 100 }),
      cmpExec(cfgB.id, ordinal, { durationMs: ordinal === 1 ? 120 : 80 }));
  }
  for (const n of [0, 1, 2]) {
    if (n) job.executions.push({ ...job.executions[n-1], iteration: 2, id: 'repeat'+n });
    const report = compareJob(job);
    assert.equal(report.comparison.level, 'preview');
    assert.equal(report.comparison.scores[cfgB.id], 0);
    assert.equal(report.configurations[0].evidence.tasks, 15);
    assert.equal(report.configurations[0].evidence.singles, n ? 14 : 15);
    assert.equal(report.configurations[1].evidence.trials, n === 2 ? 16 : 15);
  }
});

test('Equalization fills two missing rounds and an entirely absent set within the same model', () => {
  const job = dashboardJob('a', 1, 4000);
  job.executions = job.executions.filter(e => e.iteration === 1 || e.configSnapshotId === 'a-ref');
  job.executions.push({ ...job.executions[0], iteration: 3, id: 'third' });
  const extra = dashboardJob('b', 1, 4000, 'other');
  extra.configSnapshots.pop();
  extra.executions = extra.executions.filter(e => e.configSnapshotId === 'b-ref');
  const jobs = [job, extra];
  const [group] = dashboardResults(jobs, [dashboardGroup], 'group-a');
  for (const set of group.taskSets) {
    const plan = minimumBasisPlan(jobs, [dashboardGroup], 'group-a', 'preset-Candidate', set.key, set.scopes[0].id);
    assert.deepEqual(plan.versions[0].missing.map(m => m.iteration), set.id === 'other' ? [1,2,3,4,5] : [2,3,4,5]);
  }
});

test('Only supplied examples count and a missing submission fails the delivery contract', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pi-delivery-'));
  const problem = { problem_id: '1', examples: [{ example_text: 'Input: nums = [2,7,11,15], target = 9\nOutput: [0,1]' }],
    code_snippets: { python3: 'class Solution:\n    def twoSum(self, nums, target): pass' } };
  const verify = () => verifySolution({ workspaceDir: dir, problem, requireFile: true });
  assert.equal((await verify()).status, 'failed');
  writeFileSync(path.join(dir, 'solution.py'), 'class Solution:\n    def twoSum(self, nums, target): return [0,1]\n');
  const result = await verify();
  assert.equal(result.status, 'passed');
  assert.equal(result.total, 1);
});

test('A legend is not a test, but malformed input must prevent a pass', async () => {
  const workspaceDir = mkdtempSync(path.join(os.tmpdir(), 'pi-legend-'));
  writeFileSync(path.join(workspaceDir, 'solution.py'), 'class Solution:\n    def decode(self, s): return 9\n');
  const problem = { code_snippets: { python3: 'class Solution:\n    def decode(self, s): pass' },
    examples: [{ example_text: 'A -> 1' }, { example_text: 'Input: s = "*"\nOutput: 9' }] };
  assert.equal((await verifySolution({workspaceDir, problem})).status, 'passed');
  problem.examples.push({ example_text: 'Input: s = ???\nOutput: 9' });
  assert.equal((await verifySolution({workspaceDir, problem})).status, 'unverifiable');
});

test('An unchecked task cannot dilute a pass rate or decide speed', () => {
  const job = cmpJob([cfgA, cfgB], []);
  for (const config of [cfgA, cfgB]) {
    for (const ordinal of [1, 2]) {
      const durationMs = ordinal === 1 ? (config === cfgA ? 90 : 100) : (config === cfgA ? 9000 : 1);
      job.executions.push({ ...cmpExec(config.id, ordinal, { durationMs }),
        qualityStats: { verification: { status: ordinal === 1 ? 'passed' : 'unverifiable' } } });
    }
  }
  const result = compareJob(job);
  assert.equal(result.comparison.scores[cfgA.id], 0);
  assert.equal(result.comparison.winnerSnapshotId, null);
  assert.equal(result.configurations[0].evidence.passRate, 1);
  assert.equal(result.configurations[0].evidence.unverified, 1);
  assert.equal(result.configurations[0].evidence.verifiedTasks, 1);
});

test('No timing needed to rank a correct submission above a failed submission', () => {
  const job = cmpJob([cfgA, cfgB], [
    { ...cmpExec(cfgA.id, 1, { durationMs: 2 }), qualityStats: { verification: { status: 'failed' } } },
    { ...cmpExec(cfgB.id, 1), qualityStats: { verification: { status: 'passed' } } },
  ]);
  const result = compareJob(job);
  assert.equal(result.comparison.scores[cfgB.id], 0);
  assert.equal(result.configurations[0].evidence.incorrect, 1);
  assert.equal(result.configurations[0].matchups[cfgB.id].timeDelta, null);
});

test('job report and ranking charge the same retry tokens and omit unknown totals', () => {
  const prior = { ...cmpExec('cfg-a', 1, { status: 'failed', usage: { totalTokens: 75 } }),
    usageCorrection: { usageComplete: true } };
  const job = cmpJob([cfgA, cfgB], [
    prior,
    cmpExec('cfg-a', 1, { attempt: 2, usage: { totalTokens: 25 } }),
    cmpExec('cfg-b', 1, { durationMs: 2000, usage: { totalTokens: 90 } }),
  ]);
  const [row] = compareJob(job).configurations;
  assert.equal(row.usage.total, 100);
  assert.equal(row.evidence.medianTokens, 100);
  assert.deepEqual(row.usageCorrections, { recalculated: 1, incomplete: 0 });
  prior.usage = null;
  prior.usageCorrection.usageComplete = false;
  const [partial] = compareJob(job).configurations;
  assert.equal(partial.usage, null);
  assert.equal(partial.evidence.medianTokens, null);
  assert.deepEqual(partial.usageCorrections, { recalculated: 0, incomplete: 1 });
});

test('trophy needs verified repeats, practical margin and consistent independent task signs', () => {
  function measure(rounds, times, verified = true) {
    const job = cmpJob([cfgA, cfgB], []);
    job.taskSetSnapshot.items = times.map((time, i) => {
      const ordinal = i + 1;
      for (let iteration = 1; iteration <= rounds; iteration++) for (const c of [cfgA, cfgB]) {
        const e = cmpExec(c.id, ordinal, { iteration, durationMs: c === cfgA ? time : 1000 });
        if (verified) e.qualityStats = { verification: { status: 'passed' } };
        job.executions.push(e);
      }
      return { ordinal, problemId: String(ordinal), sha256: 's'+ordinal };
    });
    return compareJob(job).comparison;
  }
  const strong = Array(6).fill(900);
  const result = measure(5, strong);
  assert.equal(result.winnerSnapshotId, 'cfg-a');
  assert.ok(Math.abs(result.award.p - 0.03125) < 1e-9);
  for (const weak of [measure(4,strong), measure(5,Array(6).fill(901)),
    measure(5,[...strong,1100]), measure(20,[500]), measure(5,strong,false)]) {
    assert.equal(weak.leaderSnapshotId, 'cfg-a');
    assert.equal(weak.winnerSnapshotId, null);
  }
});

test('Equalizer counts repeated local iteration numbers across jobs without adding a sixth run', () => {
  const jobs = ['a','b','c'].map(id => dashboardJob(id, 1, 1000));
  jobs[2].executions = jobs[2].executions.filter(e => e.iteration === 1);
  const plan = groupMinimumBasisPlan(jobs, [dashboardGroup], 'group-a');
  assert.ok(plan.presets.length >= 2);
  assert.ok(plan.presets.every(p => p.missingCount === 0));
});

test('old schedules supply templates without filling an equal-budget gap twice', () => {
  const old = dashboardJob('old', 1, 1000);
  const current = dashboardJob('current', 1, 1000);
  for (const c of old.configSnapshots) c.runner = 'host-pi-rpc';
  for (const c of current.configSnapshots) {
    c.runner = 'host-pi-rpc';
    c.limits = { schedule: 'rotate-v1' };
  }
  const jobs = planningJobs([old, current], () => ({ schedule: 'rotate-v1' }));
  const plan = groupMinimumBasisPlan(jobs, [dashboardGroup], 'group-a');
  assert.equal(plan.primarySet.equalBudgetsOnly, true);
  assert.deepEqual(plan.presets.map(p => p.missingCount), [3,3]);
  assert.equal(old.configSnapshots[0].limits, undefined);
  const outstanding = remainingSlots(plan.presets[0].missing, new Set(['1|a|1','1|b|1']));
  assert.deepEqual(outstanding, [{ ordinal: 1, iteration: 5 }]);
});

test('equalisation retains older coverage even when the one-round version is fastest', () => {
  const old = dashboardJob('a', 1, 9000);
  const fast = dashboardJob('b', 2, 100);
  old.executions = old.executions.filter(e => e.configSnapshotId === 'a-variant');
  fast.executions = fast.executions.filter(e => e.iteration === 1 && e.configSnapshotId === 'b-variant');
  const gaps = () => groupEqualizationPlan([old, fast], [dashboardGroup], 'group-a').entries;
  assert.deepEqual(gaps().map(e => e.missingCount), [1]);
  old.configSnapshots[1].modelId = 'different';
  assert.deepEqual(gaps(), []);
});
