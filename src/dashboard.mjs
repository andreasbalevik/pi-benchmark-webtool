import {
  canonicalStringify, exclusionReason, jobComboKey, jobNormalization, latestExecutions,
  partitionArchivedJobs, rankComparison, sha256, skillVersionOrder, snapshotKeyOf,
  summarizeExecutions, versionedSkillVersions,
} from './reports.mjs';

const finished = new Set(['completed', 'partly_completed', 'cancelled', 'interrupted']);

// Older snapshots omit fields that newer ones always write (absent
// includeContextFiles means false, absent skills means empty). Fill the
// defaults before comparing or hashing manifests, so one frozen setup
// stays one version across snapshot format changes.
function normalizedManifest(snapshot) {
  const raw = snapshot?.conditionManifest;
  if (!raw) return null;
  try {
    const manifest = JSON.parse(raw);
    return canonicalStringify({
      ...manifest,
      includeContextFiles: Boolean(manifest.includeContextFiles),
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

function indexJobs(jobs, order) {
  const versions = new Map();
  const sets = new Map();
  const runs = [];

  for (const job of jobs) {
    const snapshot = job.taskSetSnapshot;
    const setKey = sha256(snapshotKeyOf(snapshot));
    sets.set(setKey, { key: setKey, id: snapshot.taskSetId, name: snapshot.name });
    const items = new Map(snapshot.items.map(i => [i.ordinal, i]));
    const normalized = jobNormalization(job);
    const latest = latestExecutions(job.executions);
    const run = {
      id: job.id, setKey, name: snapshot.name, createdAt: job.createdAt, status: job.status,
      planned: job.plannedCount, successful: latest.filter(e => e.status === 'succeeded').length, versions: [],
    };
    runs.unshift(run);

    for (const c of job.configSnapshots) {
      const preset = c.presetId || c.snapshotId;
      if (!versions.has(preset)) versions.set(preset, new Map());
      const history = versions.get(preset);
      const skills = (c.revisions ?? []).filter(r => r.path).map(r => [r.source, r.path, r.commit]);
      const id = sha256(canonicalStringify([preset, normalizedManifest(c) ?? c.snapshotId, skills]));
      if (!history.has(id)) {
        history.set(id, {
          id, preset, version: history.size + 1, samples: [], skills: versionedSkillVersions(c, order),
          revisions: c.revisions?.map(r => ({ ...r })) ?? (c.packagesResolved ?? []).map(({ source, commit }) => ({ source, commit })),
          packages: (c.packagesResolved ?? []).map(p => ({ source: p.source, slug: p.slug, version: p.version, commit: p.commit })),
          modelId: c.modelId, piVersion: c.piVersion, firstSeen: job.createdAt,
        });
      }
      const version = history.get(id);
      if (c.revisions?.length) version.revisions = c.revisions.map(r => ({ ...r }));
      version.name = c.name;
      version.lastSeen = job.createdAt;
      run.versions.push(id);
      const environment = sha256(canonicalStringify({
        schema: c.schemaVersion, runner: c.runner, pi: c.piVersion, baseline: c.baseline,
        limits: c.limits, environment: c.environment, network: c.networkPolicy,
      }));
      for (const execution of latest.filter(e => e.configSnapshotId === c.snapshotId)) {
        const item = items.get(execution.taskOrdinal);
        const reason = !c.conditionManifest || !item?.sha256 ? 'incomplete'
          : exclusionReason(execution, item) ?? (normalized.applied && !normalized.keptIds.has(execution.id) ? 'normalized' : null);
        const slot = [environment, setKey, execution.taskOrdinal, execution.iteration].join('/');
        version.samples.push({
          execution: { ...execution, jobId: job.id, taskOrdinal: setKey + '/' + execution.taskOrdinal },
          setKey, slot, reason, item,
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

// Compare the same task × iteration, with the same multiplicity. Keep
// co-run observations together before pairing independent reruns by date.
function matchSamples(entries) {
  const matched = entries.map(() => []);
  const slots = entries.map(entry => {
    const map = new Map();
    for (const sample of entry.samples) {
      if (sample.reason) continue;
      if (!map.has(sample.slot)) map.set(sample.slot, []);
      map.get(sample.slot).push(sample.execution);
    }
    return map;
  });

  for (const key of slots[0]?.keys() ?? []) {
    const batches = slots.map(s => s.get(key) ?? []);
    const count = Math.min(...batches.map(batch => batch.length));
    if (!count) continue;
    const jobIds = batches.map(batch => new Set(batch.map(e => e.jobId)));
    const common = new Set([...jobIds[0]].filter(id => jobIds.every(ids => ids.has(id))));
    batches.forEach((batch, i) => {
      batch.sort((a, b) => Number(common.has(b.jobId)) - Number(common.has(a.jobId)));
      matched[i].push(...batch.slice(0, count));
    });
  }
  return matched;
}

function ranking(entries, detail) {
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
      available: samples.filter(s => !s.reason).length, successful: kept.length, excluded: samples.length - kept.length, exclusions,
      usage: summary.usage?.executions === kept.length ? summary.usage : null,
      cost: summary.cost?.executions === kept.length ? summary.cost : null,
      loc: summary.loc?.executions === kept.length ? summary.loc : null,
      process: summary.process?.executions === kept.length ? summary.process : null,
      executionIds: detail ? [...keptIds] : undefined,
    };
  });

  const iterations = rows.length ? Math.min(...rows.map(r => r.duration.distinctIterationCount)) : 0;
  const comparable = !useOwnSamples && iterations >= 2 && rows.length > 1;
  const hasTokens = rows.every(row => row.usage);
  const comparison = rankComparison(hasTokens ? rows : rows.map(r => ({ ...r, usage: null })));
  if (comparable) {
    for (const row of rows) row.score = comparison.scores[row.id];
    rows.sort((a, b) => a.score - b.score || a.duration.median - b.duration.median);
  }

  return {
    rows, iterations, comparable, matched: matched[0]?.length ?? 0,
    winnerId: comparable ? comparison.winnerSnapshotId : null,
  };
}

// One representative version per preset: the best-ranked version when the
// versions are comparable, otherwise the version with at least two
// iterations and the most measurements (chosen by coverage).
function representativeFor(entries, detail) {
  const report = ranking(entries, detail);
  const coverage = v => v.samples.filter(s => !s.reason).length;
  const entryIterations = v => new Set(v.samples.filter(s => !s.reason).map(s => s.execution.iteration)).size;
  // Prefer a version with at least two iterations: a one-iteration
  // version would make the whole scope incomparable downstream.
  const selected = report.comparable ? entries.find(v => v.id === report.rows[0].id)
    : [...entries].sort((a, b) => (entryIterations(b) >= 2) - (entryIterations(a) >= 2)
      || coverage(b) - coverage(a) || b.version - a.version)[0];
  return { selected, report };
}

function compareScope(versions, detail, setKey = null) {
  const representatives = [];
  for (const [preset, history] of versions) {
    const entries = [...history.values()].map(v => ({
      ...v, samples: setKey ? v.samples.filter(s => s.setKey === setKey) : v.samples,
    })).filter(v => v.samples.length);
    if (!entries.length) continue;
    const { selected, report } = representativeFor(entries, detail);
    representatives.push({
      ...selected, id: preset, name: entries.reduce((a, b) => a.lastSeen > b.lastSeen ? a : b).name, versionId: selected.id,
      selection: entries.length === 1 ? 'only' : report.winnerId ? 'best' : report.comparable ? 'tie' : 'coverage',
      versions: detail ? report : undefined,
    });
  }
  return ranking(representatives, detail);
}

export function dashboardResults(jobs, groups, key = null) {
  const visible = partitionArchivedJobs(jobs).visible.filter(job => finished.has(job.status) && job.taskSetSnapshot);
  const order = skillVersionOrder(visible);
  const reports = [];
  for (const [id, collection] of groupJobs(visible, groups)) {
    if (key && key !== id) continue;
    const { group, jobs: members } = collection;
    members.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const { versions, sets, runs } = indexJobs(members, order);
    reports.push({
      id, groupId: group?.id ?? null, name: group?.name ?? runs[0]?.name ?? 'Ungrouped',
      modelId: group?.modelId ?? members.at(-1)?.configSnapshots[0]?.modelId,
      createdAt: runs[0]?.createdAt ?? null, runCount: runs.length, setCount: sets.size,
      memberCount: group?.members.filter(m => m.active !== false).length ?? versions.size,
      overall: compareScope(versions, Boolean(key)),
      runs: key ? runs : undefined,
      taskSets: key ? [...sets.values()].reverse().map(set => ({
        ...set, report: compareScope(versions, true, set.key),
      })) : undefined,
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
  const order = skillVersionOrder(visible);
  const { versions, sets } = indexJobs(visible, order);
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
export function equalizationPlan(jobs, groups, groupId, presetId) {
  const visible = partitionArchivedJobs(jobs).visible.filter(job => finished.has(job.status) && job.taskSetSnapshot);
  const order = skillVersionOrder(visible);
  const collection = groupJobs(visible, groups).get(groupId);
  if (!collection) return { entries: [] };
  const members = [...collection.jobs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const { versions, sets } = indexJobs(members, order);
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

  const entries = [];
  for (const entry of history.values()) {
    for (const [setKey, slots] of universe) {
      const have = present.get(entry.id).get(setKey) ?? new Set();
      const missing = [...slots].filter(slot => !have.has(slot))
        .map(slot => { const [ordinal, iteration] = slot.split('|').map(Number); return { ordinal, iteration }; })
        .sort((a, b) => a.ordinal - b.ordinal || a.iteration - b.iteration);
      if (!missing.length) continue;
      const set = sets.get(setKey);
      entries.push({
        versionId: entry.id, version: entry.version, setKey,
        setId: set?.id ?? null, setName: set?.name ?? null,
        missingCount: missing.length, missing,
      });
    }
  }
  return { entries: entries.sort((a, b) => a.version - b.version || (a.setName ?? '').localeCompare(b.setName ?? '')) };
}

// Group-level equalization basis: per task set, the (task, iteration)
// slots the configurations' representative versions (the versions entering
// the overall comparison) measured successfully. An entry lists, per
// preset, the slots its newest version lacks against that basis, so a new
// version can be brought up to speed and compared with the rest.
export function groupEqualizationPlan(jobs, groups, groupId) {
  const visible = partitionArchivedJobs(jobs).visible.filter(job => finished.has(job.status) && job.taskSetSnapshot);
  const order = skillVersionOrder(visible);
  const collection = groupJobs(visible, groups).get(groupId);
  if (!collection) return { entries: [] };
  const members = [...collection.jobs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const { versions, sets } = indexJobs(members, order);

  const slotsBySet = entry => {
    const bySet = new Map();
    for (const sample of entry.samples) {
      if (sample.reason) continue;
      if (!bySet.has(sample.setKey)) bySet.set(sample.setKey, new Set());
      bySet.get(sample.setKey).add(sample.item.ordinal + '|' + sample.execution.iteration);
    }
    return bySet;
  };

  const basis = new Map();
  const newestByPreset = new Map();
  for (const [preset, history] of versions) {
    const entries = [...history.values()].filter(v => v.samples.length);
    if (!entries.length) continue;
    const { selected } = representativeFor(entries, true);
    for (const [setKey, slots] of slotsBySet(selected)) {
      if (!basis.has(setKey)) basis.set(setKey, new Set());
      for (const slot of slots) basis.get(setKey).add(slot);
    }
    newestByPreset.set(preset, [...entries].sort((a, b) => b.version - a.version)[0]);
  }

  const entries = [];
  for (const [preset, newest] of newestByPreset) {
    const have = slotsBySet(newest);
    for (const [setKey, slots] of basis) {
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

// The frozen snapshot behind one preset version, plus the task-set
// snapshot (full item list) of the task set identified by setKey.
export function versionSource(jobs, groups, groupId, presetId, versionId, setKey) {
  const visible = partitionArchivedJobs(jobs).visible.filter(job => finished.has(job.status) && job.taskSetSnapshot);
  const collection = groupJobs(visible, groups).get(groupId);
  if (!collection) return null;
  let snapshot = null;
  let taskSetSnapshot = null;
  let taskSetId = null;
  const sorted = [...collection.jobs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  for (const job of sorted) {
    for (const c of job.configSnapshots) {
      const preset = c.presetId || c.snapshotId;
      if (preset !== presetId) continue;
      const skills = (c.revisions ?? []).filter(r => r.path).map(r => [r.source, r.path, r.commit]);
      if (sha256(canonicalStringify([preset, normalizedManifest(c) ?? c.snapshotId, skills])) !== versionId) continue;
      snapshot ??= c;
      if (sha256(snapshotKeyOf(job.taskSetSnapshot)) === setKey) {
        taskSetSnapshot = job.taskSetSnapshot;
        taskSetId = job.taskSetSnapshot.taskSetId;
      }
    }
  }
  return snapshot && taskSetSnapshot ? { snapshot, taskSetSnapshot, taskSetId } : null;
}
