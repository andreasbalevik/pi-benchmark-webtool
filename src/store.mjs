import { compactionStats } from './observations.mjs';
import { usageCollector } from './usage.mjs';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';

const EXECUTION_SELECT = `SELECT e.*, u.summary_json AS usage_correction,
  s.slept_at, s.woke_at, c.stats_json AS compaction_json FROM executions e
  LEFT JOIN sleep_exclusions s ON s.execution_id = e.id
  LEFT JOIN execution_compactions c ON c.execution_id = e.id
  LEFT JOIN execution_usage_corrections u ON u.execution_id = e.id`;

export const nowIso = () => new Date().toISOString();
export const newId = () => randomUUID();

// Every explicitly created group starts with this plain-Pi configuration
// as its first member for display and comparison.
export const REFERENCE_PRESET_NAME = 'Plain Pi (reference)';
// Name used before the UI switched to English; existing rows keep it.
const LEGACY_REFERENCE_PRESET_NAME = 'Ren Pi (referanse)';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS task_sets (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS task_set_items (
  task_set_id TEXT NOT NULL REFERENCES task_sets(id) ON DELETE CASCADE,
  problem_id TEXT NOT NULL, position INTEGER NOT NULL,
  PRIMARY KEY (task_set_id, problem_id)
);
CREATE TABLE IF NOT EXISTS presets (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, provider TEXT NOT NULL, model_id TEXT NOT NULL,
  no_extensions INTEGER NOT NULL DEFAULT 0, no_builtin_tools INTEGER NOT NULL DEFAULT 0,
  extension_paths TEXT NOT NULL DEFAULT '[]', packages TEXT NOT NULL DEFAULT '[]', skill_paths TEXT NOT NULL DEFAULT '[]', include_context_files INTEGER NOT NULL DEFAULT 0, global_instructions_url TEXT, group_id TEXT, last_used_digests TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS configuration_groups (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT '', model_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS configuration_library (
  id TEXT PRIMARY KEY, definition TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS configuration_links (
  preset_id TEXT PRIMARY KEY REFERENCES presets(id) ON DELETE CASCADE,
  library_id TEXT NOT NULL REFERENCES configuration_library(id) ON DELETE CASCADE,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, task_set_id TEXT NOT NULL, task_snapshot TEXT NOT NULL,
  config_snapshots TEXT NOT NULL, condition_manifest TEXT NOT NULL, status TEXT NOT NULL,
  iterations INTEGER NOT NULL, planned_count INTEGER NOT NULL, replayed_from TEXT,
  cancel_requested INTEGER NOT NULL DEFAULT 0, needs_reconfirm INTEGER NOT NULL DEFAULT 0,
  finalized INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, started_at TEXT, ended_at TEXT, archived_at TEXT
);
CREATE TABLE IF NOT EXISTS executions (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id),
  batch_id TEXT NOT NULL, task_ordinal INTEGER NOT NULL, problem_id TEXT NOT NULL,
  config_snapshot_id TEXT NOT NULL, iteration INTEGER NOT NULL, status TEXT NOT NULL,
  input_sha256 TEXT NOT NULL, input_proof INTEGER, started_at TEXT, ended_at TEXT,
  duration_ms REAL, stop_reason TEXT, error TEXT, reason TEXT,
  usage_json TEXT, cost_json TEXT, workspace_path TEXT,
  attempt INTEGER NOT NULL DEFAULT 1,
  UNIQUE (job_id, task_ordinal, config_snapshot_id, iteration, attempt)
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
  type TEXT NOT NULL, payload TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY, execution_id TEXT NOT NULL REFERENCES executions(id),
  kind TEXT NOT NULL, name TEXT, sha256 TEXT NOT NULL, size INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS artifact_chunks (
  artifact_id TEXT NOT NULL REFERENCES artifacts(id), chunk_no INTEGER NOT NULL,
  data BLOB NOT NULL, PRIMARY KEY (artifact_id, chunk_no)
);
CREATE INDEX IF NOT EXISTS idx_exec_job ON executions(job_id);
CREATE INDEX IF NOT EXISTS idx_jobs_status_created ON jobs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_events_entity ON events(entity_type, entity_id);
`;

export class Store {
  constructor(dbPath) {
    if (dbPath !== ':memory:') mkdirSync(path.dirname(dbPath), { recursive: true });
    this.jobLogPath = dbPath === ':memory:' ? null : path.join(path.dirname(dbPath), 'job-log.jsonl');
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
    this.db.exec(SCHEMA);
    const presetColumns = this.db.prepare("PRAGMA table_info(presets)").all().map((r) => r.name);
    if (!presetColumns.includes('packages')) {
      this.db.exec("ALTER TABLE presets ADD COLUMN packages TEXT NOT NULL DEFAULT '[]'");
    }
    if (!presetColumns.includes('skill_paths')) {
      this.db.exec("ALTER TABLE presets ADD COLUMN skill_paths TEXT NOT NULL DEFAULT '[]'");
    }
    if (!presetColumns.includes('include_context_files')) {
      this.db.exec("ALTER TABLE presets ADD COLUMN include_context_files INTEGER NOT NULL DEFAULT 0");
    }
    if (!presetColumns.includes('global_instructions_url')) {
      this.db.exec('ALTER TABLE presets ADD COLUMN global_instructions_url TEXT');
    }
    if (!presetColumns.includes('group_id')) {
      this.db.exec('ALTER TABLE presets ADD COLUMN group_id TEXT');
    }
    const groupColumns = this.db.prepare("PRAGMA table_info(configuration_groups)").all().map((r) => r.name);
    if (!groupColumns.includes('provider')) {
      this.db.exec("ALTER TABLE configuration_groups ADD COLUMN provider TEXT NOT NULL DEFAULT ''");
    }
    if (!groupColumns.includes('model_id')) {
      this.db.exec("ALTER TABLE configuration_groups ADD COLUMN model_id TEXT NOT NULL DEFAULT ''");
    }
    this.backfillPresetGroups();
    this.backfillGroupModels();
    this.transaction(() => {
      const existing = this.db.prepare('SELECT * FROM presets WHERE id NOT IN (SELECT preset_id FROM configuration_links)').all();
      for (const row of existing) this.registerPreset(this.presetRow(row));
    });
    const jobColumns = this.db.prepare("PRAGMA table_info(jobs)").all().map((r) => r.name);
    if (!jobColumns.includes('archived_at')) {
      this.db.exec('ALTER TABLE jobs ADD COLUMN archived_at TEXT');
    }
    if (!jobColumns.includes('finalized')) {
      this.db.exec('ALTER TABLE jobs ADD COLUMN finalized INTEGER NOT NULL DEFAULT 0');
    }
    const executionColumns = this.db.prepare("PRAGMA table_info(executions)").all().map((r) => r.name);
    if (!executionColumns.includes('attempt')) this.migrateExecutionsAttempt();
    if (!executionColumns.includes('activity_stats')) {
      this.db.exec('ALTER TABLE executions ADD COLUMN activity_stats TEXT');
    }
    if (!executionColumns.includes('quality_stats')) {
      this.db.exec('ALTER TABLE executions ADD COLUMN quality_stats TEXT');
    }
    this.backfillUsage();
    this.prepareObservations();
  }

  prepareObservations() {
    this.db.exec(`CREATE TABLE IF NOT EXISTS sleep_exclusions (
      execution_id TEXT PRIMARY KEY REFERENCES executions(id) ON DELETE CASCADE,
      slept_at TEXT NOT NULL, woke_at TEXT NOT NULL, recorded_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS execution_compactions (
      execution_id TEXT PRIMARY KEY REFERENCES executions(id) ON DELETE CASCADE,
      transcript_id TEXT NOT NULL, stats_json TEXT NOT NULL
    )`);
    const pending = this.db.prepare(`SELECT e.id, a.id AS transcript_id FROM executions e
      JOIN artifacts a ON a.execution_id=e.id AND a.kind='transcript'
      WHERE e.ended_at IS NOT NULL AND json_type(e.activity_stats,'$.compaction') IS NULL
      AND NOT EXISTS (SELECT 1 FROM execution_compactions c WHERE c.execution_id=e.id)`).all();
    const insert = this.db.prepare('INSERT OR IGNORE INTO execution_compactions VALUES (?, ?, ?)');
    for (const row of pending) {
      const log = this.getArtifact(row.transcript_id);
      if (!log || createHash('sha256').update(log.content).digest('hex') !== log.meta.sha256) continue;
      const stats = compactionStats(log.content.toString('utf8').split('\n'));
      insert.run(row.id, row.transcript_id, JSON.stringify(stats));
    }
  }

  recordSleep(intervals) {
    if (!intervals.length) return 0;
    const insert = this.db.prepare('INSERT OR IGNORE INTO sleep_exclusions VALUES (?, ?, ?, ?)');
    let count = 0;
    const rows = this.db.prepare(`SELECT id,started_at,ended_at FROM executions
      WHERE started_at IS NOT NULL AND ended_at IS NOT NULL`).all();
    for (const row of rows) {
      const start = Date.parse(row.started_at), end = Date.parse(row.ended_at);
      // pmset truncates timestamps to seconds. Require definite overlap.
      const hit = intervals.find(i => start < i.end && end > i.start + 1000);
      if (hit) count += insert.run(row.id, new Date(hit.start).toISOString(),
        new Date(hit.end).toISOString(), nowIso()).changes;
    }
    return count;
  }

  // Pre-rotation runners stored only the last assistant message. Preserve
  // that evidence, even when the transcript cannot supply a complete total.
  backfillUsage() {
    this.db.exec(`CREATE TABLE IF NOT EXISTS execution_usage_corrections (
      execution_id TEXT PRIMARY KEY REFERENCES executions(id) ON DELETE CASCADE,
      transcript_id TEXT, summary_json TEXT NOT NULL, created_at TEXT NOT NULL
    )`);
    const pending = this.db.prepare(`SELECT e.id, e.activity_stats, a.id AS transcript_id
      FROM executions e LEFT JOIN artifacts a ON a.execution_id = e.id AND a.kind = 'transcript'
      WHERE e.status NOT IN ('planned', 'running') AND (a.id IS NOT NULL OR e.usage_json IS NOT NULL)
        AND json_extract(e.activity_stats, '$.usageMessages') IS NULL
        AND NOT EXISTS (SELECT 1 FROM execution_usage_corrections u WHERE u.execution_id = e.id)`).all();
    if (!pending.length) return;
    const insert = this.db.prepare(`INSERT OR IGNORE INTO execution_usage_corrections
      (execution_id, transcript_id, summary_json, created_at) VALUES (?, ?, ?, ?)`);
    this.transaction(() => {
      for (const row of pending) {
        const log = row.transcript_id && this.getArtifact(row.transcript_id);
        const collector = usageCollector();
        let error = null;
        if (!log) error = 'missing transcript';
        else if (createHash('sha256').update(log.content).digest('hex') !== log.meta.sha256) error = 'transcript checksum mismatch';
        else {
          try {
            for (const line of log.content.toString('utf8').split('\n')) {
              if (line.trim()) collector.observe(JSON.parse(line));
            }
          } catch (err) {
            if (!(err instanceof SyntaxError)) throw err;
            error = 'invalid transcript';
          }
        }
        const summary = error ? { usage: null, cost: null, stats: { usageComplete: false, error } }
          : collector.summary(JSON.parse(row.activity_stats)?.turns);
        insert.run(row.id, row.transcript_id, JSON.stringify(summary), nowIso());
      }
    });
  }

  close() { this.db.close(); }

  // Rebuild executions with a per-slot attempt column (unique per attempt).
  migrateExecutionsAttempt() {
    this.db.exec('PRAGMA foreign_keys=OFF; PRAGMA legacy_alter_table=ON;');
    try {
      this.db.exec('BEGIN');
      this.db.exec('ALTER TABLE executions RENAME TO executions_old');
      this.db.exec(`CREATE TABLE executions (
        id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id),
        batch_id TEXT NOT NULL, task_ordinal INTEGER NOT NULL, problem_id TEXT NOT NULL,
        config_snapshot_id TEXT NOT NULL, iteration INTEGER NOT NULL, status TEXT NOT NULL,
        input_sha256 TEXT NOT NULL, input_proof INTEGER, started_at TEXT, ended_at TEXT,
        duration_ms REAL, stop_reason TEXT, error TEXT, reason TEXT,
        usage_json TEXT, cost_json TEXT, workspace_path TEXT,
        attempt INTEGER NOT NULL DEFAULT 1,
        UNIQUE (job_id, task_ordinal, config_snapshot_id, iteration, attempt)
      )`);
      this.db.exec(`INSERT INTO executions (id, job_id, batch_id, task_ordinal, problem_id,
          config_snapshot_id, iteration, status, input_sha256, input_proof, started_at, ended_at,
          duration_ms, stop_reason, error, reason, usage_json, cost_json, workspace_path, attempt)
        SELECT id, job_id, batch_id, task_ordinal, problem_id, config_snapshot_id, iteration, status,
          input_sha256, input_proof, started_at, ended_at, duration_ms, stop_reason, error, reason,
          usage_json, cost_json, workspace_path, 1 FROM executions_old`);
      this.db.exec('DROP TABLE executions_old');
      this.db.exec('COMMIT');
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* no transaction */ }
      throw err;
    } finally {
      this.db.exec('PRAGMA legacy_alter_table=OFF; PRAGMA foreign_keys=ON;');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_exec_job ON executions(job_id)');
    }
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  // One JSON line per job/execution lifecycle event in job-log.jsonl
  // next to the database, so job state survives restarts in a file a
  // human (or another agent) can read without opening SQLite. Best
  // effort: a log failure must never fail a job. Rotates once at 5 MB.
  appendJobLog(entry) {
    if (!this.jobLogPath) return;
    try {
      try {
        if (statSync(this.jobLogPath).size > 5 * 1024 * 1024) renameSync(this.jobLogPath, this.jobLogPath + '.1');
      } catch { /* first write or rotation race */ }
      appendFileSync(this.jobLogPath, JSON.stringify({ ts: nowIso(), ...entry }) + '\n', 'utf8');
    } catch { /* log unavailable: jobs continue without it */ }
  }

  addEvent(entityType, entityId, type, payload = {}) {
    this.db.prepare('INSERT INTO events (entity_type, entity_id, type, payload, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(entityType, entityId, type, JSON.stringify(payload), nowIso());
    if (entityType === 'job' || entityType === 'execution') {
      this.appendJobLog({ event: type, entityType, entityId, ...payload });
    }
  }

  // ---- task sets ----
  listTaskSets() {
    const sets = this.db.prepare('SELECT * FROM task_sets ORDER BY name').all();
    return sets.map((s) => ({ ...this.taskSetRow(s), problemIds: this.taskSetItems(s.id) }));
  }

  taskSetRow(row) {
    return { id: row.id, name: row.name, description: row.description, createdAt: row.created_at, updatedAt: row.updated_at };
  }

  taskSetItems(taskSetId) {
    return this.db.prepare('SELECT problem_id FROM task_set_items WHERE task_set_id = ? ORDER BY position')
      .all(taskSetId).map((r) => r.problem_id);
  }

  getTaskSet(id) {
    const row = this.db.prepare('SELECT * FROM task_sets WHERE id = ?').get(id);
    return row ? { ...this.taskSetRow(row), problemIds: this.taskSetItems(id) } : null;
  }

  createTaskSet({ name, description = '', problemIds = [] }) {
    const id = newId();
    const ts = nowIso();
    this.transaction(() => {
      this.db.prepare('INSERT INTO task_sets (id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, name, description, ts, ts);
      this.replaceTaskSetItems(id, problemIds);
    });
    return this.getTaskSet(id);
  }

  replaceTaskSetItems(taskSetId, problemIds) {
    this.db.prepare('DELETE FROM task_set_items WHERE task_set_id = ?').run(taskSetId);
    const stmt = this.db.prepare('INSERT INTO task_set_items (task_set_id, problem_id, position) VALUES (?, ?, ?)');
    problemIds.forEach((problemId, i) => stmt.run(taskSetId, problemId, i));
  }

  updateTaskSet(id, { name, description, problemIds }) {
    const current = this.getTaskSet(id);
    if (!current) return null;
    this.transaction(() => {
      this.db.prepare('UPDATE task_sets SET name = ?, description = ?, updated_at = ? WHERE id = ?')
        .run(name ?? current.name, description ?? current.description, nowIso(), id);
      if (problemIds) this.replaceTaskSetItems(id, problemIds);
    });
    return this.getTaskSet(id);
  }

  deleteTaskSet(id) {
    this.db.prepare('DELETE FROM task_sets WHERE id = ?').run(id);
  }

  duplicateTaskSet(id) {
    const src = this.getTaskSet(id);
    if (!src) return null;
    return this.createTaskSet({ name: `${src.name} (kopi)`, description: src.description, problemIds: src.problemIds });
  }

  // A group-specific preset ID keeps run history and model selection stable.
  // Library edits update only the inputs for future jobs.
  registerPreset(preset) {
    if ([REFERENCE_PRESET_NAME, LEGACY_REFERENCE_PRESET_NAME].includes(preset.name)
      && preset.noExtensions && !preset.noBuiltinTools && !preset.includeContextFiles && !preset.globalInstructionsUrl
      && !preset.packages.length && !preset.extensionPaths.length && !preset.skillPaths.length) return;
    this.saveDefinition(preset.id, preset);
    this.db.prepare('INSERT INTO configuration_links (preset_id, library_id) VALUES (?, ?)').run(preset.id, preset.id);
  }

  listDefinitions() {
    return this.db.prepare("SELECT * FROM configuration_library ORDER BY json_extract(definition, '$.name') COLLATE NOCASE")
      .all().map(r => ({ id: r.id, ...JSON.parse(r.definition) }));
  }

  saveDefinition(id, { name, skillPaths, packages, extensionPaths, noExtensions, noBuiltinTools, includeContextFiles, globalInstructionsUrl }) {
    const data = { name, skillPaths, packages, extensionPaths, noExtensions, noBuiltinTools, includeContextFiles, globalInstructionsUrl: globalInstructionsUrl || '' };
    this.db.prepare(`INSERT INTO configuration_library VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET definition = excluded.definition`)
      .run(id, JSON.stringify(data));
    for (const row of this.db.prepare('SELECT preset_id FROM configuration_links WHERE library_id = ?').all(id)) {
      this.updatePreset(row.preset_id, data);
    }
  }

  setLinks(groupId, ids) {
    const definitions = new Map(this.listDefinitions().map(d => [d.id, d]));
    const existing = this.db.prepare(`SELECT l.* FROM configuration_links l JOIN presets p ON p.id = l.preset_id
      WHERE p.group_id = ?`).all(groupId);
    for (const row of existing) {
      this.db.prepare('UPDATE configuration_links SET active = ? WHERE preset_id = ?')
        .run(Number(ids.includes(row.library_id)), row.preset_id);
    }
    for (const id of ids) {
      if (existing.some(row => row.library_id === id)) continue;
      const preset = this.createPreset({ ...definitions.get(id), groupId }, false);
      this.db.prepare('INSERT INTO configuration_links (preset_id, library_id) VALUES (?, ?)').run(preset.id, id);
    }
  }

  // ---- presets ----
  presetRow(row) {
    return {
      id: row.id, name: row.name, provider: row.provider, modelId: row.model_id,
      noExtensions: Boolean(row.no_extensions), noBuiltinTools: Boolean(row.no_builtin_tools),
      extensionPaths: JSON.parse(row.extension_paths), packages: JSON.parse(row.packages ?? '[]'),
      skillPaths: JSON.parse(row.skill_paths ?? '[]'),
      includeContextFiles: Boolean(row.include_context_files),
      globalInstructionsUrl: row.global_instructions_url ?? '',
      groupId: row.group_id ?? null,
      lastUsedDigests: JSON.parse(row.last_used_digests),
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }

  listPresets() {
    return this.db.prepare('SELECT * FROM presets WHERE id NOT IN (SELECT preset_id FROM configuration_links WHERE active = 0) ORDER BY name').all().map((r) => this.presetRow(r));
  }

  getPreset(id) {
    const row = this.db.prepare('SELECT * FROM presets WHERE id = ?').get(id);
    return row ? this.presetRow(row) : null;
  }

  // Provider/model live on the group; presets inherit them. The preset row
  // keeps a denormalized copy so snapshots and old clients keep working.
  // Legacy groups without values take them from the first preset created in
  // them, and group updates cascade to all members.
  groupModelRow(groupId) {
    if (!groupId) return null;
    return this.db.prepare('SELECT provider, model_id FROM configuration_groups WHERE id = ?').get(groupId) ?? null;
  }

  resolveGroupModel(groupId, fallbackProvider, fallbackModelId) {
    const grow = this.groupModelRow(groupId);
    if (!grow) return { provider: fallbackProvider ?? '', modelId: fallbackModelId ?? '' };
    const provider = grow.provider || fallbackProvider || '';
    const modelId = grow.model_id || fallbackModelId || '';
    if ((grow.provider !== provider || grow.model_id !== modelId) && (provider || modelId)) {
      this.db.prepare('UPDATE configuration_groups SET provider = ?, model_id = ?, updated_at = ? WHERE id = ?')
        .run(provider, modelId, nowIso(), groupId);
    }
    return { provider, modelId };
  }

  createPreset(data, register = true) {
    const id = newId();
    const ts = nowIso();
    let groupId = data.groupId ?? null;
    let { provider, modelId } = { provider: data.provider ?? '', modelId: data.modelId ?? '' };
    if (!groupId) {
      groupId = this.createGroupRow(data.name, '', provider, modelId);
      this.insertReferencePreset(groupId, provider, modelId);
    } else {
      ({ provider, modelId } = this.resolveGroupModel(groupId, provider, modelId));
    }
    this.db.prepare(`INSERT INTO presets (id, name, provider, model_id, no_extensions, no_builtin_tools, extension_paths, packages, skill_paths, include_context_files, global_instructions_url, group_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, data.name, provider, modelId, data.noExtensions ? 1 : 0, data.noBuiltinTools ? 1 : 0,
        JSON.stringify(data.extensionPaths ?? []), JSON.stringify(data.packages ?? []), JSON.stringify(data.skillPaths ?? []),
        data.includeContextFiles ? 1 : 0, data.globalInstructionsUrl || null, groupId, ts, ts);
    const created = this.getPreset(id);
    if (register) this.registerPreset(created);
    return created;
  }

  // Legacy clients edit one group member. Fork a shared definition on
  // change so editing one preset cannot silently change other groups.
  editScopedPreset(id, data) {
    return this.transaction(() => {
      const before = this.getPreset(id);
      const updated = this.updatePreset(id, data);
      const link = this.db.prepare('SELECT library_id FROM configuration_links WHERE preset_id = ?').get(id);
      const fields = ['name', 'skillPaths', 'packages', 'extensionPaths', 'noExtensions', 'noBuiltinTools', 'includeContextFiles', 'globalInstructionsUrl'];
      if (!link || !fields.some(key => JSON.stringify(before[key]) !== JSON.stringify(updated[key]))) return updated;
      const shared = this.db.prepare('SELECT 1 FROM configuration_links WHERE library_id = ? AND preset_id != ?').get(link.library_id, id);
      const libraryId = shared ? newId() : link.library_id;
      this.saveDefinition(libraryId, updated);
      if (shared) this.db.prepare('UPDATE configuration_links SET library_id = ? WHERE preset_id = ?').run(libraryId, id);
      return updated;
    });
  }

  updatePreset(id, data) {
    const current = this.getPreset(id);
    if (!current) return null;
    const targetGroupId = data.groupId !== undefined ? data.groupId : current.groupId;
    const { provider, modelId } = this.resolveGroupModel(
      targetGroupId,
      data.provider ?? current.provider,
      data.modelId ?? current.modelId,
    );
    this.db.prepare(`UPDATE presets SET name = ?, provider = ?, model_id = ?, no_extensions = ?,
      no_builtin_tools = ?, extension_paths = ?, packages = ?, skill_paths = ?, include_context_files = ?, global_instructions_url = ?, updated_at = ? WHERE id = ?`)
      .run(data.name ?? current.name, provider, modelId,
        (data.noExtensions ?? current.noExtensions) ? 1 : 0, (data.noBuiltinTools ?? current.noBuiltinTools) ? 1 : 0,
        JSON.stringify(data.extensionPaths ?? current.extensionPaths),
        JSON.stringify(data.packages ?? current.packages),
        JSON.stringify(data.skillPaths ?? current.skillPaths),
        (data.includeContextFiles ?? current.includeContextFiles) ? 1 : 0,
        data.globalInstructionsUrl !== undefined ? (data.globalInstructionsUrl || null) : (current.globalInstructionsUrl || null),
        nowIso(), id);
    if (data.groupId !== undefined && data.groupId !== current.groupId) {
      this.db.prepare('UPDATE presets SET group_id = ? WHERE id = ?').run(data.groupId, id);
    }
    return this.getPreset(id);
  }

  deletePreset(id) {
    this.db.prepare('DELETE FROM presets WHERE id = ?').run(id);
  }

  // ---- configuration groups ----
  // A group is an ordered set of presets presented and run as one unit.
  // Every preset belongs to exactly one group; presets created without one
  // get a singleton group named after the preset, so existing data and
  // clients keep working unchanged. New groups — explicit or singleton —
  // start with the plain-Pi reference preset (see insertReferencePreset).
  createGroupRow(name, description, provider = '', modelId = '') {
    const id = newId();
    const ts = nowIso();
    this.db.prepare('INSERT INTO configuration_groups (id, name, description, provider, model_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, name, description ?? '', provider ?? '', modelId ?? '', ts, ts);
    return id;
  }

  backfillPresetGroups() {
    const orphans = this.db.prepare('SELECT id, name, provider, model_id FROM presets WHERE group_id IS NULL').all();
    for (const preset of orphans) {
      const groupId = this.createGroupRow(preset.name, '', preset.provider, preset.model_id);
      this.db.prepare('UPDATE presets SET group_id = ? WHERE id = ?').run(groupId, preset.id);
    }
  }

  // Groups created before provider/model lived on the group take them from
  // their first member; members of such a group already agree in practice.
  backfillGroupModels() {
    const groups = this.db.prepare("SELECT id FROM configuration_groups WHERE provider = '' OR model_id = ''").all();
    for (const group of groups) {
      const first = this.db.prepare('SELECT provider, model_id FROM presets WHERE group_id = ? ORDER BY rowid LIMIT 1').get(group.id);
      if (first) {
        this.db.prepare('UPDATE configuration_groups SET provider = ?, model_id = ? WHERE id = ?')
          .run(first.provider ?? '', first.model_id ?? '', group.id);
      }
    }
  }

  groupRow(row) {
    return {
      id: row.id, name: row.name, description: row.description,
      provider: row.provider ?? '', modelId: row.model_id ?? '',
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }

  groupMembers(groupId, history = false) {
    // The plain-Pi reference always sorts first, even in a group whose
    // other members were created before it.
    return this.db.prepare(`SELECT p.*, l.library_id, l.active FROM presets p LEFT JOIN configuration_links l ON l.preset_id = p.id
      WHERE p.group_id = ? AND (? OR coalesce(l.active, 1))
      ORDER BY CASE WHEN name IN (?, ?) THEN 0 ELSE 1 END, p.rowid`).all(groupId, Number(history), REFERENCE_PRESET_NAME, LEGACY_REFERENCE_PRESET_NAME)
      .map(r => ({ ...this.presetRow(r), libraryId: r.library_id, active: r.active !== 0 }));
  }

  getGroup(id) {
    const row = this.db.prepare('SELECT * FROM configuration_groups WHERE id = ?').get(id);
    return row ? { ...this.groupRow(row), members: this.groupMembers(id) } : null;
  }

  listGroups(history = false) {
    return this.db.prepare('SELECT * FROM configuration_groups ORDER BY name').all()
      .map((r) => ({ ...this.groupRow(r), members: this.groupMembers(r.id, history) }));
  }

  // Plain Pi without extensions: the baseline every configuration in a
  // new group is measured against. Inserted first; never added to groups
  // that already exist.
  insertReferencePreset(groupId, provider, modelId) {
    const ts = nowIso();
    this.db.prepare(`INSERT INTO presets (id, name, provider, model_id, no_extensions, no_builtin_tools, extension_paths, packages, skill_paths, include_context_files, group_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, 1, 0, '[]', '[]', '[]', 0, ?, ?, ?)`)
      .run(newId(), REFERENCE_PRESET_NAME, provider ?? '', modelId ?? '', groupId, ts, ts);
  }

  createGroup({ name, description = '', provider = '', modelId = '', libraryIds }) {
    const groupId = this.createGroupRow(name, description, provider, modelId);
    this.insertReferencePreset(groupId, provider, modelId);
    if (libraryIds) this.setLinks(groupId, libraryIds);
    return this.getGroup(groupId);
  }

  updateGroup(id, { name, description, provider, modelId, libraryIds }) {
    const current = this.getGroup(id);
    if (!current) return null;
    const nextProvider = provider ? String(provider) : current.provider;
    const nextModelId = modelId ? String(modelId) : current.modelId;
    this.transaction(() => {
      this.db.prepare('UPDATE configuration_groups SET name = ?, description = ?, provider = ?, model_id = ?, updated_at = ? WHERE id = ?')
        .run(name ?? current.name, description ?? current.description, nextProvider, nextModelId, nowIso(), id);
      if (libraryIds) this.setLinks(id, libraryIds);
      if (nextProvider !== current.provider || nextModelId !== current.modelId) {
        this.db.prepare('UPDATE presets SET provider = ?, model_id = ?, updated_at = ? WHERE group_id = ?')
          .run(nextProvider, nextModelId, nowIso(), id);
      }
    });
    return this.getGroup(id);
  }

  // Mark jobs that ran only with the given presets as archived: they leave
  // the active result views but stay retrievable (see partitionArchivedJobs).
  archiveJobsForPresetIds(presetIds) {
    const wanted = new Set(presetIds ?? []);
    if (wanted.size === 0) return 0;
    let count = 0;
    const rows = this.db.prepare('SELECT id, config_snapshots FROM jobs WHERE archived_at IS NULL').all();
    for (const row of rows) {
      const ids = (JSON.parse(row.config_snapshots) ?? []).map((c) => c.presetId).filter(Boolean);
      if (ids.length > 0 && ids.every((presetId) => wanted.has(presetId))) {
        this.db.prepare('UPDATE jobs SET archived_at = ? WHERE id = ?').run(nowIso(), row.id);
        count += 1;
      }
    }
    return count;
  }

  // Deleting a group deletes its configurations too. Jobs that ran with
  // only those configurations are archived, never deleted, so their
  // results come back when the same setup is run again.
  deleteGroup(id) {
    const group = this.getGroup(id);
    if (!group) return false;
    const members = this.groupMembers(id, true);
    this.transaction(() => {
      this.archiveJobsForPresetIds(members.map((m) => m.id));
      for (const member of members) {
        this.db.prepare('DELETE FROM presets WHERE id = ?').run(member.id);
      }
      this.db.prepare('DELETE FROM configuration_groups WHERE id = ?').run(id);
    });
    return true;
  }

  recordPresetUsed(presetId, digests) {
    this.db.prepare('UPDATE presets SET last_used_digests = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(digests), nowIso(), presetId);
  }

  // ---- jobs and executions ----
  jobRow(row) {
    return {
      id: row.id, taskSetId: row.task_set_id,
      taskSetSnapshot: JSON.parse(row.task_snapshot),
      configSnapshots: JSON.parse(row.config_snapshots),
      conditionManifest: row.condition_manifest, status: row.status,
      iterations: row.iterations, plannedCount: row.planned_count,
      replayedFromJobId: row.replayed_from ?? null,
      cancelRequested: Boolean(row.cancel_requested),
      needsReconfirm: Boolean(row.needs_reconfirm),
      finalized: Boolean(row.finalized),
      archivedAt: row.archived_at ?? null,
      createdAt: row.created_at, startedAt: row.started_at, endedAt: row.ended_at,
    };
  }

  executionRow(row) {
    if (!row) return null;
    const correction = row.usage_correction && JSON.parse(row.usage_correction);
    const original = row.usage_json ? JSON.parse(row.usage_json) : null;
    return {
      id: row.id, jobId: row.job_id, batchId: row.batch_id, taskOrdinal: row.task_ordinal,
      problemId: row.problem_id, configSnapshotId: row.config_snapshot_id, iteration: row.iteration,
      status: row.status, inputSha256: row.input_sha256,
      inputProof: row.input_proof === null ? null : Boolean(row.input_proof),
      startedAt: row.started_at, endedAt: row.ended_at, durationMs: row.duration_ms,
      stopReason: row.stop_reason, error: row.error, reason: row.reason,
      usage: correction ? correction.usage : original,
      cost: correction ? correction.cost : row.cost_json ? JSON.parse(row.cost_json) : null,
      usageCorrection: correction ? { ...correction.stats, originalTotalTokens: original?.totalTokens ?? null } : null,
      environmentExclusion: row.slept_at ? { reason: 'system_sleep', sleptAt: row.slept_at, wokeAt: row.woke_at } : null,
      compaction: row.compaction_json ? JSON.parse(row.compaction_json) : JSON.parse(row.activity_stats ?? 'null')?.compaction ?? null,
      activityStats: row.activity_stats ? JSON.parse(row.activity_stats) : null,
      qualityStats: row.quality_stats ? JSON.parse(row.quality_stats) : null,
      workspacePath: row.workspace_path, attempt: row.attempt ?? 1,
    };
  }

  createJob(job, executions) {
    this.transaction(() => {
      this.db.prepare(`INSERT INTO jobs (id, task_set_id, task_snapshot, config_snapshots, condition_manifest,
        status, iterations, planned_count, replayed_from, created_at)
        VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?)`)
        .run(job.id, job.taskSetId, JSON.stringify(job.taskSetSnapshot), JSON.stringify(job.configSnapshots),
          job.conditionManifest, job.iterations, job.plannedCount, job.replayedFromJobId ?? null, job.createdAt);
      const stmt = this.db.prepare(`INSERT INTO executions (id, job_id, batch_id, task_ordinal, problem_id,
        config_snapshot_id, iteration, status, input_sha256, attempt) VALUES (?, ?, ?, ?, ?, ?, ?, 'planned', ?, ?)`);
      for (const e of executions) {
        stmt.run(e.id, job.id, e.batchId, e.taskOrdinal, e.problemId, e.configSnapshotId, e.iteration, e.inputSha256, e.attempt ?? 1);
      }
      this.addEvent('job', job.id, 'job_created', { plannedCount: job.plannedCount });
    });
  }

  getJob(id) {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
    return row ? this.jobRow(row) : null;
  }

  updateJobStatus(id, status, extra = {}) {
    const sets = ['status = ?'];
    const params = [status];
    if (extra.startedAt !== undefined) { sets.push('started_at = ?'); params.push(extra.startedAt); }
    if (extra.endedAt !== undefined) { sets.push('ended_at = ?'); params.push(extra.endedAt); }
    if (extra.cancelRequested !== undefined) { sets.push('cancel_requested = ?'); params.push(extra.cancelRequested ? 1 : 0); }
    if (extra.needsReconfirm !== undefined) { sets.push('needs_reconfirm = ?'); params.push(extra.needsReconfirm ? 1 : 0); }
    if (extra.finalized !== undefined) { sets.push('finalized = ?'); params.push(extra.finalized ? 1 : 0); }
    params.push(id);
    this.db.prepare(`UPDATE jobs SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    this.appendJobLog({ event: 'job_status', jobId: id, status, ...extra });
  }

  statusCounts(jobId) {
    const counts = {};
    for (const row of this.db.prepare('SELECT status, COUNT(*) AS n FROM executions WHERE job_id = ? GROUP BY status').all(jobId)) {
      counts[row.status] = Number(row.n);
    }
    return counts;
  }

  listJobs({ state = null, status = null, taskSetId = null, configurationId = null, limit = 50, cursor = null } = {}) {
    const where = [];
    const params = [];
    if (state === 'active') where.push("status IN ('waiting', 'running', 'cancelling')");
    if (state === 'finished') where.push("status IN ('completed', 'partly_completed', 'cancelled', 'interrupted')");
    if (status) { where.push('status = ?'); params.push(status); }
    if (taskSetId) { where.push('task_set_id = ?'); params.push(taskSetId); }
    if (configurationId) {
      where.push("EXISTS (SELECT 1 FROM json_each(jobs.config_snapshots) WHERE json_extract(value, '$.snapshotId') = ?)");
      params.push(configurationId);
    }
    if (cursor) {
      where.push('(created_at < ? OR (created_at = ? AND id < ?))');
      params.push(cursor.createdAt, cursor.createdAt, cursor.id);
    }
    const sql = `SELECT * FROM jobs ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY created_at DESC, id DESC LIMIT ?`;
    const rows = this.db.prepare(sql).all(...params, limit + 1);
    const page = rows.slice(0, limit).map((r) => this.jobRow(r));
    const last = page[page.length - 1];
    const nextCursor = rows.length > limit && last
      ? Buffer.from(JSON.stringify({ createdAt: last.createdAt, id: last.id })).toString('base64url') : null;
    return { items: page, nextCursor };
  }

  getExecution(id) {
    return this.executionRow(this.db.prepare(EXECUTION_SELECT + ' WHERE e.id = ?').get(id));
  }

  listExecutions(jobId, { limit = 200, cursor = null } = {}) {
    let sql = EXECUTION_SELECT + ' WHERE e.job_id = ?';
    const params = [jobId];
    if (cursor) {
      sql += ' AND (task_ordinal > ? OR (task_ordinal = ? AND config_snapshot_id > ?) OR (task_ordinal = ? AND config_snapshot_id = ? AND iteration > ?))';
      params.push(cursor.ordinal, cursor.ordinal, cursor.configSnapshotId, cursor.ordinal, cursor.configSnapshotId, cursor.iteration);
    }
    sql += ' ORDER BY task_ordinal, config_snapshot_id, iteration LIMIT ?';
    const rows = this.db.prepare(sql).all(...params, limit + 1).map((r) => this.executionRow(r));
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor = rows.length > limit && last
      ? Buffer.from(JSON.stringify({ ordinal: last.taskOrdinal, configSnapshotId: last.configSnapshotId, iteration: last.iteration })).toString('base64url') : null;
    return { items: page, nextCursor };
  }

  allExecutionsByJob(jobId) {
    return this.db.prepare(`${EXECUTION_SELECT} WHERE e.job_id = ?
      ORDER BY task_ordinal, config_snapshot_id, iteration`).all(jobId).map((r) => this.executionRow(r));
  }

  plannedExecutions(jobId) {
    return this.allExecutionsByJob(jobId).filter((e) => e.status === 'planned');
  }

  // Latest attempt per (task, configuration, iteration) slot: the attempt
  // that decides slot outcome for progress, completion and aggregates.
  slotLatest(jobId) {
    const latest = new Map();
    for (const e of this.allExecutionsByJob(jobId)) {
      const slot = `${e.taskOrdinal}|${e.configSnapshotId}|${e.iteration}`;
      const current = latest.get(slot);
      if (!current || (e.attempt ?? 1) > (current.attempt ?? 1)) latest.set(slot, e);
    }
    return [...latest.values()];
  }

  addRetryAttempts(jobId, rows, trigger) {
    this.transaction(() => {
      const stmt = this.db.prepare(`INSERT INTO executions (id, job_id, batch_id, task_ordinal, problem_id,
        config_snapshot_id, iteration, status, input_sha256, attempt) VALUES (?, ?, ?, ?, ?, ?, ?, 'planned', ?, ?)`);
      for (const e of rows) {
        stmt.run(e.id, jobId, e.batchId, e.taskOrdinal, e.problemId, e.configSnapshotId, e.iteration, e.inputSha256, e.attempt);
      }
      this.addEvent('job', jobId, 'retry_scheduled', {
        trigger, count: rows.length, attempts: [...new Set(rows.map((r) => r.attempt))],
      });
    });
  }

  startExecution(id, workspacePath) {
    this.db.prepare("UPDATE executions SET status = 'running', started_at = ?, workspace_path = ? WHERE id = ?")
      .run(nowIso(), workspacePath, id);
    this.addEvent('execution', id, 'execution_started', {});
  }

  finishExecution(id, { status, durationMs, stopReason, error, reason, inputProof, usage, cost, activityStats, qualityStats }) {
    this.db.prepare(`UPDATE executions SET status = ?, ended_at = ?, duration_ms = ?, stop_reason = ?,
      error = ?, reason = ?, input_proof = ?, usage_json = ?, cost_json = ?, activity_stats = ?,
      quality_stats = ? WHERE id = ?`)
      .run(status, nowIso(), durationMs ?? null, stopReason ?? null, error ?? null, reason ?? null,
        inputProof === null || inputProof === undefined ? null : (inputProof ? 1 : 0),
        usage ? JSON.stringify(usage) : null, cost ? JSON.stringify(cost) : null,
        activityStats ? JSON.stringify(activityStats) : null,
        qualityStats ? JSON.stringify(qualityStats) : null, id);
    this.addEvent('execution', id, 'execution_terminal', { status, reason: reason ?? null });
  }

  cancelPlannedExecutions(jobId, { onlyAfterOrdinal = null, onlyConfigSnapshotId = null } = {}) {
    let executions = this.plannedExecutions(jobId);
    if (onlyAfterOrdinal !== null) {
      executions = executions.filter((e) => e.taskOrdinal > onlyAfterOrdinal
        || (e.taskOrdinal === onlyAfterOrdinal && onlyConfigSnapshotId && e.configSnapshotId !== onlyConfigSnapshotId));
    }
    this.transaction(() => {
      for (const e of executions) {
        this.db.prepare("UPDATE executions SET status = 'cancelled', ended_at = ? WHERE id = ?")
          .run(nowIso(), e.id);
        this.addEvent('execution', e.id, 'execution_terminal', { status: 'cancelled', reason: 'job_cancellation' });
      }
    });
    return executions.length;
  }

  nextWaitingJob() {
    const row = this.db.prepare(`SELECT * FROM jobs WHERE status = 'waiting' AND needs_reconfirm = 0
      ORDER BY created_at ASC, id ASC LIMIT 1`).get();
    return row ? this.jobRow(row) : null;
  }

  // Startup recovery: resume from the state on disk. In-flight
  // executions are interrupted (their attempt is lost), a running job
  // goes back to waiting so the scheduler resumes it — its automatic
  // retry pass reruns the interrupted slot — and waiting jobs resume
  // without reconfirmation. A job the user was cancelling stays
  // cancelled. Every step is written to the job log.
  recoverInterrupted() {
    let resumed = 0;
    this.transaction(() => {
      const running = this.db.prepare("SELECT id, job_id FROM executions WHERE status = 'running'").all();
      for (const e of running) {
        this.db.prepare("UPDATE executions SET status = 'interrupted', ended_at = ? WHERE id = ?")
          .run(nowIso(), e.id);
        this.addEvent('execution', e.id, 'execution_terminal', { status: 'interrupted', reason: 'app_restart' });
      }
      const activeJobs = this.db.prepare("SELECT id, status FROM jobs WHERE status IN ('running', 'cancelling')").all();
      for (const job of activeJobs) {
        if (job.status === 'cancelling') {
          this.updateJobStatus(job.id, 'cancelled', { endedAt: nowIso() });
          this.addEvent('job', job.id, 'job_terminal', { status: 'cancelled', reason: 'app_restart' });
        } else {
          this.updateJobStatus(job.id, 'waiting', { needsReconfirm: false, endedAt: null });
          this.addEvent('job', job.id, 'job_recovered', { reason: 'app_restart_resume' });
          resumed += 1;
        }
      }
      const flagged = this.db.prepare("SELECT id FROM jobs WHERE status = 'waiting' AND needs_reconfirm = 1").all();
      for (const { id } of flagged) {
        this.updateJobStatus(id, 'waiting', { needsReconfirm: false });
        this.addEvent('job', id, 'job_recovered', { reason: 'app_restart_resume' });
        resumed += 1;
      }
    });
    this.appendJobLog({ event: 'recovery_complete', resumed });
  }

  // ---- artifacts ----
  addArtifact(executionId, kind, name, content) {
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const id = newId();
    const digest = createHash('sha256').update(buffer).digest('hex');
    const chunkSize = 256 * 1024;
    this.transaction(() => {
      this.db.prepare('INSERT INTO artifacts (id, execution_id, kind, name, sha256, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, executionId, kind, name ?? null, digest, buffer.length, nowIso());
      const stmt = this.db.prepare('INSERT INTO artifact_chunks (artifact_id, chunk_no, data) VALUES (?, ?, ?)');
      let chunkNo = 0;
      for (let off = 0; off < buffer.length; off += chunkSize) {
        stmt.run(id, chunkNo, buffer.subarray(off, off + chunkSize));
        chunkNo += 1;
      }
      if (buffer.length === 0) stmt.run(id, 0, Buffer.alloc(0));
      this.addEvent('execution', executionId, 'artifact_committed', { artifactId: id, kind, name: name ?? null });
    });
    return id;
  }

  listArtifacts(executionId) {
    return this.db.prepare('SELECT * FROM artifacts WHERE execution_id = ? ORDER BY created_at, kind, name')
      .all(executionId)
      .map((r) => ({ id: r.id, executionId: r.execution_id, kind: r.kind, name: r.name, sha256: r.sha256, size: Number(r.size), createdAt: r.created_at }));
  }

  getArtifact(id) {
    const row = this.db.prepare('SELECT * FROM artifacts WHERE id = ?').get(id);
    if (!row) return null;
    const chunks = this.db.prepare('SELECT data FROM artifact_chunks WHERE artifact_id = ? ORDER BY chunk_no').all(id);
    return {
      meta: { id: row.id, executionId: row.execution_id, kind: row.kind, name: row.name, sha256: row.sha256, size: Number(row.size) },
      content: Buffer.concat(chunks.map((c) => c.data)),
    };
  }

  jobsForResults() {
    return this.db.prepare('SELECT * FROM jobs ORDER BY created_at').all().map((r) => {
      const job = this.jobRow(r);
      job.executions = this.allExecutionsByJob(job.id);
      return job;
    });
  }

  countsTotals() {
    const row = this.db.prepare('SELECT COUNT(*) AS jobs FROM jobs').get();
    const sets = this.db.prepare('SELECT COUNT(*) AS sets FROM task_sets').get();
    const presets = this.db.prepare('SELECT COUNT(*) AS presets FROM presets').get();
    return { jobs: Number(row.jobs), taskSets: Number(sets.sets), presets: Number(presets.presets) };
  }
}
