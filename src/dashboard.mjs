import { observations } from './observations.mjs';
import { MIN_REPEATS } from './winner.mjs';
import {
  canonicalStringify, comparisonScope, exclusionReason, jobComboKey, rankingExecutions, latestExecutions, median,
  partitionArchivedJobs, rankComparison, matchSamples, isPlainPiSnapshot, sha256, skillVersionOrder, snapshotKeyOf,
  summarizeExecutions, versionedSkillVersions,
} from './reports.mjs';

const finished = new Set(['completed', 'partly_completed', 'cancelled', 'interrupted']);
const DIFFICULTY_ORDER = ['Easy', 'Medium', 'Hard'];

// Older snapshots omit fields that newer ones always write (absent
// includeContextFiles means false, absent skills means empty). Fill the
// defaults before comparing or hashing manifests, so one frozen setup
// stays one version across snapshot format changes.
// One measured version = one preset with one skill/instructions
// content. The version follows the skill files, the global instructions
// file and the extension files (code, like skills); a model change or a
// configuration change alone does not start a new version, because the
// content under test is unchanged. Provider/model stay on the snapshot
// for reporting and for the mixed-model ranking guard, but they are not
// part of the version key.
function snapshotVersionId(c, preset) {
  const files = (list) => (list ?? []).map(f => [f.path, f.sha256])
    .sort((a, b) => a[0].localeCompare(b[0]) || String(a[1]).localeCompare(String(b[1])));
  return sha256(canonicalStringify([
    preset, files(c.skills), files(c.extensions), c.globalInstructions?.sha256 ?? null,
  ]));
}

function normalizedManifest(snapshot) {
  const raw = snapshot?.conditionManifest;
  if (!raw) return null;
  try {
    const manifest = JSON.parse(raw);
    return canonicalStringify({
      ...manifest,
      includeContextFiles: Boolean(manifest.includeContextFiles),
      globalInstructions: manifest.globalInstructions ?? null,
      noExtensions: Boolean(manifest.noExtensions),
      noBuiltinTools: Boolean(manifest.noBuiltinTools),
      skills: manifest.skills ?? [],
      extensions: manifest.extensions ?? [],
      packagesResolved: manifest.packagesResolved ?? [],
    });
  } catch {
    return raw;
  }
}

// Keep preset identity separate from the frozen version and the display name.
// An identical setup in another live group must never import its measurements.
function groupJobs(jobs, groups) {
  const collections = new Map(groups.map(group => [group.id, { group, jobs: [] }]));
  const byPreset = new Map(groups.flatMap(g => g.members.map(p => [p.id, g.id])));
  const active = new Map();

  for (const job of jobs.filter(job => !job.archivedAt)) {
    const ids = new Set(job.configSnapshots.map(c => byPreset.get(c.presetId)));
    const combo = jobComboKey(job);
    const key = (ids.size === 1 && [...ids][0]) || combo || job.id;
    if (!collections.has(key)) collections.set(key, { group: null, jobs: [] });
    collections.get(key).jobs.push(job);
    if (combo) active.set(combo, { key, configs: job.configSnapshots });
  }

  // Retrieved jobs predate the active preset IDs. Match equal manifests
  // one to one, including setups with two identical configurations.
  for (const job of jobs.filter(job => job.archivedAt)) {
    const match = active.get(jobComboKey(job));
    if (!match) continue;
    const remaining = [...match.configs];
    const configSnapshots = job.configSnapshots.map(c => {
      const index = remaining.findIndex(a => normalizedManifest(a) === normalizedManifest(c));
      return { ...c, presetId: remaining.splice(index, 1)[0].presetId };
    });
    collections.get(match.key).jobs.push({ ...job, configSnapshots });
  }
  return collections;
}

// Canonical display numbers for preset versions: first appearance over
// every visible job (any status). Result pools usually hold only a
// subset of a preset's history (one group, one task set, finished jobs),
// so numbering inside the pool relabels the same frozen setup at every
// level (v5 on the group page, v2 in a running job's projection). One
// global order keeps a version's number identical everywhere.
function presetVersionOrder(jobs) {
  const counts = new Map();
  const order = new Map();
  const sorted = [...(jobs ?? [])].sort((a, b) =>
    String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? ''))
    || String(a.id ?? '').localeCompare(String(b.id ?? '')));
  for (const job of sorted) {
    if (!job.taskSetSnapshot) continue;
    for (const c of job.configSnapshots ?? []) {
      const preset = c.presetId || c.snapshotId;
      const key = `${preset}|${snapshotVersionId(c, preset)}`;
      if (!order.has(key)) {
        const next = (counts.get(preset) ?? 0) + 1;
        counts.set(preset, next);
        order.set(key, next);
      }
    }
  }
  return order;
}

// Newest setup version per preset over every visible job, including
// running ones whose measurements are not finished yet. The dashboard
// shows it as a provisional newest sub-row so the latest version number
// matches the running job's own report.
function newestVersionMeta(jobs, order, presetOrder) {
  const meta = new Map();
  const sorted = [...(jobs ?? [])].sort((a, b) =>
    String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? ''))
    || String(a.id ?? '').localeCompare(String(b.id ?? '')));
  for (const job of sorted) {
    if (!job.taskSetSnapshot) continue;
    for (const c of job.configSnapshots ?? []) {
      const preset = c.presetId || c.snapshotId;
      const id = snapshotVersionId(c, preset);
      const version = presetOrder?.get(`${preset}|${id}`);
      if (version == null) continue;
      const current = meta.get(preset);
      if (!current || version > current.version) {
        meta.set(preset, {
          version, versionId: id, modelId: c.modelId ?? null,
          skills: versionedSkillVersions(c, order),
        });
      }
    }
  }
  return meta;
}

export { comparisonScope } from './reports.mjs';

