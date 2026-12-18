import {
  canonicalStringify, exclusionReason, jobComboKey, jobNormalization, latestExecutions, median,
  partitionArchivedJobs, rankComparison, sha256, skillVersionOrder, snapshotKeyOf,
  summarizeExecutions, versionedSkillVersions,
} from './reports.mjs';

const finished = new Set(['completed', 'partly_completed', 'cancelled', 'interrupted']);
const DIFFICULTY_ORDER = ['Easy', 'Medium', 'Hard'];

// Older snapshots omit fields that newer ones always write (absent
// includeContextFiles means false, absent skills means empty). Fill the
// defaults before comparing or hashing manifests, so one frozen setup
// stays one version across snapshot format changes.
// One measured version = one preset setup under one model. Same skill
// content on a different model is a different basis for comparison, so
// provider/model are part of the version key everywhere it is computed.
function snapshotVersionId(c, preset, skills) {
  return sha256(canonicalStringify([preset, c.provider ?? '', c.modelId ?? '', normalizedManifest(c) ?? c.snapshotId, skills]));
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
      const id = snapshotVersionId(c, preset, skills);
      if (!history.has(id)) {
        history.set(id, {
          id, preset, version: history.size + 1, samples: [], skills: versionedSkillVersions(c, order),
          revisions: c.revisions?.map(r => ({ ...r })) ?? (c.packagesResolved ?? []).map(({ source, commit }) => ({ source, commit })),
          packages: (c.packagesResolved ?? []).map(p => ({ source: p.source, slug: p.slug, version: p.version, commit: p.commit })),
          modelId: c.modelId, piVersion: c.piVersion, firstSeen: job.createdAt,
          globalInstructions: c.globalInstructions ?? null,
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

function compareScope(versions, detail, setKey = null, difficulty = null, difficultyOf = null) {
  const representatives = [];
  for (const [preset, history] of versions) {
    const entries = [...history.values()].map(v => ({
      ...v,
      samples: v.samples.filter(s => (!setKey || s.setKey === setKey)
        && (!difficulty || difficultyOf?.(s.item.problemId) === difficulty)),
    })).filter(v => v.samples.length);
    if (!entries.length) continue;
    const { selected, report } = representativeFor(entries, detail);
    // When the newest version is not the representative, carry it along as
    // a sub-row of the same configuration: its own median plus the median
    // difference against the representative on shared (matched) tests.
    // It never enters the ranking itself, so it cannot break the shared
    // basis the other configurations are compared on.
    let newest = null;
    const newestEntry = [...entries].sort((a, b) => b.version - a.version)[0];
    if (detail && newestEntry.id !== selected.id) {
      const pair = matchSamples([selected, newestEntry]);
      const sharedExecutions = pair[0]?.length ?? 0;
      const repMedian = sharedExecutions ? median(pair[0].map(e => e.durationMs)) : null;
      const newMedian = sharedExecutions ? median(pair[1].map(e => e.durationMs)) : null;
      const solo = ranking([newestEntry], detail).rows[0];
      newest = {
        version: newestEntry.version, versionId: newestEntry.id, modelId: newestEntry.modelId ?? null,
        duration: solo.duration, sharedExecutions,
        deltaPct: repMedian && newMedian != null ? Math.round((newMedian / repMedian - 1) * 1000) / 10 : null,
      };
    }
    representatives.push({
      ...selected, id: preset, name: entries.reduce((a, b) => a.lastSeen > b.lastSeen ? a : b).name, versionId: selected.id,
      selection: entries.length === 1 ? 'only' : report.winnerId ? 'best' : report.comparable ? 'tie' : 'coverage',
      versions: detail ? report : undefined,
      newest: newest ?? undefined,
    });
  }
  return ranking(representatives, detail);
}

export function dashboardResults(jobs, groups, key = null, difficultyOf = null) {
  const visible = partitionArchivedJobs(jobs).visible.filter(job => finished.has(job.status) && job.taskSetSnapshot);
  const order = skillVersionOrder(visible);
  const reports = [];
  for (const [id, collection] of groupJobs(visible, groups)) {
    if (key && key !== id) continue;
    const { group, jobs: members } = collection;
    members.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const { versions, sets, runs } = indexJobs(members, order);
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
// Entries carry a recommendation: only the newest version, the version
// currently representing the preset, and versions still close in a
// comparable ranking are worth equalizing. Superseded versions that rank
// last and clearly worse are marked outdated so the UI can skip them.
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

// Minimum comparison basis. Instead of filling every missing slot in
// every task set, pick the one task set where the basis is already
// strongest, take its core tasks (measured with two iterations by at
// least one version), and list only the iteration 1/2 slots each version
// still lacks there. Filling exactly those gives every version shared
// measurements in that set with the fewest possible executions. A
// configuration without measurements yet borrows the group's basis and
// reports every core slot as missing (unmeasured), so it can join here.
function eligibleSlots(entry, setKey) {
  const slots = new Set();
  for (const sample of entry.samples) {
    if (sample.reason || sample.setKey !== setKey) continue;
    slots.add(sample.item.ordinal + '|' + sample.execution.iteration);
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

function coreOrdinals(entries, setKey, fallbackOrdinals) {
  const withTwo = new Set();
  const withAny = new Set();
  for (const entry of entries) {
    const iterationsByTask = new Map();
    for (const sample of entry.samples) {
      if (sample.reason || sample.setKey !== setKey) continue;
      if (!iterationsByTask.has(sample.item.ordinal)) iterationsByTask.set(sample.item.ordinal, new Set());
      iterationsByTask.get(sample.item.ordinal).add(sample.execution.iteration);
    }
    for (const [ordinal, iterations] of iterationsByTask) {
      withAny.add(ordinal);
      if (iterations.size >= 2) withTwo.add(ordinal);
    }
  }
  const core = withTwo.size ? withTwo : withAny;
  return [...(core.size ? core : new Set(fallbackOrdinals))].sort((a, b) => a - b);
}

function minimumForEntry(entry, setKey, core) {
  const have = eligibleSlots(entry, setKey);
  const missing = [];
  let coveredTasks = 0;
  for (const ordinal of core) {
    const hasBoth = have.has(ordinal + '|1') && have.has(ordinal + '|2');
    if (hasBoth) coveredTasks += 1;
    for (const iteration of [1, 2]) {
      if (!have.has(ordinal + '|' + iteration)) missing.push({ ordinal, iteration });
    }
  }
  return {
    missing,
    missingCount: missing.length,
    coveredTasks,
    coveragePct: core.length ? Math.round(100 * coveredTasks / core.length) : 100,
  };
}

const pendingJobStatuses = new Set(['waiting', 'running']);
const pendingExecutionStatuses = new Set(['planned', 'pending', 'running']);

// Slots that queued or running jobs will fill in one task set, keyed by
// preset and frozen version. Basis plans only count finished jobs, so
// without this a configuration whose fix is already queued looks unfixed
// and invites a duplicate run.
export function pendingCoverage(jobs, groups, groupId, setKey) {
  const byPreset = new Map();
  const pendingJobs = partitionArchivedJobs(jobs).visible
    .filter(job => pendingJobStatuses.has(job.status) && job.taskSetSnapshot);
  const collection = groupJobs(pendingJobs, groups).get(groupId);
  if (!collection) return byPreset;
  for (const job of collection.jobs) {
    if (sha256(snapshotKeyOf(job.taskSetSnapshot)) !== setKey) continue;
    const planned = latestExecutions(job.executions ?? []).filter(e => pendingExecutionStatuses.has(e.status));
    if (!planned.length) continue;
    for (const c of job.configSnapshots ?? []) {
      const preset = c.presetId || c.snapshotId;
      const skills = (c.revisions ?? []).filter(r => r.path).map(r => [r.source, r.path, r.commit]);
      const versionId = snapshotVersionId(c, preset, skills);
      if (!byPreset.has(preset)) byPreset.set(preset, new Map());
      const byVersion = byPreset.get(preset);
      if (!byVersion.has(versionId)) byVersion.set(versionId, { slots: new Set(), jobIds: new Set() });
      const coverage = byVersion.get(versionId);
      for (const e of planned.filter(x => x.configSnapshotId === c.snapshotId)) {
        coverage.slots.add(e.taskOrdinal + '|' + e.iteration);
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

function pendingFields(entry, coverage) {
  const { slots, jobIds } = pendingForVersion(coverage, entry.presetId, entry.versionId);
  const pendingCount = entry.missing.filter(m => slots.has(m.ordinal + '|' + m.iteration)).length;
  return { pendingCount, pendingJobIds: pendingCount ? jobIds : [] };
}

function primarySetInfo(members, sets, setKey, core) {
  const set = sets.get(setKey);
  return {
    setKey, setId: set?.id ?? null, setName: set?.name ?? null, taskCount: core.length,
    coreOrdinals: [...core].sort((a, b) => a - b),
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

export function minimumBasisPlan(jobs, groups, groupId, presetId) {
  const visible = partitionArchivedJobs(jobs).visible.filter(job => finished.has(job.status) && job.taskSetSnapshot);
  const order = skillVersionOrder(visible);
  const collection = groupJobs(visible, groups).get(groupId);
  if (!collection) return { primarySet: null, versions: [], newestVersion: null };
  const members = [...collection.jobs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const { versions, sets } = indexJobs(members, order);
  const history = versions.get(presetId);
  const entries = history ? [...history.values()].filter(v => v.samples.length) : [];
  const newest = [...entries].sort((a, b) => b.version - a.version)[0] ?? null;
  let primaryKey = entries.length ? choosePrimarySet(entries) : null;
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
  const core = coreOrdinals(basisEntries, primaryKey, fallbackOrdinals);
  const coverage = pendingCoverage(jobs, groups, groupId, primaryKey);
  if (!entries.length) {
    const member = collection.group?.members.find(m => m.id === presetId && m.active !== false);
    if (!member) return { primarySet: null, versions: [], newestVersion: null };
    const base = minimumForEntry({ samples: [] }, primaryKey, core);
    return {
      primarySet: primarySetInfo(members, sets, primaryKey, core),
      newestVersion: 1,
      versions: [{
        versionId: null, version: 1, isNewest: true, isRepresentative: true, unmeasured: true,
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
        modelId: entry.modelId ?? null,
        isNewest: entry.id === newest?.id,
        isRepresentative: entry.id === representative?.id,
        ...base,
        ...pendingFields({ presetId, versionId: entry.id, missing: base.missing }, coverage),
      };
    }),
  };
}

export function groupMinimumBasisPlan(jobs, groups, groupId) {
  const visible = partitionArchivedJobs(jobs).visible.filter(job => finished.has(job.status) && job.taskSetSnapshot);
  const order = skillVersionOrder(visible);
  const collection = groupJobs(visible, groups).get(groupId);
  if (!collection) return { primarySet: null, presets: [] };
  const members = [...collection.jobs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const { versions, sets } = indexJobs(members, order);

  const { representatives, newestByPreset } = groupBasisEntries(versions);
  const primaryKey = representatives.length ? choosePrimarySet(representatives) : null;
  if (!primaryKey) return { primarySet: null, presets: [] };
  const fallbackOrdinals = fallbackOrdinalsFor(members, primaryKey);
  const core = coreOrdinals(representatives, primaryKey, fallbackOrdinals);
  const coverage = pendingCoverage(jobs, groups, groupId, primaryKey);

  const presets = [...newestByPreset.entries()].map(([preset, newest]) => {
    const base = minimumForEntry(newest, primaryKey, core);
    return {
      presetId: preset,
      presetName: newest.name,
      versionId: newest.id,
      version: newest.version,
      modelId: newest.modelId ?? null,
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
    seen.add(member.id);
    const base = minimumForEntry({ samples: [] }, primaryKey, core);
    presets.push({
      presetId: member.id,
      presetName: member.name,
      versionId: null,
      version: 1,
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
  const job = (jobs ?? []).find(j => j.id === jobId && j.taskSetSnapshot);
  if (!job || !groupId) return null;
  const setKey = sha256(snapshotKeyOf(job.taskSetSnapshot));
  const visible = partitionArchivedJobs(jobs).visible.filter(j => finished.has(j.status) && j.taskSetSnapshot);
  const order = skillVersionOrder(visible);
  const collection = groupJobs(visible, groups).get(groupId);
  const members = collection
    ? [...collection.jobs]
      .filter(j => sha256(snapshotKeyOf(j.taskSetSnapshot)) === setKey)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    : [];
  const { versions } = indexJobs(members, order);

  const solidByPreset = new Map();
  for (const [preset, history] of versions) {
    const entries = [...history.values()]
      .map(v => ({ ...v, samples: v.samples.filter(s => s.setKey === setKey) }))
      .filter(v => v.samples.length);
    if (!entries.length) continue;
    const { selected } = representativeFor(entries, false);
    solidByPreset.set(preset, {
      ...selected, id: preset,
      name: entries.reduce((a, b) => a.lastSeen > b.lastSeen ? a : b).name,
      versionId: selected.id,
    });
  }

  const items = new Map(job.taskSetSnapshot.items.map(i => [i.ordinal, i]));
  const latest = latestExecutions(job.executions ?? []);
  const provisionalByPreset = new Map();
  for (const c of job.configSnapshots ?? []) {
    const preset = c.presetId || c.snapshotId;
    const skills = (c.revisions ?? []).filter(r => r.path).map(r => [r.source, r.path, r.commit]);
    const versionId = snapshotVersionId(c, preset, skills);
    const history = versions.get(preset);
    const existing = history?.get(versionId);
    const environment = sha256(canonicalStringify({
      schema: c.schemaVersion, runner: c.runner, pi: c.piVersion, baseline: c.baseline,
      limits: c.limits, environment: c.environment, network: c.networkPolicy,
    }));
    const runSamples = latest.filter(e => e.configSnapshotId === c.snapshotId).map(e => {
      const item = items.get(e.taskOrdinal);
      const reason = !c.conditionManifest || !item?.sha256 ? 'incomplete' : exclusionReason(e, item);
      return {
        execution: { ...e, jobId: job.id, taskOrdinal: setKey + '/' + e.taskOrdinal },
        setKey, slot: [environment, setKey, e.taskOrdinal, e.iteration].join('/'), reason, item,
      };
    });
    provisionalByPreset.set(preset, {
      id: 'provisional:' + c.snapshotId, preset, name: c.name,
      versionId,
      version: existing?.version ?? (history ? Math.max(0, ...[...history.values()].map(v => v.version)) + 1 : 1),
      revisions: c.revisions?.map(r => ({ ...r })) ?? [],
      packages: (c.packagesResolved ?? []).map(p => ({ source: p.source, slug: p.slug, version: p.version, commit: p.commit })),
      skills: versionedSkillVersions(c, order),
      samples: existing ? [...existing.samples.filter(s => s.setKey === setKey), ...runSamples] : runSamples,
      provisional: true, jobId: job.id,
    });
  }

  const entries = [];
  for (const [preset, solid] of solidByPreset) {
    const prov = provisionalByPreset.get(preset);
    if (prov && prov.versionId === solid.versionId) {
      entries.push(prov);
      provisionalByPreset.delete(preset);
    } else {
      entries.push(solid);
    }
  }
  entries.push(...provisionalByPreset.values());
  if (!entries.length) return null;

  const report = ranking(entries, false);
  const rows = report.rows;
  const hasTokens = rows.every(r => r.usage);
  const comparison = rankComparison(hasTokens ? rows : rows.map(r => ({ ...r, usage: null })));
  const sorted = [...rows].sort((a, b) =>
    (comparison.scores[a.id] ?? Number.POSITIVE_INFINITY) - (comparison.scores[b.id] ?? Number.POSITIVE_INFINITY)
    || (a.duration.median ?? Number.POSITIVE_INFINITY) - (b.duration.median ?? Number.POSITIVE_INFINITY));
  sorted.forEach((row, i) => { row.place = i + 1; row.score = comparison.scores[row.id] ?? null; });

  return {
    groupId, setKey, setName: job.taskSetSnapshot.name, taskCount: job.taskSetSnapshot.items.length,
    rows: sorted, winnerId: null, comparable: false,
    iterations: report.iterations, matched: report.matched,
    job: {
      id: job.id, status: job.status,
      succeeded: latest.filter(e => e.status === 'succeeded').length,
      planned: job.plannedCount ?? latest.length,
    },
  };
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
    // The task-set snapshot is looked up independently of the version: a
    // version measured only in other task sets still needs the primary
    // set's full snapshot to run its missing tests there.
    if (!taskSetSnapshot && sha256(snapshotKeyOf(job.taskSetSnapshot)) === setKey) {
      taskSetSnapshot = job.taskSetSnapshot;
      taskSetId = job.taskSetSnapshot.taskSetId;
    }
    for (const c of job.configSnapshots) {
      const preset = c.presetId || c.snapshotId;
      if (preset !== presetId) continue;
      const skills = (c.revisions ?? []).filter(r => r.path).map(r => [r.source, r.path, r.commit]);
      if (versionId !== null && snapshotVersionId(c, preset, skills) !== versionId) continue;
      snapshot ??= c;
    }
  }
  // A null versionId marks a configuration without measurements yet: the
  // caller freezes its current setup instead of an existing snapshot.
  if (versionId === null) return taskSetSnapshot ? { snapshot: null, taskSetSnapshot, taskSetId } : null;
  return snapshot && taskSetSnapshot ? { snapshot, taskSetSnapshot, taskSetId } : null;
}
