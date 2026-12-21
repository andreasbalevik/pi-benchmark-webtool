import { observations } from './observations.mjs';
import { winnerEvidence } from './winner.mjs';
import { sumUsage, totalTokens } from './usage.mjs';
import { createHash } from 'node:crypto';

export function sha256(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

// Stable JSON with sorted object keys, for canonical condition bytes.
export function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(',')}}`;
}

// Deterministic execution ID: SHA-256 over a versioned, length-prefixed
// encoding of job ID, job-scoped configuration snapshot ID, task ordinal
// and one-based iteration. Identical-content configurations in one job get
// distinct snapshot IDs, hence distinct executions.
export function executionIdFor(jobId, configSnapshotId, ordinal, iteration, attempt = 1) {
  const parts = [String(jobId), String(configSnapshotId), String(ordinal), String(iteration), String(attempt)];
  const encoded = ['v1', ...parts.map((p) => `${Buffer.byteLength(p, 'utf8')}:${p}`)].join('|');
  return sha256(encoded);
}

export function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const EXECUTION_STATUSES = [
  'planned', 'running', 'succeeded', 'failed', 'timed_out', 'aborted', 'cancelled', 'interrupted',
];

// Primary exclusion reason for one execution, counted once.
export function exclusionReason(execution, snapshotItem) {
  if (execution.environmentExclusion) return execution.environmentExclusion.reason;
  // Configured skills that were never loaded during the run exclude the
  // execution whatever its status; older executions have no such record.
  const qs = execution.qualityStats;
  if (qs && Array.isArray(qs.skillRootsExpected) && qs.skillRootsExpected.length
    && Array.isArray(qs.skillRootsLoaded)
    && qs.skillRootsExpected.some((r) => !qs.skillRootsLoaded.includes(r))) {
    return 'skill_not_used';
  }
  if (qs?.verification?.status === 'failed') return 'incorrect';
  if (execution.status !== 'succeeded') return execution.status;
  if (execution.inputProof !== true || !snapshotItem || execution.inputSha256 !== snapshotItem.sha256) {
    return 'incomplete';
  }
  if (typeof execution.durationMs !== 'number' || !Number.isFinite(execution.durationMs) || execution.durationMs < 0) {
    return 'unavailable_duration';
  }
  return null;
}

export function latestExecutions(executions) {
  const latest = new Map();
  for (const e of executions ?? []) {
    const slot = `${e.taskOrdinal}|${e.configSnapshotId}|${e.iteration}`;
    const current = latest.get(slot);
    if (!current || (e.attempt ?? 1) > (current.attempt ?? 1)) latest.set(slot, e);
  }
  return [...latest.values()];
}

export function eligibleExecutions(executions, snapshotByOrdinal) {
  return (executions ?? []).filter((e) => exclusionReason(e, snapshotByOrdinal.get(e.taskOrdinal)) === null);
}

const TERMINAL_JOB_STATUSES = new Set(['completed', 'partly_completed', 'cancelled', 'interrupted']);

// Equal-representation normalization for finished jobs: a slot
// (task × iteration) stays in the comparison basis only when every
// configuration has an eligible latest execution there. Slots where at
// least one configuration failed (after the automatic retry pass, which
// runs before a job reaches a terminal status) are removed for all
// configurations, so medians and completion compare on identical slot
// sets. Only eligible executions removed this way are reported — failed
// executions were never in the basis. Reporting only: stored records are
// never mutated, and raw status counts stay visible alongside.
export function jobNormalization(job) {
  const none = {
    applied: false, keptIds: null, droppedSlots: [], droppedExecutionIds: [], droppedByConfig: new Map(),
  };
  if (!job || !TERMINAL_JOB_STATUSES.has(job.status)) return none;
  const configs = job.configSnapshots ?? [];
  if (configs.length === 0) return none;
  const byOrdinal = new Map((job.taskSetSnapshot?.items ?? []).map((i) => [i.ordinal, i]));
  const latest = latestExecutions(job.executions ?? []);
  const bySlot = new Map();
  for (const e of latest) {
    const key = `${e.taskOrdinal}|${e.iteration}`;
    if (!bySlot.has(key)) bySlot.set(key, []);
    bySlot.get(key).push(e);
  }
  const keptIds = new Set();
  const droppedSlots = [];
  const droppedExecutionIds = [];
  const droppedByConfig = new Map();
  for (const [key, slotExecutions] of bySlot) {
    const [ordinalText, iterationText] = key.split('|');
    const ordinal = Number(ordinalText);
    const iteration = Number(iterationText);
    const eligibleByConfig = new Map();
    for (const e of slotExecutions) {
      if (exclusionReason(e, byOrdinal.get(e.taskOrdinal)) === null) eligibleByConfig.set(e.configSnapshotId, e);
    }
    if (configs.every((c) => eligibleByConfig.has(c.snapshotId))) {
      for (const e of slotExecutions) keptIds.add(e.id);
      continue;
    }
    if (eligibleByConfig.size === 0) continue;
    const item = byOrdinal.get(ordinal);
    droppedSlots.push({ ordinal, iteration, problemId: item?.problemId ?? null, title: item?.title ?? null });
    for (const e of eligibleByConfig.values()) {
      droppedExecutionIds.push(e.id);
      droppedByConfig.set(e.configSnapshotId, (droppedByConfig.get(e.configSnapshotId) ?? 0) + 1);
    }
  }
  if (droppedSlots.length === 0) return none;
  droppedSlots.sort((a, b) => a.ordinal - b.ordinal || a.iteration - b.iteration);
  return { applied: true, keptIds, droppedSlots, droppedExecutionIds, droppedByConfig };
}

export function normalizationSummary(normalization) {
  return {
    applied: Boolean(normalization?.applied),
    droppedSlots: normalization?.droppedSlots ?? [],
    droppedExecutionIds: normalization?.droppedExecutionIds ?? [],
  };
}

export function summarizeExecutions(executions, snapshotByOrdinal) {
  const statusCounts = Object.fromEntries(EXECUTION_STATUSES.map((s) => [s, 0]));
  const exclusionCounts = {};
  const eligible = [];
  for (const execution of executions) {
    if (execution.status in statusCounts) statusCounts[execution.status] += 1;
    const reason = exclusionReason(execution, snapshotByOrdinal.get(execution.taskOrdinal));
    if (reason === null) {
      eligible.push(execution);
    } else {
      exclusionCounts[reason] = (exclusionCounts[reason] ?? 0) + 1;
    }
  }
  const durations = eligible.map((e) => e.durationMs);
  const distinctIterations = new Set(eligible.map((e) => `${e.jobId}:${e.iteration}`)).size;
  const withUsage = eligible.filter((e) => tokenCount(e) !== null);
  const tokenTotals = withUsage.reduce((acc, e) => {
    acc.input += e.usage.input ?? 0;
    acc.output += e.usage.output ?? 0;
    acc.cacheRead += e.usage.cacheRead ?? 0;
    acc.cacheWrite += e.usage.cacheWrite ?? 0;
    acc.total += tokenCount(e);
    return acc;
  }, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });
  const withCost = eligible.filter((e) => e.cost && typeof e.cost.total === 'number');
  const costTotal = withCost.reduce((n, e) => n + e.cost.total, 0);
  const locValues = eligible
    .map((e) => e.qualityStats?.solutionLoc)
    .filter((v) => typeof v === 'number');
  const withProcess = eligible.filter((e) => e.activityStats && typeof e.activityStats.toolErrors === 'number');
  const processValues = (key) => withProcess.map((e) => e.activityStats[key]).filter((v) => typeof v === 'number');
  return {
    statusCounts,
    exclusions: exclusionCounts,
    duration: {
      unit: 'ms',
      basis: 'individual_execution',
      median: durations.length ? median(durations) : null,
      min: durations.length ? Math.min(...durations) : null,
      max: durations.length ? Math.max(...durations) : null,
      executionCount: eligible.length,
      distinctIterationCount: distinctIterations,
      benchmarkEligible: distinctIterations >= 2,
    },
    contributingExecutions: eligible.map((e) => ({ executionId: e.id, jobId: e.jobId, iteration: e.iteration, durationMs: e.durationMs })),
    eligibleCount: eligible.length,
    usage: withUsage.length ? {
      basis: 'eligible_executions',
      executions: withUsage.length,
      input: tokenTotals.input, output: tokenTotals.output,
      cacheRead: tokenTotals.cacheRead, cacheWrite: tokenTotals.cacheWrite,
      total: tokenTotals.total,
      meanPerExecution: tokenTotals.total / withUsage.length,
    } : null,
    cost: withCost.length ? {
      basis: 'eligible_executions',
      executions: withCost.length,
      total: costTotal,
      meanPerExecution: costTotal / withCost.length,
    } : null,
    // Solution size is an observation only; it never enters the ranking.
    loc: locValues.length ? {
      basis: 'eligible_executions',
      executions: locValues.length,
      median: median(locValues),
      min: Math.min(...locValues),
      max: Math.max(...locValues),
    } : null,
    // Process struggle measures (medians per execution). Observations
    // only; like loc they never enter the ranking.
    process: withProcess.length ? {
      basis: 'eligible_executions',
      executions: withProcess.length,
      toolErrors: median(processValues('toolErrors')),
      testRuns: median(processValues('testRuns')),
      testErrors: median(processValues('testErrors')),
      reworkEdits: median(processValues('reworkEdits')),
      writes: median(processValues('writes')),
      edits: median(processValues('edits')),
      turns: median(processValues('turns')),
    } : null,
  };
}

export function snapshotKeyOf(snapshot) {
  return canonicalStringify({
    taskSetId: snapshot.taskSetId,
    items: snapshot.items.map((i) => ({ problemId: i.problemId, sha256: i.sha256, ...(i.definitionHash ? { definitionHash: i.definitionHash } : {}) })),
  });
}

// Identity of a job's comparison: task-set snapshot plus the sorted
// per-configuration condition manifests. Archived jobs whose setup is run
// again match an active job here and rejoin the active result views.
export function jobComboKey(job) {
  const snapshot = job?.taskSetSnapshot;
  const configs = job?.configSnapshots ?? [];
  if (!snapshot || configs.length === 0 || configs.some((c) => !c.conditionManifest)) return null;
  const snapshotKey = snapshotKeyOf(snapshot);
  const configGroupIds = configs.map((c) => sha256(`${snapshotKey}\n${c.conditionManifest}`));
  return sha256(`${snapshotKey}\n${[...configGroupIds].sort().join('\n')}`);
}

// Archived jobs stay out of the active result views, except when an
// active finished job has the same combo key (same setup run again):
// those are retrieved and pooled with the new runs. Still-archived jobs
// are listed separately, e.g. under Resultater → Arkivert.
export function partitionArchivedJobs(jobs) {
  const all = jobs ?? [];
  const activeKeys = new Set();
  for (const job of all) {
    if (!job.archivedAt && TERMINAL_JOB_STATUSES.has(job.status)) {
      const key = jobComboKey(job);
      if (key) activeKeys.add(key);
    }
  }
  const visible = [];
  const archived = [];
  for (const job of all) {
    if (!job.archivedAt) {
      visible.push(job);
      continue;
    }
    const key = TERMINAL_JOB_STATUSES.has(job.status) ? jobComboKey(job) : null;
    if (key && activeKeys.has(key)) visible.push(job);
    else archived.push(job);
  }
  return { visible, archived };
}

export function comparisonScope(c) {
  return sha256(canonicalStringify({
    provider: c.provider, model: c.modelId, schema: c.schemaVersion, runner: c.runner,
    pi: c.piVersion, baseline: c.baseline, limits: c.limits, environment: c.environment, network: c.networkPolicy,
  }));
}

export function isPlainPiSnapshot(config) {
  return config?.noExtensions === true && !config.noBuiltinTools
    && !(config.extensions?.length) && !(config.skills?.length)
    && !(config.packagesResolved?.length) && !config.includeContextFiles
    && !config.globalInstructions?.content;
}

// Retries belong to the same attempt at solving one task. Charge their
// elapsed time and tokens once, keeping the final outcome and artifacts.
export function rankingExecutions(executions) {
  const key = e => JSON.stringify([e.configSnapshotId, e.taskOrdinal, e.iteration]);
  const groups = Map.groupBy(executions ?? [], key);
  return latestExecutions(executions).map(e => {
    if (e.environmentExclusion) return e;
    const attempts = groups.get(key(e)).filter(a => !a.environmentExclusion);
    if (attempts.length === 1) return e;
    const { usage, cost } = sumUsage(attempts);
    return { ...e, durationMs: attempts.every(a => Number.isFinite(a.durationMs))
      ? attempts.reduce((n, a) => n + a.durationMs, 0) : null,
      usage, cost };
  });
}

function tokenCount(e) {
  return totalTokens(e.usage);
}

// Retain every repetition within a shared task and environment. The
// iteration number is local to a job and is not a matching criterion.
export function matchSamples(entries, outcomes = false) {
  const matched = entries.map(() => []);
  const slots = entries.map(entry => {
    const map = new Map();
    for (const sample of entry.samples) {
      const execution = outcomes ? trialOutcome(sample) : sample.reason ? null : sample.execution;
      if (!execution) continue;
      const key = sample.key ?? execution.taskOrdinal;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(execution);
    }
    return map;
  });
  for (const key of slots[0]?.keys() ?? []) {
    if (slots.every(map => map.has(key))) slots.forEach((map,i) => matched[i].push(...map.get(key)));
  }
  return matched;
}

function trialOutcome(sample) {
  const { reason, execution } = sample;
  if (execution.environmentExclusion || reason === 'system_sleep' || reason === 'incomplete' || !['succeeded', 'failed', 'timed_out', 'aborted'].includes(execution.status)) return null;
  const usable = !reason || reason === 'normalized';
  const check = execution.qualityStats?.verification;
  const passed = usable && check?.status === 'passed';
  const missing = check?.detail === 'no solution file found';
  const incorrect = check?.status === 'failed' && !missing;
  return { ...execution, usable, passed, missing, incorrect, assessed: passed || !usable };
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function taskMetrics(executions) {
  const times = executions.map(e => e.durationMs);
  const time = median(times);
  const tokens = executions.map(tokenCount);
  return {
    time, spread: median(times.map(t => Math.abs(t - time))),
    tokens: tokens.every(Number.isFinite) ? mean(tokens) : null,
  };
}

function pairedEvidence(measured, trials, singlePass) {
  const groups = [...Map.groupBy(measured, e => e.taskOrdinal).values()];
  const tasks = groups.map(taskMetrics);
  const outcomes = [...Map.groupBy(trials, e => e.taskOrdinal).values()];
  const rate = key => mean(outcomes.map(group => group.filter(e => e[key]).length / group.length));
  const passRate = null; // Set after intersecting assessable tasks across rows.
  const usableRate = rate('usable');
  return {
    tasks, passRate, usableRate,
    evidence: {
      passRate, usableRate,
      incorrect: trials.filter(e => e.incorrect).length,
      missing: trials.filter(e => e.missing).length,
      runFailures: trials.filter(e => !e.usable && !e.missing && !e.incorrect).length,
      unverified: trials.filter(e => !e.assessed).length,
      singles: groups.filter(g => g.length === 1).length,
      trials: trials.length, usable: trials.filter(e => e.usable).length,
      passed: trials.filter(e => e.passed).length, tasks: tasks.length,
      spread: singlePass ? null : median(tasks.map(t => t.spread)),
    },
  };
}

// Take the median on a symmetric scale. Convert back to the opponent's
// baseline afterwards, so reversing the pair cannot reverse the verdict.
function comparePair(a, b, withTokens) {
  const difference = key => median(a.tasks.map((task, i) => {
    const x = task[key], y = b.tasks[i][key];
    return 100 * (x - y) / (Math.max(x, y) || 1);
  }));
  const relative = delta => delta == null || delta === 100 ? null : delta > 0 ? 100 * delta / (100 - delta) : delta;
  const time = difference('time');
  const tokens = withTokens ? difference('tokens') : null;
  const timePct = relative(time);
  const tokensPct = withTokens ? relative(tokens) : null;
  const passPoints = 100 * (a.passRate - b.passRate);
  const usablePoints = 100 * (a.usableRate - b.usableRate);
  const result = { timeDelta: time, tokenDelta: tokens, timePct, tokensPct, passPoints, usablePoints, tasks: a.tasks.length,
    faster: a.tasks.filter((task, i) => task.time < b.tasks[i].time).length };
  // Passes and usable rates decide only with a clear margin: below
  // 5 percentage points the difference is noise at typical sample
  // sizes, so the pair falls through to time, tokens and spread.
  if (Math.abs(passPoints) >= 5) return { ...result, metric: 'passes', advantage: passPoints };
  if (Math.abs(usablePoints) >= 5) return { ...result, metric: 'usable', advantage: usablePoints };
  if (Math.abs(time) >= 2) return { ...result, metric: 'time', advantage: -time };
  if (withTokens && Math.abs(tokens) >= 2) return { ...result, metric: 'tokens', advantage: -tokens };
  if (a.evidence.spread == null || b.evidence.spread == null) return { ...result, metric: null, advantage: 0 };
  const spread = b.evidence.spread - a.evidence.spread;
  const scale = Math.max(median(a.tasks.map(t => t.time)), median(b.tasks.map(t => t.time)));
  if (spread && Math.abs(spread) >= scale * 0.02) return { ...result, metric: 'spread', advantage: spread };
  return { ...result, metric: null, advantage: 0 };
}

export function rankComparison(rows, entries, matched, finished = true) {
  const trials = matchSamples(entries, true);
  // Keep failures in the outcome denominator even if no timing survives.
  // An uncheckable submission is unknown, never a failed example.
  const checked = trials.map(batch => Map.groupBy(batch.filter(e => e.assessed), e => e.taskOrdinal));
  const common = [...(checked[0]?.keys() ?? [])].filter(k => checked.every(m => m.has(k)));
  const verified = matched.map(batch => Map.groupBy(batch.filter(e =>
    e.qualityStats?.verification?.status === 'passed'), e => e.taskOrdinal));
  const shared = common.filter(k => verified.every(m => m.has(k)));
  const legacy = trials.every(batch => batch.every(e => !e.qualityStats?.verification));
  const timed = legacy ? matched : verified.map(m => shared.flatMap(k => m.get(k)));
  const singlePass = timed.some(batch => !batch.length ||
    [...Map.groupBy(batch, e => e.taskOrdinal).values()].some(g => g.length === 1));
  const data = timed.map((batch, i) => {
    const d = pairedEvidence(batch, trials[i], singlePass);
    d.passRate = mean(common.map(k => {
      const group = checked[i].get(k);
      return group.filter(e => e.passed).length / group.length;
    }));
    Object.assign(d.evidence, {
      medianTime: median(d.tasks.map(t => t.time)),
      medianTokens: d.tasks.every(t => t.tokens != null) ? median(d.tasks.map(t => t.tokens)) : null,
      passRate: d.passRate, verifiedTasks: shared.length,
      assessedTasks: common.length, totalTasks: new Set(trials[i].map(e => e.taskOrdinal)).size });
    if (d.evidence.trials) {
      rows[i].evidence = d.evidence;
    } else {
      // No shared basis: keep this entry's own-sample numbers for display.
      // The level below still withholds any winner.
      const ownTrials = matchSamples([entries[i]], true)[0];
      const ownMeasured = entries[i].samples.filter(s => !s.reason).map(s => s.execution);
      const own = pairedEvidence(ownMeasured, ownTrials, false);
      const ownChecked = Map.groupBy(ownTrials.filter(e => e.assessed), e => e.taskOrdinal);
      Object.assign(own.evidence, {
        medianTime: median(own.tasks.map(t => t.time)),
        medianTokens: own.tasks.every(t => t.tokens != null) ? median(own.tasks.map(t => t.tokens)) : null,
        passRate: ownChecked.size ? mean([...ownChecked.values()].map(g => g.filter(e => e.passed).length / g.length)) : null,
        verifiedTasks: [...ownChecked.values()].filter(g => g.some(e => e.passed)).length,
        assessedTasks: ownChecked.size,
        totalTasks: new Set(ownTrials.map(e => e.taskOrdinal)).size });
      rows[i].evidence = own.evidence;
    }
    return d;
  });
  const enough = data.length && data.every(d => d.evidence.trials) &&
    (matched.every(batch => batch.length) || common.length);
  const measured = rows.some(row => row.duration.median != null);
  const provisional = singlePass || data.some(d => d.evidence.unverified && !legacy);
  const level = finished && enough ? (provisional ? 'preview' : 'benchmark') : measured ? 'observations' : 'none';
  const result = { winnerSnapshotId: null, reason: rows.length < 2 ? 'single' : 'tie',
    successDiff: 0, medianDiffPct: null, scores: {}, scoreTieBreak: false, level };
  if (rows.length < 2 || !finished || !enough) return result;
  const withTokens = data.every(d => d.tasks.length && d.tasks.every(task => task.tokens != null));
  const reference = rows.findIndex(r => r.isReference);
  for (const [i, row] of rows.entries()) {
    const matchups = {};
    let losses = 0;
    let wins = 0;
    for (const [j, opponent] of data.entries()) {
      if (i === j) continue;
      const pair = comparePair(data[i], opponent, withTokens);
      matchups[rows[j].snapshotId] = pair;
      if (j === reference) row.reference = pair;
      if (pair.advantage < 0) losses++;
      if (pair.advantage > 0) wins++;
    }
    // Half a loss for a draw. A cycle or a draw at the top has no outright winner.
    const draws = rows.length - 1 - wins - losses;
    row.record = { wins, draws, losses };
    row.matchups = matchups;
    result.scores[row.snapshotId] = losses + draws / 2;
    if (wins === rows.length - 1) result.leaderSnapshotId = row.snapshotId;
  }
  if (result.leaderSnapshotId) {
    const index = rows.findIndex(r => r.snapshotId === result.leaderSnapshotId);
    result.award = winnerEvidence(index, rows, data, timed, trials);
    if (!provisional && result.award.qualifies && !entries.some(e => e.provisional)) {
      result.winnerSnapshotId = result.leaderSnapshotId;
    }
    const [first, second] = [...rows].sort((a, b) => result.scores[a.snapshotId] - result.scores[b.snapshotId]);
    first.decision = first.matchups[second.snapshotId];
    result.reason = 'score';
    result.successDiff = first.successful - second.successful;
    if (first.duration.median < second.duration.median) {
      result.medianDiffPct = Math.round(1000 * (1 - first.duration.median / second.duration.median)) / 10;
    }
  }
  return result;
}

// Skill versions of one snapshot: one entry per skill folder, keyed by
// the folder's SKILL.md hash (first sorted file when there is none).
// Content changes produce a new hash and therefore a new condition
// manifest, so every version keeps its own result pool; the label lets
// reports tell versions of the same skill apart.
export function skillVersionsOf(snapshot) {
  const byFolder = new Map();
  for (const f of snapshot?.skills ?? []) {
    const folder = String(f.path).split('/')[0];
    const current = byFolder.get(folder);
    if (!current || String(f.path).endsWith('/SKILL.md')) byFolder.set(folder, f.sha256);
  }
  return [...byFolder.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([folder, sha256]) => ({ folder, sha256 }));
}

// Display version numbers per skill folder, ordered by first appearance
// (earliest execution createdAt, then job createdAt, then sha as a
// deterministic tiebreak). Pool identity stays the sha256 in
// skillVersions; `version` is the human label, so the highest number
// is always the newest version of that skill.
export function skillVersionOrder(jobs) {
  const firstSeen = new Map();
  for (const job of jobs ?? []) {
    for (const cfg of job.configSnapshots ?? []) {
      const times = (job.executions ?? [])
        .filter((e) => e.configSnapshotId === cfg.snapshotId && e.createdAt)
        .map((e) => String(e.createdAt));
      const seen = times.length ? times.sort()[0] : String(job.createdAt ?? '');
      for (const v of skillVersionsOf(cfg)) {
        const key = `${v.folder}|${v.sha256}`;
        const prev = firstSeen.get(key);
        if (!prev || seen.localeCompare(prev) < 0) firstSeen.set(key, seen);
      }
    }
  }
  const byFolder = new Map();
  for (const [key, seen] of firstSeen) {
    const sep = key.indexOf('|');
    const folder = key.slice(0, sep);
    if (!byFolder.has(folder)) byFolder.set(folder, []);
    byFolder.get(folder).push({ sha256: key.slice(sep + 1), seen });
  }
  const order = new Map();
  for (const [folder, list] of byFolder) {
    list.sort((a, b) => a.seen.localeCompare(b.seen) || a.sha256.localeCompare(b.sha256));
    list.forEach((entry, i) => order.set(`${folder}|${entry.sha256}`, i + 1));
  }
  return order;
}

// Display version numbers for global instruction files, by content
// hash and first appearance, mirroring skillVersionOrder: the highest
// number is the latest tested instructions content.
export function instructionVersionOrder(jobs) {
  const firstSeen = new Map();
  for (const job of jobs ?? []) {
    for (const cfg of job.configSnapshots ?? []) {
      const gi = cfg.globalInstructions;
      if (!gi?.sha256) continue;
      const times = (job.executions ?? [])
        .filter((e) => e.configSnapshotId === cfg.snapshotId && e.createdAt)
        .map((e) => String(e.createdAt));
      const seen = times.length ? times.sort()[0] : String(job.createdAt ?? '');
      const prev = firstSeen.get(gi.sha256);
      if (!prev || seen.localeCompare(prev) < 0) firstSeen.set(gi.sha256, seen);
    }
  }
  const order = new Map();
  [...firstSeen.entries()]
    .sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]))
    .forEach(([sha], i) => order.set(sha, i + 1));
  return order;
}

export function versionedSkillVersions(snapshot, order) {
  return skillVersionsOf(snapshot).map((v) => ({
    ...v,
    version: order?.get(`${v.folder}|${v.sha256}`) ?? null,
  }));
}

// All versions of each skill folder and extension folder in a job pool,
// with the frozen file content per version, so reports can diff v1
// against v2. Versions are numbered by first appearance, matching
// skillVersionOrder; only folders with more than one version are
// returned. Extension identity is the bundle hash over its files.
export function skillAndExtensionVersions(jobs, orderJobs = jobs) {
  const executionsOf = (job, snapshotId) => (job.executions ?? [])
    .filter((e) => e.configSnapshotId === snapshotId)
    .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));
  const seenOf = (job, snapshotId) => String(executionsOf(job, snapshotId)[0]?.createdAt ?? job.createdAt ?? '');
  const bundleOf = (files) => {
    const sorted = [...files].sort((a, b) => String(a.path).localeCompare(String(b.path)));
    return { sorted, bundleSha: sha256(canonicalStringify(sorted.map((f) => ({ path: f.path, sha256: f.sha256 })))) };
  };
  const folderOf = (p) => {
    const parts = String(p).split('/');
    return parts[0] === 'packages' && parts.length > 1 ? parts[1] : parts[0];
  };
  // Version numbers come from the wider order pool (all finished visible
  // jobs), matching the numbers shown in result labels everywhere.
  const skillOrder = skillVersionOrder(orderJobs);
  const extSeen = new Map();
  for (const job of orderJobs ?? []) {
    for (const cfg of job.configSnapshots ?? []) {
      const byFolder = new Map();
      for (const f of cfg.extensions ?? []) {
        const folder = folderOf(f.path);
        const list = byFolder.get(folder) ?? [];
        list.push(f);
        byFolder.set(folder, list);
      }
      for (const [folder, files] of byFolder) {
        const { bundleSha } = bundleOf(files);
        const bySha = extSeen.get(folder) ?? new Map();
        const seen = seenOf(job, cfg.snapshotId);
        if (!bySha.has(bundleSha) || seen.localeCompare(bySha.get(bundleSha)) < 0) bySha.set(bundleSha, seen);
        extSeen.set(folder, bySha);
      }
    }
  }
  const extVersion = new Map();
  for (const [folder, bySha] of extSeen) {
    [...bySha.entries()]
      .sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]))
      .forEach(([sha], i) => extVersion.set(`${folder}|${sha}`, i + 1));
  }
  const skills = new Map();
  const extensions = new Map();
  for (const job of jobs ?? []) {
    for (const cfg of job.configSnapshots ?? []) {
      const executions = executionsOf(job, cfg.snapshotId);
      const seen = String(executions[0]?.createdAt ?? job.createdAt ?? '');
      const executionId = executions[0]?.id ?? null;
      for (const v of skillVersionsOf(cfg)) {
        const files = (cfg.skills ?? []).filter(
          (f) => String(f.path).split('/')[0] === v.folder && f.sha256 === v.sha256,
        );
        const main = files.find((f) => String(f.path).endsWith('/SKILL.md')) ?? files[0];
        const bySha = skills.get(v.folder) ?? new Map();
        if (!bySha.has(v.sha256)) {
          const rev = (cfg.revisions ?? []).find((r) => String(r.path ?? '').split('/').pop() === v.folder);
          bySha.set(v.sha256, { version: skillOrder.get(`${v.folder}|${v.sha256}`) ?? null, sha256: v.sha256, commit: rev?.commit ?? null, source: rev?.source ?? null, content: main?.content ?? '', executionId, seen });
        }
        skills.set(v.folder, bySha);
      }
      const extByFolder = new Map();
      for (const f of cfg.extensions ?? []) {
        const folder = folderOf(f.path);
        const list = extByFolder.get(folder) ?? [];
        list.push(f);
        extByFolder.set(folder, list);
      }
      for (const [folder, files] of extByFolder) {
        const { sorted, bundleSha } = bundleOf(files);
        const bySha = extensions.get(folder) ?? new Map();
        if (!bySha.has(bundleSha)) {
          const pkg = (cfg.packagesResolved ?? []).find((p) => p.slug === folder);
          bySha.set(bundleSha, {
            version: extVersion.get(`${folder}|${bundleSha}`) ?? null,
            sha256: bundleSha,
            commit: pkg?.commit ?? null,
            source: pkg?.source ?? null,
            content: sorted.map((f) => `--- ${f.path}\n${f.content ?? ''}`).join('\n\n'),
            executionId,
            seen,
            files: sorted.map((f) => f.path),
          });
        }
        extensions.set(folder, bySha);
      }
    }
  }
  const finish = (map) => [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, bySha]) => {
      const versions = [...bySha.values()]
        .sort((a, b) => (a.version ?? Number.MAX_SAFE_INTEGER) - (b.version ?? Number.MAX_SAFE_INTEGER)
          || a.seen.localeCompare(b.seen) || a.sha256.localeCompare(b.sha256));
      let next = versions.reduce((m, v) => Math.max(m, v.version ?? 0), 0);
      versions.forEach((v) => { if (v.version == null) { next += 1; v.version = next; } delete v.seen; });
      return { name, versions };
    })
    .filter((group) => group.versions.length > 1);
  return { skills: finish(skills), extensions: finish(extensions) };
}

// Per-problem activity statistics across all jobs and configurations.
// Durations come from every succeeded execution; idle measures only
// from executions measured by the runner (activityStats present).
// Keyed by task set and problem so values describe the task itself,
// not any single configuration or run.
// Coverage of one task set per preset across finished jobs: the share
// of task × iteration slots whose latest execution succeeded. Used to
// recommend skipping well-covered configurations on a new run.
export function presetCoverage(jobs, taskSetId, iterations = 0) {
  const byPreset = new Map();
  for (const job of jobs ?? []) {
    if (job.taskSetSnapshot?.taskSetId !== taskSetId) continue;
    const totalTasks = job.taskSetSnapshot.items?.length ?? 0;
    for (const cfg of job.configSnapshots ?? []) {
      if (!cfg.presetId) continue;
      let group = byPreset.get(cfg.presetId);
      if (!group) {
        group = { presetId: cfg.presetId, slots: new Map(), latestSnapshot: null, latestJobCreatedAt: null, totalTasks: 0, maxIteration: 0 };
        byPreset.set(cfg.presetId, group);
      }
      group.totalTasks = Math.max(group.totalTasks, totalTasks);
      if (!group.latestJobCreatedAt || String(job.createdAt).localeCompare(String(group.latestJobCreatedAt)) >= 0) {
        group.latestSnapshot = cfg;
        group.latestJobCreatedAt = job.createdAt;
      }
      for (const e of (job.executions ?? []).filter((x) => x.configSnapshotId === cfg.snapshotId)) {
        const iteration = e.iteration ?? 1;
        group.maxIteration = Math.max(group.maxIteration, iteration);
        const key = `${e.taskOrdinal}:${iteration}`;
        const prev = group.slots.get(key);
        if (!prev || String(job.createdAt).localeCompare(String(prev.jobCreatedAt)) >= 0) {
          group.slots.set(key, { status: e.environmentExclusion?.reason ?? e.status, jobCreatedAt: job.createdAt });
        }
      }
    }
  }
  const result = new Map();
  for (const [presetId, group] of byPreset) {
    const iters = iterations > 0 ? iterations : (group.maxIteration || 1);
    const totalSlots = group.totalTasks * iters;
    let coveredSlots = 0;
    for (const [key, slot] of group.slots) {
      const iteration = Number(key.split(':')[1]);
      if (iteration <= iters && slot.status === 'succeeded') coveredSlots += 1;
    }
    result.set(presetId, {
      presetId, totalTasks: group.totalTasks, iterations: iters, totalSlots, coveredSlots,
      coverage: totalSlots ? coveredSlots / totalSlots : 0,
      latestSnapshot: group.latestSnapshot, latestJobCreatedAt: group.latestJobCreatedAt,
    });
  }
  return result;
}

export function taskActivityStats(jobs) {
  const percentile = (values, p) => {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  };
  const byTask = new Map();
  for (const job of jobs ?? []) {
    const snapshot = job.taskSetSnapshot ?? {};
    const items = new Map((snapshot.items ?? []).map((i) => [i.ordinal, i]));
    for (const e of job.executions ?? []) {
      if (e.environmentExclusion) continue;
      const item = items.get(e.taskOrdinal);
      const problemId = e.problemId ?? item?.problemId ?? null;
      const key = `${snapshot.taskSetId ?? ''}|${problemId ?? e.taskOrdinal}`;
      let group = byTask.get(key);
      if (!group) {
        group = {
          taskSetId: snapshot.taskSetId ?? null, taskSetName: snapshot.name ?? null,
          ordinal: e.taskOrdinal, problemId,
          frontendId: item?.frontendId ?? null, slug: item?.slug ?? null, title: item?.title ?? null,
          runs: 0, succeeded: 0, measuredRuns: 0, qualityRuns: 0,
          durations: [], idleTool: [], idleStreaming: [], toolMedians: [], locs: [],
          toolErrors: [], testRuns: [], reworkEdits: [],
        };
        byTask.set(key, group);
      }
      group.runs += 1;
      if (e.activityStats) group.measuredRuns += 1;
      if (e.status === 'succeeded') {
        group.succeeded += 1;
        if (typeof e.durationMs === 'number') group.durations.push(e.durationMs);
        if (e.activityStats) {
          if (typeof e.activityStats.maxIdleToolMs === 'number') group.idleTool.push(e.activityStats.maxIdleToolMs);
          if (typeof e.activityStats.maxIdleStreamingMs === 'number') group.idleStreaming.push(e.activityStats.maxIdleStreamingMs);
          if (typeof e.activityStats.medianToolMs === 'number') group.toolMedians.push(e.activityStats.medianToolMs);
          if (typeof e.activityStats.toolErrors === 'number') group.toolErrors.push(e.activityStats.toolErrors);
          if (typeof e.activityStats.testRuns === 'number') group.testRuns.push(e.activityStats.testRuns);
          if (typeof e.activityStats.reworkEdits === 'number') group.reworkEdits.push(e.activityStats.reworkEdits);
        }
        if (typeof e.qualityStats?.solutionLoc === 'number') {
          group.locs.push(e.qualityStats.solutionLoc);
          group.qualityRuns += 1;
        }
      }
    }
  }
  return [...byTask.values()]
    .map(({ durations, idleTool, idleStreaming, toolMedians, locs, toolErrors, testRuns, reworkEdits, ...group }) => ({
      ...group,
      medianDurationMs: median(durations),
      p90IdleToolMs: percentile(idleTool, 0.9),
      p90IdleStreamingMs: percentile(idleStreaming, 0.9),
      medianToolMs: median(toolMedians),
      medianLoc: median(locs),
      medianToolErrors: median(toolErrors),
      medianTestRuns: median(testRuns),
      medianReworkEdits: median(reworkEdits),
    }))
    .sort((a, b) => String(a.taskSetName).localeCompare(String(b.taskSetName)) || a.ordinal - b.ordinal);
}

// Per-job comparison (pyramid-principle report data): configurations of one
// job ranked by the shared pairwise rules in rankComparison, over figures
// from eligible executions. Numbers are never merged across configurations;
// each figure stays under its own recorded conditions and is labelled by
// evidence level.
export function compareJob(job, versionOrder = skillVersionOrder([job]), instructionOrder = null) {
  const snapshot = job.taskSetSnapshot;
  const byOrdinal = new Map((snapshot?.items ?? []).map((i) => [i.ordinal, i]));
  const charged = rankingExecutions(job.executions ?? []);
  const normalization = jobNormalization(job);
  const effective = normalization.applied ? charged.filter((e) => normalization.keptIds.has(e.id)) : charged;

  const configurations = (job.configSnapshots ?? []).map((cfg) => {
    const executions = effective.filter((e) => e.configSnapshotId === cfg.snapshotId);
    const summary = summarizeExecutions(executions, byOrdinal);
    const rawExecutions = charged.filter((e) => e.configSnapshotId === cfg.snapshotId);
    const rawSummary = normalization.applied ? summarizeExecutions(rawExecutions, byOrdinal) : summary;
    const corrections = (job.executions ?? []).filter(e => e.configSnapshotId === cfg.snapshotId && e.usageCorrection);
    const normalizedOut = normalization.droppedByConfig.get(cfg.snapshotId) ?? 0;
    const eligible = eligibleExecutions(executions, byOrdinal);
    return {
      snapshotId: cfg.snapshotId,
      isReference: isPlainPiSnapshot(cfg),
      name: cfg.name,
      provider: cfg.provider,
      modelId: cfg.modelId,
      skillVersions: versionedSkillVersions(cfg, versionOrder),
      globalInstructions: cfg.globalInstructions ?? null,
      globalInstructionsVersion: cfg.globalInstructions?.sha256
        ? instructionOrder?.get(cfg.globalInstructions.sha256) ?? null : null,
      packagesResolved: cfg.packagesResolved ?? [],
      extensionCount: (cfg.extensions ?? []).length,
      piVersion: cfg.piVersion ?? null,
      runner: cfg.runner ?? null,
      limits: cfg.limits ?? null,
      successful: executions.filter((e) => e.status === 'succeeded').length,
      planned: executions.length,
      normalizedOut,
      statusCounts: rawSummary.statusCounts,
      exclusions: {
        ...rawSummary.exclusions,
        ...(normalizedOut > 0 ? { normalized: normalizedOut } : {}),
      },
      usage: summary.usage,
      observations: observations((job.executions ?? []).filter(e => e.configSnapshotId === cfg.snapshotId)),
      usageCorrections: {
        recalculated: corrections.filter(e => e.usageCorrection.usageComplete).length,
        incomplete: corrections.filter(e => !e.usageCorrection.usageComplete).length,
      },
      cost: summary.cost,
      duration: summary.duration,
      eligibleExecutionIds: eligible.map((e) => e.id),
      executionIds: executions.map((e) => e.id),
    };
  });

  const perProblem = (snapshot?.items ?? []).map((item) => {
    const medians = {};
    for (const cfg of configurations) {
      const eligible = eligibleExecutions(
        effective.filter((e) => e.configSnapshotId === cfg.snapshotId && e.taskOrdinal === item.ordinal),
        byOrdinal,
      );
      medians[cfg.snapshotId] = eligible.length ? median(eligible.map((e) => e.durationMs)) : null;
    }
    const present = Object.entries(medians).filter(([, v]) => v !== null);
    let winnerSnapshotId = null;
    if (present.length === configurations.length && configurations.length > 1) {
      const sorted = [...present].sort((a, b) => a[1] - b[1]);
      if (sorted[0][1] < sorted[1][1]) winnerSnapshotId = sorted[0][0];
    }
    return {
      ordinal: item.ordinal, problemId: item.problemId, title: item.title, medians, winnerSnapshotId,
      normalizedOut: normalization.droppedSlots.some((s) => s.ordinal === item.ordinal),
    };
  });

  const wins = Object.fromEntries(configurations.map((c) => [c.snapshotId, 0]));
  let problemsCompared = 0;
  for (const row of perProblem) {
    if (Object.values(row.medians).every((v) => v !== null) && configurations.length > 1) problemsCompared += 1;
    if (row.winnerSnapshotId) wins[row.winnerSnapshotId] += 1;
  }

  const entries = configurations.map((cfg, index) => ({
    samples: charged.filter(e => e.configSnapshotId === cfg.snapshotId).map(execution => ({
      execution, key: JSON.stringify([comparisonScope(job.configSnapshots[index]), execution.taskOrdinal]),
      reason: !job.configSnapshots[index].conditionManifest || !byOrdinal.get(execution.taskOrdinal)?.sha256
        ? 'incomplete' : exclusionReason(execution, byOrdinal.get(execution.taskOrdinal)),
    })),
  }));
  const comparison = rankComparison(configurations, entries, matchSamples(entries), TERMINAL_JOB_STATUSES.has(job.status));

  return {
    jobId: job.id,
    taskSetId: job.taskSetId,
    taskSetName: snapshot?.name ?? null,
    status: job.status,
    createdAt: job.createdAt,
    configurations,
    perProblem,
    headToHead: { wins, problemsCompared },
    comparison,
    normalization: normalizationSummary(normalization),
  };
}