function indexJobs(jobs, order, presetOrder = null, scope = null) {
  const versions = new Map();
  const sets = new Map();
  const runs = [];

  for (const job of jobs) {
    const snapshot = job.taskSetSnapshot;
    const setKey = sha256(snapshotKeyOf(snapshot));
    sets.set(setKey, { key: setKey, id: snapshot.taskSetId, name: snapshot.name });
    const items = new Map(snapshot.items.map(i => [i.ordinal, i]));
    const latest = rankingExecutions(job.executions);
    const run = {
      id: job.id, setKey, name: snapshot.name, createdAt: job.createdAt, status: job.status,
      sleepRetries: job.finalized || latest.some(e => ['planned','running'].includes(e.status)) ? [] :
        latest.filter(e => e.environmentExclusion).map(e => ({
          id: e.id, preset: job.configSnapshots.find(c => c.snapshotId === e.configSnapshotId)?.presetId,
        })),
      planned: job.plannedCount, successful: latest.filter(e => e.status === 'succeeded').length, versions: [],
    };
    runs.unshift(run);

    for (const c of job.configSnapshots) {
      if (scope && comparisonScope(c) !== scope) continue;
      const preset = c.presetId || c.snapshotId;
      if (!versions.has(preset)) versions.set(preset, new Map());
      const history = versions.get(preset);
      const id = snapshotVersionId(c, preset);
      if (!history.has(id)) {
        history.set(id, {
          id, preset, version: presetOrder?.get(`${preset}|${id}`) ?? history.size + 1, samples: [], skills: versionedSkillVersions(c, order),
          revisions: c.revisions?.map(r => ({ ...r })) ?? (c.packagesResolved ?? []).map(({ source, commit }) => ({ source, commit })),
          packages: (c.packagesResolved ?? []).map(p => ({ source: p.source, slug: p.slug, version: p.version, commit: p.commit })),
          provider: c.provider, modelId: c.modelId,
          models: (c.provider || c.modelId) ? [{ provider: c.provider ?? null, modelId: c.modelId ?? null }] : [],
          isReference: isPlainPiSnapshot(c), piVersion: c.piVersion, firstSeen: job.createdAt,
          globalInstructions: c.globalInstructions ?? null,
        });
      }
      const version = history.get(id);
      // One content version can be measured under several models; keep
      // every provider/model pair so rows never claim a single wrong one.
      if ((c.provider || c.modelId) && !version.models.some(m => m.provider === c.provider && m.modelId === c.modelId)) {
        version.models.push({ provider: c.provider ?? null, modelId: c.modelId ?? null });
      }
      if (c.revisions?.length) version.revisions = c.revisions.map(r => ({ ...r }));
      version.name = c.name;
      version.lastSeen = job.createdAt;
      run.versions.push(id);
      const environment = comparisonScope(c);
      for (const execution of latest.filter(e => e.configSnapshotId === c.snapshotId)) {
        const item = items.get(execution.taskOrdinal);
        const reason = !c.conditionManifest || !item?.sha256 ? 'incomplete'
          : exclusionReason(execution, item);
        const key = JSON.stringify([environment, c.provider, c.modelId, setKey, execution.taskOrdinal]);
        version.samples.push({
          execution: { ...execution, jobId: job.id, taskOrdinal: key, modelKey: [c.provider, c.modelId] },
          setKey, key, environment, modelId: c.modelId, reason, item,
        });
      }
    }
  }
  // Compare recorded Git commit dates only within one repository and path.
  for (const history of versions.values()) {
    const all = [...history.values()].flatMap(v => v.revisions);
    for (const rev of all) {
      if (!rev.committedAt) {
        // Older package snapshots can have a release number without Git dates.
        const releases = [...history.values()].flatMap(v => v.packages)
          .filter(p => p.source === rev.source && /^\d+\.\d+\.\d+$/.test(p.version));
        const version = releases.find(p => p.commit === rev.commit)?.version;
        const sorted = [...new Set(releases.map(p => p.version))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
        if (version && sorted.length > 1) rev.recency = version === sorted.at(-1) ? 'Highest tested release' : 'Earlier release';
        continue;
      }
      const dates = new Set(all.filter(r => r.source === rev.source && r.path === rev.path && r.committedAt)
        .map(r => r.committedAt));
      rev.recency = dates.size < 2 ? null : [...dates].sort().at(-1) === rev.committedAt ? 'Newest tested' : 'Older';
    }
  }
  return { sets, runs, versions };
}

function ranking(entries, detail, live = false, allowPartial = true) {
  // A third setup with no overlap must not erase existing comparisons.
  // For uneven coverage use only real head-to-head matches and normalize
  // by opponents played. Never award a trophy on a partial schedule.
  if (allowPartial && entries.length > 2) {
    const coverage = entries.map(e => new Set(e.samples.filter(s => !s.reason).map(s => s.key)));
    const counts = new Map();
    for (const keys of coverage) for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
    if ([...counts.values()].some(n => n >= 2 && n < entries.length)) {
      const rows = entries.map(entry => ranking([entry], detail).rows[0]);
      const matches = rows.map(() => []);
      for (let i = 0; i < rows.length; i++) for (let j = i+1; j < rows.length; j++) {
        const pair = ranking([entries[i], entries[j]], detail, live);
        if (!pair.comparable) continue;
        for (const index of [i,j]) {
          const row = pair.rows.find(r => r.id === rows[index].id);
          matches[index].push(row);
          if (row.reference) Object.assign(rows[index], row);
        }
      }
      rows.forEach((row,i) => {
        if (!matches[i].length) { row.pending = true; return; }
        const sum = key => matches[i].reduce((n,r) => n+r.record[key],0);
        row.record = { wins: sum('wins'), draws: sum('draws'), losses: sum('losses') };
        row.score = (row.record.losses + row.record.draws / 2) / matches[i].length;
      });
      rows.sort((a,b) => (a.score ?? Infinity) - (b.score ?? Infinity));
      return { rows, comparable: rows.some(r => r.record), observationsOnly: true,
        partial: true, winnerId: null, iterations: 0, matched: 0 };
    }
  }
  const matched = matchSamples(entries);
  // Disjoint entries (versions that ran different task sets) match nothing.
  // Fall back to each entry's own eligible samples for display; the
  // comparable flag below still withholds scores and winner.
  const useOwnSamples = matched.every(m => m.length === 0);
  const rows = entries.map(({ samples, ...entry }, index) => {
    const kept = useOwnSamples ? samples.filter(s => !s.reason).map(s => s.execution) : matched[index];
    const inputs = new Map(samples.map(s => [s.execution.taskOrdinal, s.item]));
    const summary = summarizeExecutions(kept, inputs);
    const exclusions = {};
    const keptIds = new Set(kept.map(e => e.id));
    for (const sample of samples) {
      if (keptIds.has(sample.execution.id)) continue;
      const reason = sample.reason ?? 'unmatched';
      exclusions[reason] = (exclusions[reason] ?? 0) + 1;
    }
    return {
      ...entry, snapshotId: entry.id, duration: summary.duration,
      observations: observations(samples.map(s => s.execution)),
      available: samples.filter(s => !s.reason).length, successful: kept.length, excluded: samples.length - kept.length, exclusions,
      usage: summary.usage?.executions === kept.length ? summary.usage : null,
      cost: summary.cost?.executions === kept.length ? summary.cost : null,
      loc: summary.loc?.executions === kept.length ? summary.loc : null,
      process: summary.process?.executions === kept.length ? summary.process : null,
      executionIds: detail ? [...keptIds] : undefined,
    };
  });

  const iterations = rows.length ? Math.min(...rows.map(r => r.duration.distinctIterationCount)) : 0;
  const mixedModels = useOwnSamples && new Set(rows.map(r => JSON.stringify([r.provider, r.modelId]))).size > 1;
  const ready = entries.every(entry => !entry.provisional
    || entry.samples.some(s => !s.reason && s.execution.jobId === entry.jobId));
  const common = matched[0] ?? [];
  const comparison = rankComparison(rows, entries, matched, ready && !mixedModels);
  const comparable = rows.length > 1 && ['benchmark', 'preview'].includes(comparison.level);
  if (comparable) {
    for (const row of rows) row.score = comparison.scores[row.id];
    rows.sort((a, b) => a.score - b.score);
  }

  return {
    rows, iterations, comparable, mixedModels, matched: Math.min(...matched.map(batch => batch.length), common.length),
    observationsOnly: comparison.level === 'preview',
    leaderId: comparison.leaderSnapshotId, award: comparison.award,
    winnerId: comparable && !live ? comparison.winnerSnapshotId : null,
  };
}

// One representative version per preset: the best-ranked version when the
// versions are comparable, otherwise the version with at least two
// iterations and the most measurements (chosen by coverage).
function representativeFor(entries, detail) {
  const report = ranking(entries, detail);
  const coverage = v => v.samples.filter(s => !s.reason).length;
  const entryIterations = v => new Set(v.samples.filter(s => !s.reason).map(s => s.execution.iteration)).size;
  if (report.comparable) {
    return { selected: entries.find(v => v.id === report.rows[0].id), report, pickedByPerformance: false };
  }
  // No head-to-head basis: still show the best version. Rank versions by
  // their own-sample evidence in the usual criteria order (passes, usable,
  // time, tokens, spread), preferring versions with at least two
  // iterations, then widest coverage, then the newest version.
  const rowById = new Map(report.rows.map(r => [r.id, r]));
  const per = (v, pick, fallback) => { const x = pick(rowById.get(v.id)); return x == null ? fallback : x; };
  const selected = [...entries].sort((a, b) =>
    (entryIterations(b) >= 2) - (entryIterations(a) >= 2)
    || per(b, r => r?.evidence?.passRate, -1) - per(a, r => r?.evidence?.passRate, -1)
    || per(b, r => r?.evidence?.usableRate, -1) - per(a, r => r?.evidence?.usableRate, -1)
    || per(a, r => r?.evidence?.medianTime, Infinity) - per(b, r => r?.evidence?.medianTime, Infinity)
    || per(a, r => r?.evidence?.medianTokens, Infinity) - per(b, r => r?.evidence?.medianTokens, Infinity)
    || per(a, r => r?.evidence?.spread, Infinity) - per(b, r => r?.evidence?.spread, Infinity)
    || coverage(b) - coverage(a)
    || b.version - a.version)[0];
  return { selected, report, pickedByPerformance: true };
}

function compareScope(versions, detail, setKey = null, difficulty = null, difficultyOf = null, newestMeta = null) {
  const representatives = [];
  const versionEntries = new Map();
  for (const [preset, history] of versions) {
    const entries = [...history.values()].map(v => ({
      ...v,
      samples: v.samples.filter(s => (!setKey || s.setKey === setKey)
        && (!difficulty || difficultyOf?.(s.item.problemId) === difficulty)),
    })).filter(v => v.samples.length);
    if (!entries.length) continue;
    const { selected, report, pickedByPerformance } = representativeFor(entries, detail);
    if (detail) versionEntries.set(preset, entries);
    // When the newest version is not the representative, carry it along as
    // a sub-row of the same configuration: its own median plus the median
    // difference against the representative on shared (matched) tests.
    // It never enters the ranking itself, so it cannot break the shared
    // basis the other configurations are compared on.
    let newest = null;
    const newestEntry = [...entries].sort((a, b) => b.version - a.version)[0];
    if (detail && newestEntry.id !== selected.id) {
      const modelKeys = (e) => new Set((e.models?.length ? e.models : [{ provider: e.provider, modelId: e.modelId }])
        .map(m => `${m.provider ?? ''}/${m.modelId ?? ''}`));
      const newestKeys = modelKeys(newestEntry);
      const sameModel = [...modelKeys(selected)].some(k => newestKeys.has(k));
      const pair = sameModel ? matchSamples([selected, newestEntry]) : [];
      const sharedExecutions = pair.length ? Math.min(...pair.map(batch => batch.length)) : 0;
      const repMedian = sharedExecutions ? median(pair[0].map(e => e.durationMs)) : null;
      const newMedian = sharedExecutions ? median(pair[1].map(e => e.durationMs)) : null;
      const solo = ranking([newestEntry], detail).rows[0];
      newest = {
        version: newestEntry.version, versionId: newestEntry.id, modelId: newestEntry.modelId ?? null,
        skills: newestEntry.skills ?? [],
        duration: solo.duration, sharedExecutions,
        deltaPct: repMedian && newMedian != null ? Math.round((newMedian / repMedian - 1) * 1000) / 10 : null,
      };
    }
    // A newer setup exists only in running or queued jobs: show it as a
    // provisional newest (overall scope only) with no finished duration.
    const meta = !setKey && !difficulty ? newestMeta?.get(preset) : null;
    if (detail && meta && meta.versionId !== selected.id && meta.version > (newestEntry?.version ?? 0)) {
      newest = {
        version: meta.version, versionId: meta.versionId, modelId: meta.modelId ?? null,
        skills: meta.skills ?? [], duration: { median: null }, sharedExecutions: 0, deltaPct: null, provisional: true,
      };
    }
    representatives.push({
      ...selected, id: preset, name: entries.reduce((a, b) => a.lastSeen > b.lastSeen ? a : b).name, versionId: selected.id,
      // The row ranks the selected (best) version only: its label, models
      // and measurements all come from that one version.
      samples: [...selected.samples], versionCount: entries.length,
      models: selected.models ?? [],
      selection: entries.length === 1 ? 'only' : report.leaderId ? 'best' : report.comparable ? 'tie' : pickedByPerformance ? 'best' : 'coverage',
      versions: detail ? report : undefined,
      newest: newest ?? undefined,
    });
  }
  const plain = representatives.find(entry => entry.isReference);
  if (detail && plain) {
    for (const row of representatives) {
      const entries = versionEntries.get(row.id);
      if (entries.some(entry => entry.isReference)) continue;
      attachVersionReference(row.versions, entries, plain);
    }
  }
  return ranking(representatives, detail);
}

// Plain Pi supplies the baseline only. Its presence must not change which
// versions win or the executions used for the displayed rates and spread.
function attachVersionReference(report, entries, plain) {
  if (!report.matched) {
    for (const entry of entries) {
      const pair = ranking([plain, entry], true);
      const row = report.rows.find(r => r.id === entry.id);
      if (pair.comparable) row.reference = pair.rows.find(r => r.id === entry.id).reference;
    }
    return;
  }
  const comparison = ranking([plain, ...entries], true, false, false);
  if (!comparison.comparable) return;

  const byId = new Map(comparison.rows.map(row => [row.id, row]));
  for (const version of report.rows) {
    const paired = byId.get(version.id);
    const ids = new Set(paired.executionIds);
    if (version.executionIds.some(id => !ids.has(id))) continue;
    if (version.evidence.trials !== paired.evidence.trials
      || version.evidence.passRate !== paired.evidence.passRate
      || version.evidence.usableRate !== paired.evidence.usableRate) continue;
    version.reference = paired.reference;
  }
}

export function dashboardResults(jobs, groups, key = null, difficultyOf = null, planScope = comparisonScope) {
  const visible = partitionArchivedJobs(jobs).visible.filter(job => finished.has(job.status) && job.taskSetSnapshot);
  const allVisible = partitionArchivedJobs(jobs).visible;
  const order = skillVersionOrder(allVisible);
  const presetOrder = presetVersionOrder(allVisible);
  const newestMeta = newestVersionMeta(allVisible, order, presetOrder);
  const reports = [];
  for (const [id, collection] of groupJobs(visible, groups)) {
    if (key && key !== id) continue;
    const { group, jobs: members } = collection;
    members.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const { versions, sets, runs } = indexJobs(members, order, presetOrder);
    const difficultyValues = difficultyOf
      ? [...new Set([...versions.values()].flatMap(h => [...h.values()])
        .flatMap(e => e.samples.map(s => difficultyOf(s.item.problemId))).filter(Boolean))]
      : [];
    const difficulties = key && difficultyOf
      ? [...DIFFICULTY_ORDER.filter(d => difficultyValues.includes(d)),
        ...difficultyValues.filter(d => !DIFFICULTY_ORDER.includes(d)).sort()]
        .map(difficulty => {
          const problems = new Set();
          for (const history of versions.values()) {
            for (const entry of history.values()) {
              for (const s of entry.samples) {
                if (difficultyOf(s.item.problemId) === difficulty) problems.add(s.item.problemId);
              }
            }
          }
          return { difficulty, taskCount: problems.size, report: compareScope(versions, true, null, difficulty, difficultyOf) };
        })
        .filter(d => d.report.rows.length)
      : undefined;
    // The header names the models actually measured in this group, not
    // the group's configured model (runs may use a per-run override).
    const measuredModels = [];
    for (const job of members) {
      for (const c of job.configSnapshots ?? []) {
        if (c.modelId && !measuredModels.includes(c.modelId)) measuredModels.push(c.modelId);
      }
    }
    reports.push({
      id, groupId: group?.id ?? null, name: group?.name ?? runs[0]?.name ?? 'Ungrouped',
      modelId: measuredModels.join(' · ') || group?.modelId || members.at(-1)?.configSnapshots[0]?.modelId,
      createdAt: runs[0]?.createdAt ?? null, runCount: runs.length, setCount: sets.size,
      memberCount: group?.members.filter(m => m.active !== false).length ?? versions.size,
      byModel: key && measuredModels.length > 1 ? measuredModels.map(modelId => ({
        modelId, report: compareScope(new Map([...versions].map(([preset, history]) => [preset,
          new Map([...history].map(([id,v]) => [id, { ...v, modelId, models: v.models.filter(m => m.modelId === modelId),
            samples: v.samples.filter(s => s.modelId === modelId) }]))])), true),
      })) : [],
      overall: compareScope(versions, Boolean(key), null, null, null, newestMeta),
      runs: key ? runs : undefined,
      taskSets: key ? [...sets.values()].reverse().map(set => ({
        ...set,
        scopes: [...new Map(members.filter(job => sha256(snapshotKeyOf(job.taskSetSnapshot)) === set.key)
          .flatMap(job => job.configSnapshots.map(c => [planScope(c), { id: planScope(c), model: c.modelId }]))).values()],
        modelIds: [...new Set(members
          .filter(job => sha256(snapshotKeyOf(job.taskSetSnapshot)) === set.key)
          .flatMap(job => (job.configSnapshots ?? []).map(c => c.modelId))
          .filter(Boolean))],
        report: compareScope(versions, true, set.key),
      })) : undefined,
      difficulties,
    });
  }
  return reports.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
}

// One leaderboard per individual task, pooled across every configuration
// group: each preset version enters with the samples it has for that task,
// ranked with the same comparison as a task-set scope. Only the top three
// performers are returned; a winner is named only under the same evidence
// rule as elsewhere (at least two shared iterations).
export function taskResults(jobs, groups) {
  const visible = partitionArchivedJobs(jobs).visible.filter(job => finished.has(job.status) && job.taskSetSnapshot);
  const allVisible = partitionArchivedJobs(jobs).visible;
  const order = skillVersionOrder(allVisible);
  const presetOrder = presetVersionOrder(allVisible);
  const { versions, sets } = indexJobs(visible, order, presetOrder);
  const groupNameByPreset = new Map((groups ?? []).flatMap(g => (g.members ?? []).map(m => [m.id, g.name])));
  const tasks = new Map();

  for (const [preset, history] of versions) {
    for (const entry of history.values()) {
      const byTask = new Map();
      for (const sample of entry.samples) {
        const key = sample.setKey + '/' + sample.item.ordinal;
        if (!byTask.has(key)) byTask.set(key, []);
        byTask.get(key).push(sample);
      }
      for (const [key, taskSamples] of byTask) {
        if (!tasks.has(key)) {
          const first = taskSamples[0];
          tasks.set(key, {
            setKey: first.setKey, taskOrdinal: first.item.ordinal,
            problemId: first.item.problemId, title: first.item.title, entries: [],
          });
        }
        const groupName = groupNameByPreset.get(preset);
        tasks.get(key).entries.push({
          ...entry, samples: taskSamples,
          name: groupName ? entry.name + ' · ' + groupName : entry.name,
        });
      }
    }
  }

  const results = [];
  for (const task of tasks.values()) {
    const eligible = task.entries.filter(e => e.samples.some(s => !s.reason));
    if (!eligible.length) continue;
    const report = ranking(eligible, true);
    if (!report.comparable) {
      report.rows.sort((a, b) => (a.duration.median ?? Infinity) - (b.duration.median ?? Infinity));
    }
    const set = sets.get(task.setKey);
    results.push({
      setId: set?.id ?? null, setName: set?.name ?? null,
      taskOrdinal: task.taskOrdinal, problemId: task.problemId, title: task.title,
      report: { ...report, rows: report.rows.slice(0, 3) },
    });
  }
  return results.sort((a, b) => (a.setName ?? '').localeCompare(b.setName ?? '')
    || String(a.setId ?? '').localeCompare(String(b.setId ?? ''))
    || a.taskOrdinal - b.taskOrdinal);
}

// Equalization basis for one preset: per task set, the (task, iteration)
// slots that at least one version measured successfully. A version entry
// lists the slots of that basis it has no successful sample for, so a
// custom run can fill exactly those gaps with the version's frozen setup.
// Entries carry a recommendation: only the newest version, the version
// currently representing the preset, and versions still close in a
// comparable ranking are worth equalizing. Superseded versions that rank
// last and clearly worse are marked outdated so the UI can skip them.
export function equalizationPlan(jobs, groups, groupId, presetId) {
  const visible = partitionArchivedJobs(jobs).visible.filter(job => finished.has(job.status) && job.taskSetSnapshot);
  const allVisible = partitionArchivedJobs(jobs).visible;
  const order = skillVersionOrder(allVisible);
  const presetOrder = presetVersionOrder(allVisible);
  const collection = groupJobs(visible, groups).get(groupId);
  if (!collection) return { entries: [] };
  const members = [...collection.jobs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const { versions, sets } = indexJobs(members, order, presetOrder);
  const history = versions.get(presetId);
  if (!history) return { entries: [] };

  const universe = new Map();
  const present = new Map();
  for (const entry of history.values()) {
    const bySet = new Map();
    for (const sample of entry.samples) {
      if (sample.reason) continue;
      const slot = sample.item.ordinal + '|' + sample.execution.iteration;
      if (!bySet.has(sample.setKey)) bySet.set(sample.setKey, new Set());
      bySet.get(sample.setKey).add(slot);
      if (!universe.has(sample.setKey)) universe.set(sample.setKey, new Set());
      universe.get(sample.setKey).add(slot);
    }
    present.set(entry.id, bySet);
  }

  const allEntries = [...history.values()].filter(v => v.samples.length);
  const globalRepresentative = allEntries.length ? representativeFor(allEntries, false).selected : null;
  const globalNewest = [...allEntries].sort((a, b) => b.version - a.version)[0] ?? null;
  const perSet = new Map();
  for (const setKey of universe.keys()) {
    const setEntries = allEntries
      .map(v => ({ ...v, samples: v.samples.filter(s => s.setKey === setKey) }))
      .filter(v => v.samples.length);
    if (!setEntries.length) continue;
    const { selected, report } = representativeFor(setEntries, false);
    const medians = report.rows.map(r => r.duration.median).filter(m => m != null);
    const bestMedian = medians.length ? Math.min(...medians) : null;
    const last = report.rows[report.rows.length - 1];
    const outdatedId = report.comparable && report.rows.length > 1 && last?.duration.median != null
      && bestMedian != null && last.duration.median > bestMedian * 1.25 ? last.id : null;
    perSet.set(setKey, {
      comparable: report.comparable,
      presentIds: new Set(setEntries.map(v => v.id)),
      representativeId: selected.id,
      newestId: [...setEntries].sort((a, b) => b.version - a.version)[0].id,
      outdatedId,
    });
  }

  const entries = [];
  for (const entry of history.values()) {
    for (const [setKey, slots] of universe) {
      const have = present.get(entry.id).get(setKey) ?? new Set();
      const missing = [...slots].filter(slot => !have.has(slot))
        .map(slot => { const [ordinal, iteration] = slot.split('|').map(Number); return { ordinal, iteration }; })
        .sort((a, b) => a.ordinal - b.ordinal || a.iteration - b.iteration);
      if (!missing.length) continue;
      const info = perSet.get(setKey);
      let recommended = true;
      let reason = 'close';
      if (entry.id === globalNewest?.id || entry.id === info?.newestId) reason = 'newest';
      else if (entry.id === globalRepresentative?.id || entry.id === info?.representativeId) reason = 'representative';
      else if (info?.presentIds.has(entry.id) && info.comparable && info.outdatedId !== entry.id) reason = 'close';
      else { recommended = false; reason = 'outdated'; }
      const set = sets.get(setKey);
      entries.push({
        versionId: entry.id, version: entry.version, modelId: entry.modelId ?? null, setKey,
        setId: set?.id ?? null, setName: set?.name ?? null,
        missingCount: missing.length, missing, recommended, reason,
      });
    }
  }
  return {
    entries: entries.sort((a, b) => a.version - b.version || (a.setName ?? '').localeCompare(b.setName ?? '')),
    newestVersion: globalNewest?.version ?? null,
  };
}

// Use all observed eligible slots in the same environment. A faster
// one-round version must not shrink the target for its own comparison.
export function groupEqualizationPlan(jobs, groups, groupId) {
  const visible = partitionArchivedJobs(jobs).visible.filter(job => finished.has(job.status) && job.taskSetSnapshot);
  const allVisible = partitionArchivedJobs(jobs).visible;
  const order = skillVersionOrder(allVisible);
  const presetOrder = presetVersionOrder(allVisible);
  const collection = groupJobs(visible, groups).get(groupId);
  if (!collection) return { entries: [] };
  const members = [...collection.jobs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const { versions, sets } = indexJobs(members, order, presetOrder);

  const addSlot = (bySet, sample) => {
    if (!bySet.has(sample.setKey)) bySet.set(sample.setKey, new Set());
    bySet.get(sample.setKey).add(sample.item.ordinal + '|' + sample.execution.iteration);
  };

  const basis = new Map();
  const newestByPreset = new Map();
  for (const [preset, history] of versions) {
    const entries = [...history.values()].filter(v => v.samples.length);
    if (!entries.length) continue;
    for (const entry of entries) {
      for (const sample of entry.samples) {
        if (sample.reason) continue;
        if (!basis.has(sample.environment)) basis.set(sample.environment, new Map());
        addSlot(basis.get(sample.environment), sample);
      }
    }
    newestByPreset.set(preset, [...entries].sort((a, b) => b.version - a.version)[0]);
  }

  const entries = [];
  for (const [preset, newest] of newestByPreset) {
    const environment = newest.samples.at(-1).environment;
    const have = new Map();
    for (const sample of newest.samples) {
      if (!sample.reason && sample.environment === environment) addSlot(have, sample);
    }
    for (const [setKey, slots] of basis.get(environment) ?? []) {
      const present = have.get(setKey) ?? new Set();
      const missing = [...slots].filter(slot => !present.has(slot))
        .map(slot => { const [ordinal, iteration] = slot.split('|').map(Number); return { ordinal, iteration }; })
        .sort((a, b) => a.ordinal - b.ordinal || a.iteration - b.iteration);
      if (!missing.length) continue;
      const set = sets.get(setKey);
      entries.push({
        presetId: preset, presetName: newest.name,
        versionId: newest.id, version: newest.version, setKey,
        setId: set?.id ?? null, setName: set?.name ?? null,
        missingCount: missing.length, missing,
      });
    }
  }
  return { entries: entries.sort((a, b) => a.presetName.localeCompare(b.presetName)
    || a.version - b.version || (a.setName ?? '').localeCompare(b.setName ?? '')) };
}

// One iteration per missing test: for each task keep only the smallest
// missing iteration number, so repeat runs converge on the full basis.
export function firstIterationPerTask(missing) {
  const byOrdinal = new Map();
  for (const slot of missing) {
    byOrdinal.set(slot.ordinal, Math.min(byOrdinal.get(slot.ordinal) ?? slot.iteration, slot.iteration));
  }
  return [...byOrdinal.entries()]
    .map(([ordinal, iteration]) => ({ ordinal, iteration }))
    .sort((a, b) => a.ordinal - b.ordinal);
}

// Old snapshots remain available as templates for new runs. Only current
// measurements can fill the equal-budget plan. Never rewrite reporting data.
export function planningJobs(jobs, limitsFor) {
  return jobs.map(job => {
    const legacy = new Set(job.configSnapshots.filter(c => c.runner === 'host-pi-rpc' && !c.limits?.schedule).map(c => c.snapshotId));
    if (!legacy.size) return job;
    return {
      ...job,
      configSnapshots: job.configSnapshots.map(c => legacy.has(c.snapshotId) ? { ...c, limits: limitsFor(c) } : c),
      executions: job.executions.map(e => legacy.has(e.configSnapshotId) ? { ...e, legacySchedule: true } : e),
    };
  });
}

// Iteration numbering restarts for each job. Count each successful
// slot once after retry reduction, even when several jobs use round 1.
function eligibleSlots(entry, setKey) {
  const slots = new Set();
  for (const sample of entry.samples) {
    if (sample.reason || sample.setKey !== setKey) continue;
    if (sample.execution.legacySchedule) continue;
    const check = sample.execution.qualityStats?.verification;
    if (check && check.status !== 'passed') continue;
    const ordinal = sample.item.ordinal;
    let iteration = sample.execution.iteration;
    while (slots.has(ordinal + '|' + iteration)) iteration++;
    slots.add(ordinal + '|' + iteration);
  }
  return slots;
}

function choosePrimarySet(entries) {
  const candidates = new Map();
  for (const entry of entries) {
    const bySet = new Map();
    for (const sample of entry.samples) {
      if (sample.reason) continue;
      if (!bySet.has(sample.setKey)) bySet.set(sample.setKey, { iterations: new Set(), eligible: 0 });
      const bucket = bySet.get(sample.setKey);
      bucket.iterations.add(sample.execution.iteration);
      bucket.eligible += 1;
    }
    for (const [setKey, bucket] of bySet) {
      if (!candidates.has(setKey)) candidates.set(setKey, { withTwoIterations: new Set(), present: new Set(), eligible: 0 });
      const candidate = candidates.get(setKey);
      candidate.present.add(entry.id);
      if (bucket.iterations.size >= 2) candidate.withTwoIterations.add(entry.id);
      candidate.eligible += bucket.eligible;
    }
  }
  let best = null;
  for (const [setKey, candidate] of candidates) {
    const score = [candidate.withTwoIterations.size, candidate.present.size, candidate.eligible];
    if (!best || score[0] > best.score[0]
      || (score[0] === best.score[0] && (score[1] > best.score[1]
        || (score[1] === best.score[1] && score[2] > best.score[2])))) {
      best = { setKey, score };
    }
  }
  return best?.setKey ?? null;
}

function coverageTargets(versions, setKey, fallback) {
  const targets = new Map(fallback.map(ordinal => [ordinal, MIN_REPEATS]));
  for (const history of versions.values()) for (const entry of history.values()) {
    const counts = new Map();
    for (const slot of eligibleSlots(entry, setKey)) {
      const ordinal = Number(slot.split('|')[0]);
      counts.set(ordinal, (counts.get(ordinal) ?? 0) + 1);
    }
    for (const [ordinal,n] of counts) targets.set(ordinal, Math.max(targets.get(ordinal) ?? MIN_REPEATS, n));
  }
  return targets;
}

function minimumForEntry(entry, setKey, targets) {
  const have = eligibleSlots(entry, setKey);
  const missing = [];
  let coveredTasks = 0;
  for (const [ordinal, target] of targets) {
    const before = missing.length;
    const count = [...have].filter(slot => slot.startsWith(ordinal + '|')).length;
    for (let iteration = 1; iteration <= target && missing.length - before < target - count; iteration++) {
      if (!have.has(ordinal + '|' + iteration)) missing.push({ ordinal, iteration });
    }
    if (before === missing.length) coveredTasks++;
  }
  return {
    missing,
    missingCount: missing.length,
    coveredTasks,
    coveragePct: targets.size ? Math.round(100 * coveredTasks / targets.size) : 100,
  };
}

const pendingJobStatuses = new Set(['waiting', 'running']);

// Slots that queued or running jobs will fill in one task set, keyed by
// preset and frozen version. Basis plans only count finished jobs, so
// without this a configuration whose fix is already queued looks unfixed
// and invites a duplicate run.
export function pendingCoverage(jobs, groups, groupId, setKey, scope = null) {
  const byPreset = new Map();
  const pendingJobs = partitionArchivedJobs(jobs).visible
    .filter(job => pendingJobStatuses.has(job.status) && job.taskSetSnapshot);
  const collection = groupJobs(pendingJobs, groups).get(groupId);
  if (!collection) return byPreset;
  for (const job of collection.jobs) {
    if (sha256(snapshotKeyOf(job.taskSetSnapshot)) !== setKey) continue;
    const planned = latestExecutions(job.executions ?? []);
    if (!planned.length) continue;
    for (const c of job.configSnapshots ?? []) {
      const preset = c.presetId || c.snapshotId;
      if (scope && comparisonScope(c) !== scope) continue;
      const versionId = snapshotVersionId(c, preset);
      if (!byPreset.has(preset)) byPreset.set(preset, new Map());
      const byVersion = byPreset.get(preset);
      if (!byVersion.has(versionId)) byVersion.set(versionId, { slots: new Set(), jobIds: new Set() });
      const coverage = byVersion.get(versionId);
      for (const e of planned.filter(x => x.configSnapshotId === c.snapshotId)) {
        coverage.slots.add(e.taskOrdinal + '|' + job.id + '|' + e.iteration + '|' + c.snapshotId);
        coverage.jobIds.add(job.id);
      }
    }
  }
  return byPreset;
}

// A null versionId (configuration without measurements yet) merges every
// pending version of the preset: its first run freezes one snapshot, but
// the plan cannot know that snapshot's id in advance.
export function pendingForVersion(coverage, presetId, versionId) {
  const byVersion = coverage.get(presetId);
  if (!byVersion) return { slots: new Set(), jobIds: [] };
  const merged = versionId === null
    ? [...byVersion.values()]
    : (byVersion.has(versionId) ? [byVersion.get(versionId)] : []);
  const slots = new Set();
  const jobIds = new Set();
  for (const cov of merged) {
    for (const s of cov.slots) slots.add(s);
    for (const id of cov.jobIds) jobIds.add(id);
  }
  return { slots, jobIds: [...jobIds] };
}

// Job-local round numbers can overlap. Reserve one gap per queued slot,
// including completed attempts until the active job enters the results.
export function remainingSlots(missing, slots) {
  const counts = new Map();
  for (const slot of slots) {
    const ordinal = Number(slot.split('|')[0]);
    counts.set(ordinal, (counts.get(ordinal) ?? 0) + 1);
  }
  return missing.filter(({ ordinal }) => {
    const count = counts.get(ordinal) ?? 0;
    if (!count) return true;
    counts.set(ordinal, count - 1);
    return false;
  });
}

function pendingFields(entry, coverage) {
  const { slots, jobIds } = pendingForVersion(coverage, entry.presetId, entry.versionId);
  const pendingCount = entry.missing.length - remainingSlots(entry.missing, slots).length;
  return { pendingCount, pendingJobIds: pendingCount ? jobIds : [] };
}

function primarySetInfo(members, sets, setKey, core) {
  const set = sets.get(setKey);
  return {
    equalBudgetsOnly: members.some(job => sha256(snapshotKeyOf(job.taskSetSnapshot)) === setKey && job.executions.some(e => e.legacySchedule)),
    setKey, setId: set?.id ?? null, setName: set?.name ?? null, taskCount: core.size, targets: Object.fromEntries(core),
    coreOrdinals: [...core.keys()].sort((a, b) => a - b),
  };
}

function groupBasisEntries(versions) {
  const representatives = [];
  const newestByPreset = new Map();
  for (const [preset, history] of versions) {
    const entries = [...history.values()].filter(v => v.samples.length);
    if (!entries.length) continue;
    representatives.push(representativeFor(entries, false).selected);
    newestByPreset.set(preset, [...entries].sort((a, b) => b.version - a.version)[0]);
  }
  return { representatives, newestByPreset };
}

function fallbackOrdinalsFor(jobs, primaryKey) {
  return jobs
    .filter(j => sha256(snapshotKeyOf(j.taskSetSnapshot)) === primaryKey)
    .flatMap(j => j.taskSetSnapshot.items.map(i => i.ordinal));
}

export function minimumBasisPlan(jobs, groups, groupId, presetId, setKey = null, scope = null) {
  const visible = partitionArchivedJobs(jobs).visible.filter(job => finished.has(job.status) && job.taskSetSnapshot);
  const allVisible = partitionArchivedJobs(jobs).visible;
  const order = skillVersionOrder(allVisible);
  const presetOrder = presetVersionOrder(allVisible);
  const collection = groupJobs(visible, groups).get(groupId);
  if (!collection) return { primarySet: null, versions: [], newestVersion: null };
  const members = [...collection.jobs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const { versions, sets } = indexJobs(members, order, presetOrder, scope);
  const history = versions.get(presetId);
  const entries = history ? [...history.values()].filter(v => v.samples.length) : [];
  const newest = [...entries].sort((a, b) => b.version - a.version)[0] ?? null;
  if (setKey && !sets.has(setKey)) return { primarySet: null, versions: [], newestVersion: null };
  let primaryKey = setKey ?? (entries.length ? choosePrimarySet(entries) : null);
  let basisEntries = entries;
  if (!primaryKey) {
    // No eligible measurements for this configuration yet (for example a
    // newly added configuration): borrow the group's strongest task set
    // and core tasks so the configuration can earn its basis there.
    basisEntries = groupBasisEntries(versions).representatives;
    primaryKey = choosePrimarySet(basisEntries);
  }
  if (!primaryKey) return { primarySet: null, versions: [], newestVersion: newest?.version ?? null };
  const fallbackOrdinals = fallbackOrdinalsFor(members, primaryKey);
  const core = coverageTargets(versions, primaryKey, fallbackOrdinals);
  const coverage = pendingCoverage(jobs, groups, groupId, primaryKey, scope);
  if (!entries.length) {
    const member = collection.group?.members.find(m => m.id === presetId && m.active !== false);
    if (!member || (scope && history == null && members.some(j => j.configSnapshots.some(c => c.presetId === presetId)))) return { primarySet: null, versions: [], newestVersion: null };
    const base = minimumForEntry({ samples: [] }, primaryKey, core);
    return {
      primarySet: primarySetInfo(members, sets, primaryKey, core),
      newestVersion: 1,
      versions: [{
        versionId: null, version: 1, isNewest: true, isRepresentative: true, unmeasured: true,
        provider: member.provider ?? null, modelId: member.modelId ?? null,
        ...base,
        ...pendingFields({ presetId, versionId: null, missing: base.missing }, coverage),
      }],
    };
  }
  const representative = entries.length ? representativeFor(entries, false).selected : null;
  return {
    primarySet: primarySetInfo(members, sets, primaryKey, core),
    newestVersion: newest?.version ?? null,
    versions: [...entries].sort((a, b) => a.version - b.version).map(entry => {
      const base = minimumForEntry(entry, primaryKey, core);
      return {
        versionId: entry.id,
        version: entry.version,
        provider: entry.provider ?? null, modelId: entry.modelId ?? null,
        revisions: entry.revisions ?? [], packages: entry.packages ?? [], globalInstructions: entry.globalInstructions ?? null,
        isNewest: entry.id === newest?.id,
        isRepresentative: entry.id === representative?.id,
        ...base,
        ...pendingFields({ presetId, versionId: entry.id, missing: base.missing }, coverage),
      };
    }),
  };
}

export function groupMinimumBasisPlan(jobs, groups, groupId, setKey = null, scope = null) {
  const visible = partitionArchivedJobs(jobs).visible.filter(job => finished.has(job.status) && job.taskSetSnapshot);
  const allVisible = partitionArchivedJobs(jobs).visible;
  const order = skillVersionOrder(allVisible);
  const presetOrder = presetVersionOrder(allVisible);
  const collection = groupJobs(visible, groups).get(groupId);
  if (!collection) return { primarySet: null, presets: [] };
  const members = [...collection.jobs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const { versions, sets } = indexJobs(members, order, presetOrder, scope);

  const { representatives, newestByPreset } = groupBasisEntries(versions);
  // A forced setKey (the By task set view) equalizes in that task set
  // instead of the strongest one; core tasks still come from whoever
  // measured there, falling back to the set's full task list.
  const primaryKey = setKey ?? (representatives.length ? choosePrimarySet(representatives) : null);
  if (!primaryKey || !sets.has(primaryKey)) return { primarySet: null, presets: [] };
  const fallbackOrdinals = fallbackOrdinalsFor(members, primaryKey);
  const core = coverageTargets(versions, primaryKey, fallbackOrdinals);
  const coverage = pendingCoverage(jobs, groups, groupId, primaryKey, scope);

  const presets = [...newestByPreset.entries()].map(([preset, newest]) => {
    const base = minimumForEntry(newest, primaryKey, core);
    return {
      presetId: preset,
      presetName: newest.name,
      versionId: newest.id,
      version: newest.version,
      provider: newest.provider ?? null, modelId: newest.modelId ?? null,
      globalInstructions: newest.globalInstructions ?? null,
      isRepresentative: representatives.some(r => r.id === newest.id),
      revisions: newest.revisions ?? [],
      packages: newest.packages ?? [],
      ...base,
      ...pendingFields({ presetId: preset, versionId: newest.id, missing: base.missing }, coverage),
    };
  });
  // Configurations in the group without measurements yet (for example a
  // newly added one) enter with every core slot missing.
  const seen = new Set(presets.map(p => p.presetId));
  for (const member of collection.group?.members ?? []) {
    if (member.active === false || seen.has(member.id)) continue;
    if (scope && members.some(j => j.configSnapshots.some(c => c.presetId === member.id))) continue;
    seen.add(member.id);
    const base = minimumForEntry({ samples: [] }, primaryKey, core);
    presets.push({
      presetId: member.id,
      presetName: member.name,
      versionId: null,
      version: 1,
      provider: member.provider ?? null, modelId: member.modelId ?? null,
      isRepresentative: false,
      unmeasured: true,
      ...base,
      ...pendingFields({ presetId: member.id, versionId: null, missing: base.missing }, coverage),
    });
  }
  presets.sort((a, b) => a.presetName.localeCompare(b.presetName));
  return { primarySet: primarySetInfo(members, sets, primaryKey, core), presets };
}

// Assumed final ranking for a running job: finished representatives of
// the same group and task set (solid rows) plus one provisional entry
// per configuration of the running job (dashed rows), scored with the
// same criteria as the final comparison. A provisional entry whose
// snapshot matches the representative version merges that version's
// finished samples with this run's samples and replaces the solid row;
// a new version runs alongside its preset's representative.
export function projectedComparison(jobs, groups, groupId, jobId) {
  const job = jobs.find(j => j.id === jobId && j.taskSetSnapshot);
  if (!job) return null;
  const setKey = sha256(snapshotKeyOf(job.taskSetSnapshot));
  const visible = partitionArchivedJobs(jobs).visible;
  const order = skillVersionOrder(visible);
  const presetOrder = presetVersionOrder(visible);
  const finishedJobs = visible.filter(j => finished.has(j.status) && j.taskSetSnapshot);
  const collection = groupId && groupJobs(finishedJobs, groups).get(groupId);
  const members = (collection?.jobs ?? [])
    .filter(j => sha256(snapshotKeyOf(j.taskSetSnapshot)) === setKey)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const { versions } = indexJobs(members, order, presetOrder);
  const current = indexJobs([job], order, presetOrder);
  const entries = [];

  for (const [preset, history] of versions) {
    const compatible = [...history.values()].filter(v => v.samples.length && job.configSnapshots.some(
      c => (v.models?.length ? v.models : [{ provider: v.provider, modelId: v.modelId }])
        .some(m => m.provider === c.provider && m.modelId === c.modelId)));
    if (!compatible.length) continue;
    const { selected } = representativeFor(compatible, false);
    if (current.versions.get(preset)?.has(selected.id)) continue;
    entries.push({ ...selected, id: preset, versionId: selected.id });
  }

  for (const [preset, history] of current.versions) {
    for (const version of history.values()) {
      const previous = versions.get(preset)?.get(version.id);
      entries.push({
        ...version, id: 'provisional:' + version.id, versionId: version.id,
        samples: [...version.samples, ...(previous?.samples ?? [])],
        provisional: true, jobId: job.id,
      });
    }
  }
  if (!entries.length) return null;

  // A queued setup cannot take a place or remove the comparisons already
  // supported by measured rows. Re-evaluate membership on every poll.
  const measured = [], pending = [];
  for (const entry of entries) {
    const liveSample = entry.samples.some(s => !s.reason && s.execution.jobId === job.id);
    const eligible = entry.samples.some(s => !s.reason);
    if (eligible && (!entry.provisional || liveSample)) measured.push(entry);
    else pending.push(entry);
  }

  const report = ranking(measured, false, true);
  if (report.comparable) {
    for (const row of report.rows) row.place = 1 + report.rows.findIndex(other => other.score === row.score);
  }
  for (const entry of pending) {
    const [row] = ranking([entry], false).rows;
    report.rows.push({ ...row, pending: true });
  }

  return {
    ...report, groupId, setKey, setName: job.taskSetSnapshot.name, taskCount: job.taskSetSnapshot.items.length,
    job: { id: job.id, status: job.status, succeeded: current.runs[0].successful, planned: job.plannedCount ?? latestExecutions(job.executions).length },
  };
}

// The frozen snapshot behind one preset version, plus the task-set
// snapshot (full item list) of the task set identified by setKey.
export function versionSource(jobs, groups, groupId, presetId, versionId, setKey, scope = null) {
  const visible = partitionArchivedJobs(jobs).visible.filter(job => finished.has(job.status) && job.taskSetSnapshot);
  const collection = groupJobs(visible, groups).get(groupId);
  if (!collection) return null;
  let snapshot = null;
  let taskSetSnapshot = null;
  let taskSetId = null;
  const sorted = [...collection.jobs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  for (const job of sorted) {
    // The task-set snapshot is looked up independently of the version: a
    // version measured only in other task sets still needs the primary
    // set's full snapshot to run its missing tests there.
    if (!taskSetSnapshot && sha256(snapshotKeyOf(job.taskSetSnapshot)) === setKey) {
      taskSetSnapshot = job.taskSetSnapshot;
      taskSetId = job.taskSetSnapshot.taskSetId;
    }
    for (const c of job.configSnapshots) {
      const preset = c.presetId || c.snapshotId;
      if (scope && comparisonScope(c) !== scope) continue;
      if (preset !== presetId) continue;
      if (versionId !== null && snapshotVersionId(c, preset) !== versionId) continue;
      snapshot ??= c;
    }
  }
  // A null versionId marks a configuration without measurements yet: the
  // caller freezes its current setup instead of an existing snapshot.
  if (versionId === null) return taskSetSnapshot ? { snapshot: null, taskSetSnapshot, taskSetId } : null;
  return snapshot && taskSetSnapshot ? { snapshot, taskSetSnapshot, taskSetId } : null;
}
