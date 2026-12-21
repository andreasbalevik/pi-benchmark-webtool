import { keepAwake, powerHistory } from './observations.mjs';
import { catalog, seed, stage, identity, revision, verifyTask } from './real-world/index.mjs';
import express from 'express';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { difficulties, sampleTopics, sampleBalanced } from './topic-sampling.mjs';
import { Corpus, FORMATTER_VERSION, formatTaskText } from './corpus.mjs';
import { Store, newId, nowIso } from './store.mjs';
import { PiRunner, BASELINE, buildPiArgs } from './pi-runner.mjs';
import { isPlainPiSnapshot, canonicalStringify, executionIdFor, sha256, compareJob, jobNormalization, partitionArchivedJobs, skillVersionOrder, versionedSkillVersions, instructionVersionOrder, skillAndExtensionVersions, taskActivityStats, presetCoverage } from './reports.mjs';
import { comparisonScope, planningJobs, dashboardResults, taskResults, equalizationPlan, groupEqualizationPlan, firstIterationPerTask, minimumBasisPlan, groupMinimumBasisPlan, versionSource, pendingCoverage, pendingForVersion, remainingSlots, projectedComparison } from './dashboard.mjs';
import { verifySolution, stubEntry } from './verify.mjs';
import { zipArchive } from './zip.mjs';

const JOB_STATUSES = ['waiting', 'running', 'cancelling', 'completed', 'partly_completed', 'cancelled', 'interrupted'];

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function resolveSettings(overrides = {}) {
  // User data (database, workspaces, skills, extensions) never lives in
  // the repository: it defaults to a temp folder outside the checkout.
  const dataDir = overrides.dataDir ?? process.env.BENCH_DATA_DIR ?? path.join(os.tmpdir(), 'pi-benchmark-webtool');
  return {
    port: overrides.port ?? Number(process.env.BENCH_PORT ?? 4317),
    host: overrides.host ?? process.env.BENCH_HOST ?? '127.0.0.1',
    dataDir,
    corpusDir: overrides.corpusDir ?? process.env.BENCH_CORPUS_DIR ?? path.join(rootDir, 'data', 'corpus', 'leetcode-problems'),
    manifestPath: overrides.manifestPath ?? process.env.BENCH_MANIFEST ?? path.join(rootDir, 'data', 'corpus-manifest.json'),
    extensionsDir: overrides.extensionsDir ?? process.env.BENCH_EXTENSIONS_DIR ?? path.join(dataDir, 'extensions'),
    skillsDir: overrides.skillsDir ?? process.env.BENCH_SKILLS_DIR ?? path.join(dataDir, 'skills'),
    piBin: overrides.piBin ?? process.env.BENCH_PI_BIN ?? 'pi',
    piPrefixArgs: overrides.piPrefixArgs ?? (process.env.BENCH_PI_PREFIX_ARGS ? JSON.parse(process.env.BENCH_PI_PREFIX_ARGS) : []),
    timeLimitS: overrides.timeLimitS ?? Number(process.env.BENCH_TIME_LIMIT_S ?? 600),
    stallTimeoutS: overrides.stallTimeoutS ?? Number(process.env.BENCH_STALL_TIMEOUT_S ?? 90),
    limits: overrides.limits ?? { cpus: 2, memoryMb: 2048, pidMax: 256, timeLimitS: overrides.timeLimitS ?? Number(process.env.BENCH_TIME_LIMIT_S ?? 600) },
    dev: overrides.dev ?? process.env.BENCH_DEV === '1',
    publicDir: overrides.publicDir ?? path.join(rootDir, 'public'),
  };
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const httpError = (status, message) => new HttpError(status, message);

function parseLimit(req, defaultLimit = 50) {
  const raw = req.query.limit;
  if (raw === undefined) return defaultLimit;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw httpError(400, 'limit must be an integer between 1 and 200');
  return limit;
}

function parseCursor(req, fields) {
  const raw = req.query.cursor;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(raw), 'base64url').toString('utf8'));
    for (const field of fields) if (parsed[field] === undefined) throw new Error('missing field');
    return parsed;
  } catch {
    throw httpError(400, 'invalid cursor');
  }
}

function requireFields(body, fields) {
  for (const field of fields) {
    if (body[field] === undefined || body[field] === null || body[field] === '') {
      throw httpError(400, `${field} is required`);
    }
  }
}

function resolveExtensionPath(settings, given) {
  const absolute = path.isAbsolute(given) ? path.resolve(given) : path.resolve(settings.extensionsDir, given);
  const base = path.resolve(settings.extensionsDir);
  if (absolute !== base && !absolute.startsWith(base + path.sep)) {
    throw httpError(400, `extension path outside mapped extension directory: ${given}`);
  }
  return absolute;
}

function resolveSkillPath(settings, given) {
  const absolute = path.isAbsolute(given) ? path.resolve(given) : path.resolve(settings.skillsDir, given);
  const base = path.resolve(settings.skillsDir);
  if (!absolute.startsWith(base + path.sep)) {
    throw httpError(400, `skill path outside mapped skills directory: ${given}`);
  }
  return absolute;
}

// Benchmarks measure what a skill does when the model may use it, so the
// staged copy drops frontmatter flags that hide the skill from the model
// (disable-model-invocation, allow_implicit_invocation: false, and their
// spelling variants). The frozen snapshot content and hash stay untouched;
// only the file handed to Pi changes.
const SKILL_INVOCATION_BLOCKERS = new Set([
  'disable-model-invocation', 'disable_model_invocation',
  'allow_implicit_invocation', 'allow-implicit-invocation',
]);

export function relaxSkillInvocation(content) {
  if (typeof content !== 'string') return content;
  const lines = content.split('\n');
  if (lines[0]?.trim() !== '---') return content;
  const end = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
  if (end === -1) return content;
  const kept = lines.slice(0, end + 1).filter((line, i) => {
    if (i === 0 || i === end) return true;
    return !SKILL_INVOCATION_BLOCKERS.has(line.split(':')[0].trim().toLowerCase());
  });
  return [...kept, ...lines.slice(end + 1)].join('\n');
}

function stagedSkillContent(file) {
  return path.basename(file.path) === 'SKILL.md' ? relaxSkillInvocation(file.content) : file.content;
}

// A skill may also be referenced by a GitHub blob/tree URL to a folder
// containing SKILL.md, for example
// https://github.com/owner/repo/blob/main/skills/my-skill/SKILL.md
// The folder is fetched (git clone, so configured git credentials apply
// to private repositories) when a run is prepared, and its file hashes
// enter the snapshot exactly like a local folder. The ref is a single
// path segment (branch or tag name without slashes).
export function parseSkillUrl(given) {
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/(?:blob|tree)\/([^/]+)\/(.+)$/.exec(String(given).trim());
  if (!match) return null;
  const [, owner, repo, ref, rest] = match;
  const folderPath = rest.endsWith('/SKILL.md') ? rest.slice(0, -'/SKILL.md'.length) : rest.replace(/\/$/, '');
  if (!folderPath || folderPath.split('/').includes('..')) return null;
  return {
    owner, repo, ref, folderPath,
    folder: folderPath.split('/').pop(),
    repoUrl: `https://github.com/${owner}/${repo}.git`,
  };
}

// One global instructions file for a configuration: a GitHub blob URL
// to a single file (AGENTS.md, copilot-instructions.md, and so on), or a
// file:// URL to a local git repository with `#<path-in-repo>`. The file
// is fetched and frozen into the snapshot like skill content, then
// handed to Pi with --append-system-prompt on every run.
export function parseGlobalInstructionsUrl(given) {
  const raw = String(given ?? '').trim();
  if (!raw) return null;
  const local = /^file:\/\/(\/[^#]*)#(.+)$/.exec(raw);
  if (local) {
    const [, repoPath, filePath] = local;
    if (!filePath || filePath.split('/').includes('..')) return null;
    return { repoUrl: decodeURIComponent(repoPath), ref: null, filePath, source: decodeURIComponent(repoPath), url: raw };
  }
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/blob\/([^/]+)\/(.+)$/.exec(raw);
  if (!match) return null;
  const [, owner, repo, ref, filePath] = match;
  if (!filePath || filePath.split('/').includes('..')) return null;
  return {
    owner, repo, ref, filePath,
    repoUrl: `https://github.com/${owner}/${repo}.git`,
    source: `https://github.com/${owner}/${repo}`,
    url: raw,
  };
}

export function sanitizeGlobalInstructionsUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (!parseGlobalInstructionsUrl(raw)) {
    throw httpError(400, `unsupported global instructions URL: ${raw} (use a GitHub blob URL to a file, for example https://github.com/owner/repo/blob/main/AGENTS.md)`);
  }
  return raw;
}

async function validateSkillPaths(settings, skillPaths) {
  for (const given of skillPaths) {
    const raw = String(given);
    if (parseSkillUrl(raw)) continue;
    if (/^https?:\/\//.test(raw)) {
      throw httpError(400, `unsupported skill URL: ${raw} (use a GitHub blob/tree URL to a folder with SKILL.md)`);
    }
    const absolute = resolveSkillPath(settings, raw);
    let info;
    try { info = await stat(absolute); } catch { throw httpError(400, `skill directory not found: ${given}`); }
    if (!info.isDirectory()) throw httpError(400, `skill path must be a directory: ${given}`);
    try { await stat(path.join(absolute, 'SKILL.md')); }
    catch { throw httpError(400, `skill directory must contain SKILL.md: ${given}`); }
  }
}

// Capture seed files plus recursively imported local files. Each seed carries
// its own base directory (mapped extension dir or a fetched package dir) and
// bundle path prefix. Imports escaping the base directory are refused.
async function captureBundle(seeds) {
  const bundle = [];
  const seen = new Set();
  const queue = [...seeds];
  while (queue.length > 0) {
    const { given, absolute, baseDir, prefix } = queue.shift();
    const key = `${baseDir}::${absolute}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let content;
    try {
      content = await readFile(absolute, 'utf8');
    } catch {
      throw httpError(400, `extension file cannot be read: ${given}`);
    }
    const rel = prefix + path.relative(baseDir, absolute);
    bundle.push({ path: rel, sha256: sha256(content), content });
    const importPattern = /(?:\bfrom\s*|\bimport\s*|require\(\s*|import\(\s*)['"](\.[^'"]+)['"]/g;
    let match;
    while ((match = importPattern.exec(content)) !== null) {
      const specifier = match[1];
      const target = path.resolve(path.dirname(absolute), specifier);
      const candidates = [target, `${target}.ts`, `${target}.js`, `${target}.mjs`, `${target}.json`,
        path.join(target, 'index.ts'), path.join(target, 'index.js')];
      let found = null;
      for (const candidate of candidates) {
        try { await stat(candidate); found = candidate; break; } catch { /* try next */ }
      }
      if (!found) throw httpError(400, `extension import cannot be captured: ${specifier} (imported by ${rel})`);
      if (!found.startsWith(path.resolve(baseDir) + path.sep)) {
        throw httpError(400, `extension import outside its base directory: ${specifier} (imported by ${rel})`);
      }
      queue.push({ given: specifier, absolute: found, baseDir, prefix });
    }
  }
  return bundle;
}

function captureExtensionBundle(settings, extensionPaths) {
  return captureBundle(extensionPaths.map((given) => ({
    given,
    absolute: resolveExtensionPath(settings, given),
    baseDir: settings.extensionsDir,
    prefix: '',
  })));
}

async function checkout(dir, repo, ref) {
  if (ref && /^[a-f0-9]{40}$/i.test(ref)) {
    await execFileAsync('git', ['init', dir]);
    await execFileAsync('git', ['-C', dir, 'fetch', '--depth', '1', repo, ref], { timeout: 120000 });
    await execFileAsync('git', ['-C', dir, 'checkout', '--detach', 'FETCH_HEAD']);
    return;
  }
  const branch = ref ? ['--branch', ref] : [];
  await execFileAsync('git', ['clone', '--depth', '1', ...branch, repo, dir], { timeout: 120000 });
}

async function gitRevision(dir, source) {
  const { stdout } = await execFileAsync('git', ['-C', dir, 'show', '-s', '--format=%H %cI', 'HEAD']);
  const [commit, date] = stdout.trim().split(' ');
  return { source, commit, committedAt: new Date(date).toISOString() };
}

export async function captureSkillBundle(settings, skillPaths, revisions = []) {
  await validateSkillPaths(settings, skillPaths ?? []);
  const seeds = [];
  const tempDirs = [];
  try {
    for (const givenRaw of skillPaths ?? []) {
      const given = String(givenRaw);
      const url = parseSkillUrl(given);
      let skillDir;
      if (url) {
        const dir = await mkdtemp(path.join(os.tmpdir(), 'bench-skill-'));
        tempDirs.push(dir);
        try {
          await checkout(dir, url.repoUrl, url.ref);
          revisions.push({ ...await gitRevision(dir, url.repoUrl.slice(0, -4)), path: url.folderPath, ref: url.ref });
        } catch (err) {
          throw httpError(503, `could not fetch skill ${given}: ${String(err.stderr ?? err.message).trim().slice(0, 400)}`);
        }
        skillDir = path.join(dir, url.folderPath);
        try { await stat(path.join(skillDir, 'SKILL.md')); } catch {
          throw httpError(400, `skill URL folder has no SKILL.md: ${given}`);
        }
      } else {
        skillDir = resolveSkillPath(settings, given);
      }
      for (const rel of await walkFiles(skillDir)) {
        const absolute = path.join(skillDir, rel);
        const info = await stat(absolute);
        if (info.size > 1024 * 1024) throw httpError(400, `skill file too large (max 1 MiB): ${given}/${rel}`);
        seeds.push({ given: `${given}/${rel}`, absolute, baseDir: url ? skillDir : settings.skillsDir, prefix: url ? `${url.folder}/` : '' });
      }
    }
    if (seeds.length === 0) return [];
    return await captureBundle(seeds);
  } finally {
    for (const dir of tempDirs) {
      try { await rm(dir, { recursive: true, force: true }); } catch { /* best-effort temp cleanup */ }
    }
  }
}

// Fetch the configured global instructions file (single-file clone,
// same credential handling as skills) and return its frozen content
// with the resolved commit. Returns null when nothing is configured.
export async function captureGlobalInstructions(given) {
  const raw = String(given ?? '').trim();
  if (!raw) return null;
  const url = parseGlobalInstructionsUrl(raw);
  if (!url) throw httpError(400, `unsupported global instructions URL: ${raw}`);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bench-global-'));
  try {
    try {
      await checkout(dir, url.repoUrl, url.ref);
    } catch (err) {
      throw httpError(503, `could not fetch global instructions ${raw}: ${String(err.stderr ?? err.message).trim().slice(0, 400)}`);
    }
    const revision = await gitRevision(dir, url.source);
    let content;
    try {
      content = await readFile(path.join(dir, url.filePath), 'utf8');
    } catch {
      throw httpError(400, `global instructions file not found in repository: ${raw}`);
    }
    if (content.length > 1024 * 1024) throw httpError(400, 'global instructions file too large (max 1 MiB)');
    return {
      url: raw, source: url.source, path: url.filePath, ref: url.ref,
      commit: revision.commit, committedAt: revision.committedAt,
      sha256: sha256(content), content,
    };
  } finally {
    try { await rm(dir, { recursive: true, force: true }); } catch { /* best-effort temp cleanup */ }
  }
}

const execFileAsync = promisify(execFile);

// Sources whose current commit differs from the measured snapshot (or
// that were not part of the measured version at all).
export function newerSources(current, measured) {
  const measuredMap = new Map((measured ?? []).map((r) => [r.source, String(r.commit).toLowerCase()]));
  const newer = [];
  for (const [source, commit] of current) {
    if (!measuredMap.has(source) || measuredMap.get(source) !== commit) newer.push(source);
  }
  return newer;
}

export function validatePackageSource(source) {
  const value = String(source).trim();
  const github = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+?(\.git)?\/?$/.test(value);
  const fileUrl = /^file:\/\//.test(value);
  if (!github && !fileUrl) {
    throw httpError(400, `unsupported package source: ${value} (use https://github.com/owner/repo)`);
  }
  return value;
}

function packageSlug(source) {
  const clean = String(source).replace(/\/$/, '').replace(/\.git$/, '');
  return clean.split('/').filter(Boolean).pop().replace(/[^\w.-]/g, '-');
}

async function expandPackageEntries(packageDir, patterns) {
  const entries = [];
  const exclusions = patterns.filter((p) => p.startsWith('!')).map((p) => p.slice(1).replace(/^\.\//, ''));
  const includes = patterns.filter((p) => !p.startsWith('!')).map((p) => p.replace(/^\.\//, ''));
  const isExcluded = (abs) => {
    const rel = path.relative(packageDir, abs);
    return exclusions.some((ex) => rel === ex || rel.startsWith(ex.replace(/\*.*$/, '')));
  };
  for (const pattern of includes) {
    if (pattern.includes('*')) {
      const star = pattern.indexOf('*');
      const dirPart = pattern.slice(0, star).replace(/\/$/, '');
      const suffix = pattern.slice(star + 1);
      const base = path.join(packageDir, dirPart);
      for (const rel of await walkFiles(base)) {
        if (rel.endsWith(suffix) && !rel.endsWith('.d.ts')) {
          const abs = path.join(base, rel);
          if (!isExcluded(abs)) entries.push(abs);
        }
      }
    } else {
      const abs = path.join(packageDir, pattern);
      try {
        const info = await stat(abs);
        if (info.isDirectory()) {
          for (const rel of await walkFiles(abs)) {
            if (/\.(ts|js|mjs)$/.test(rel) && !rel.endsWith('.d.ts')) {
              const fileAbs = path.join(abs, rel);
              if (!isExcluded(fileAbs)) entries.push(fileAbs);
            }
          }
        } else if (!isExcluded(abs)) {
          entries.push(abs);
        }
      } catch { /* missing pattern contributes no entries */ }
    }
  }
  return [...new Set(entries)];
}

// Fetch each referenced Pi package at its latest version (current HEAD),
// capture its extension files, and return the resolved version/commit to
// record in the snapshot. A failed fetch refuses the start; stale cached
// copies are never substituted silently.
async function capturePackages(packages, revisions) {
  const bundle = [];
  const resolved = [];
  for (const pkg of packages ?? []) {
    const source = validatePackageSource(pkg.source ?? pkg);
    const slug = packageSlug(source);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'bench-package-'));
    try {
      await checkout(dir, source);
      await capturePackage(dir, source, slug);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw httpError(503, `could not fetch latest package ${source}: ${String(err.stderr ?? err.message).trim().slice(0, 400)}`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  return { bundle, resolved };

  async function capturePackage(dir, source, slug) {
    let commit;
    try {
      const revision = await gitRevision(dir, source);
      revisions.push(revision);
      commit = revision.commit;
    } catch {
      throw httpError(503, `could not resolve HEAD for package ${source}`);
    }
    let version = commit.slice(0, 12);
    let patterns = ['extensions'];
    try {
      const pkgJson = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));
      if (typeof pkgJson.version === 'string') version = pkgJson.version;
      if (Array.isArray(pkgJson.pi?.extensions) && pkgJson.pi.extensions.length > 0) {
        patterns = pkgJson.pi.extensions;
      } else if (!pkgJson.pi) {
        try { await stat(path.join(dir, 'index.ts')); patterns = ['index.ts']; } catch { /* keep extensions/ convention */ }
      }
    } catch { /* no package.json: conventional extensions/ discovery */ }
    const entries = await expandPackageEntries(dir, patterns);
    if (entries.length === 0) {
      throw httpError(400, `package ${source} exposes no extensions`);
    }
    const part = await captureBundle(entries.map((absolute) => ({
      given: absolute, absolute, baseDir: dir, prefix: `packages/${slug}/`,
    })));
    bundle.push(...part);
    resolved.push({ source, slug, commit, version });
  }
}

async function walkFiles(dir, base = dir) {
  const out = [];
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walkFiles(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full));
  }
  return out.sort();
}

const SOURCE_EXTENSIONS = new Set([
  '.java', '.py', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.go', '.rs',
  '.c', '.h', '.cpp', '.cc', '.cxx', '.hpp', '.cs', '.rb', '.php', '.kt', '.kts',
  '.scala', '.swift', '.m', '.mm', '.lua', '.pl', '.pm', '.r', '.jl', '.ex', '.exs', '.erl', '.hs',
]);

function isTestFile(rel) {
  const base = rel.split(path.sep).pop() ?? rel;
  return /(^|[/._-])(tests?|specs?)([/._-]|$)/i.test(rel)
    || /(Test|Tests|Spec)\.[^.]+$/.test(base)
    || /^test_/i.test(base) || /_test\./.test(base) || /\.test\./.test(base) || /\.spec\./.test(base);
}

// Non-blank, non-comment lines. Block comments are handled line-wise:
// a /* opener without a closer on the same line skips until */.
function countLoc(text) {
  let loc = 0;
  let inBlock = false;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (inBlock) {
      if (trimmed.includes('*/')) inBlock = false;
      continue;
    }
    if (!trimmed) continue;
    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) inBlock = true;
      continue;
    }
    if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*') || trimmed.startsWith('<!--')) continue;
    loc += 1;
  }
  return loc;
}

// Solution size from the workspace files the run produced: source files
// only, tests and staged .bench content excluded. Cheap local reads of
// small files; no model cost.
async function computeQualityStats(workspaceDir, custom) {
  const files = [];
  for (const rel of await walkFiles(workspaceDir)) {
    if (rel === '.bench' || rel.startsWith(`.bench${path.sep}`)) continue;
    if (custom && (rel !== 'service.mjs' || !['code', 'refactor'].includes(custom.verification.kind))) continue;
    if (!SOURCE_EXTENSIONS.has(path.extname(rel).toLowerCase())) continue;
    if (isTestFile(rel)) continue;
    try {
      const full = path.join(workspaceDir, rel);
      const info = await stat(full);
      if (info.size > 256 * 1024) continue;
      const loc = countLoc(await readFile(full, 'utf8'));
      if (loc > 0) files.push({ path: rel, loc });
    } catch { /* file vanished during run */ }
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { solutionLoc: custom && !files.length ? null : files.reduce((n, f) => n + f.loc, 0), files };
}

export async function createApp(overrides = {}) {
  const settings = resolveSettings(overrides);
  const corpus = new Corpus(settings.corpusDir, settings.manifestPath);
  await corpus.load();
  // Keep the pinned LeetCode manifest and random sampler independent.
  const library = new Corpus(settings.corpusDir, settings.manifestPath);
  library.problems = new Map([...(corpus.available ? corpus.problems : []), ...catalog]);
  const getProblem = id => library.get(id);
  const store = new Store(path.join(settings.dataDir, 'bench.sqlite'));
  seed(store);
  store.recoverInterrupted();
  const mac = process.platform === 'darwin';
  async function refreshSleep() {
    try { store.recordSleep(await powerHistory()); }
    catch (err) { console.warn('Cannot check macOS sleep history', err.message); }
  }
  if (mac && store.db.prepare('SELECT 1 FROM executions WHERE started_at IS NOT NULL LIMIT 1').get()) {
    await refreshSleep();
  }
  const runner = new PiRunner({ bin: settings.piBin, prefixArgs: settings.piPrefixArgs });
  const activeAborts = new Map();
  const executionActivity = new Map();
  const lastActivityIso = (id) => (executionActivity.has(id) ? new Date(executionActivity.get(id)).toISOString() : null);
  const manualRetryJobs = new Set();
  let scheduling = false;

  function jobSummary(job) {
    const counts = {};
    const latest = store.slotLatest(job.id);
    for (const e of latest) counts[e.status] = (counts[e.status] ?? 0) + 1;
    const forStatus = (s) => counts[s] ?? 0;
    // Never-started slots (still planned, or cancelled before they began)
    // are continued; slots with a failed attempt are retried.
    const unstarted = latest.filter((e) => e.status === 'planned' || (e.status === 'cancelled' && !e.startedAt)).length;
    const failedAttempts = latest.filter((e) => ['failed', 'timed_out', 'aborted', 'interrupted'].includes(e.status)
      || (e.status === 'cancelled' && e.startedAt)).length;
    return {
      id: job.id, createdAt: job.createdAt, startedAt: job.startedAt, endedAt: job.endedAt,
      taskSetId: job.taskSetId, taskSetName: job.taskSetSnapshot.name,
      configurations: job.configSnapshots.map((c) => ({
        snapshotId: c.snapshotId, name: c.name, provider: c.provider, modelId: c.modelId,
      })),
      configurationCount: job.configSnapshots.length,
      iterations: job.iterations, status: job.status,
      planned: job.plannedCount, successful: forStatus('succeeded'),
      counts: Object.fromEntries(['planned', 'running', 'succeeded', 'failed', 'timed_out', 'aborted', 'cancelled', 'interrupted']
        .map((s) => [s, forStatus(s)])),
      cancelRequested: job.cancelRequested, needsReconfirm: job.needsReconfirm, finalized: Boolean(job.finalized),
      unstarted, failedAttempts,
      archivedAt: job.archivedAt ?? null,
      replayedFromJobId: job.replayedFromJobId,
    };
  }

  async function validateModelsAvailable(configs) {
    let models;
    try {
      models = await runner.listModels();
    } catch (err) {
      throw httpError(503, `Pi runtime unavailable: ${err.message}`);
    }
    if (models.length === 0) throw httpError(503, 'Pi runtime reports no models');
    for (const config of configs) {
      const found = models.some((m) => m.provider === config.provider && m.id === config.modelId);
      if (!found) {
        throw httpError(400, `model unavailable: ${config.provider}/${config.modelId} (configuration ${config.name})`);
      }
    }
    return models;
  }

  function sharedConditions(piVersion) {
    return {
      schemaVersion: 1,
      runner: 'host-pi-rpc',
      piVersion,
      baseline: { ...BASELINE, delivery: 'python-file-v1' },
      limits: { ...settings.limits, stallTimeoutS: settings.stallTimeoutS, schedule: 'rotate-v1' },
      environment: { TZ: 'UTC', LANG: 'C.UTF-8' },
      networkPolicy: 'host-network',
    };
  }

  async function capturePreset(preset, piVersion) {
    const revisions = [];
    const local = await captureExtensionBundle(settings, preset.extensionPaths);
    const packages = await capturePackages(preset.packages, revisions);
    const skills = await captureSkillBundle(settings, preset.skillPaths, revisions);
    const globalInstructions = await captureGlobalInstructions(preset.globalInstructionsUrl);
    const contents = {
      provider: preset.provider,
      modelId: preset.modelId,
      noExtensions: preset.noExtensions,
      noBuiltinTools: preset.noBuiltinTools,
      includeContextFiles: Boolean(preset.includeContextFiles),
      globalInstructions,
      packagesResolved: packages.resolved,
      extensions: [...local, ...packages.bundle],
      skills,
      ...sharedConditions(piVersion),
    };
    return {
      snapshotId: newId(),
      presetId: preset.id,
      name: preset.name,
      ...contents,
      revisions,
      conditionManifest: canonicalStringify(contents),
    };
  }

  // Stable reference for reporting. The execution order rotates independently.
  function orderReferenceFirst(configSnapshots) {
    const index = configSnapshots.findIndex(isPlainPiSnapshot);
    if (index <= 0) return configSnapshots;
    return [configSnapshots[index], ...configSnapshots.slice(0, index), ...configSnapshots.slice(index + 1)];
  }

  // Preserve the tightest budget when replaying mixed or older snapshots.
  function commonLimits(configs) {
    return {
      timeLimitS: Math.min(...configs.map(c => c.limits?.timeLimitS ?? settings.timeLimitS)),
      stallTimeoutS: Math.min(...configs.map(c => c.limits?.stallTimeoutS ?? settings.stallTimeoutS)),
      schedule: 'rotate-v1',
    };
  }

  function buildJobRecord({ taskSetId, taskSnapshot, configSnapshots: rawConfigSnapshots, iterations, replayedFromJobId = null, slots = null, slotsByConfig = null }) {
    const shared = commonLimits(rawConfigSnapshots);
    const configSnapshots = orderReferenceFirst(rawConfigSnapshots).map(config => {
      const limits = { ...config.limits, ...shared };
      const conditionManifest = canonicalStringify({ ...JSON.parse(config.conditionManifest), limits });
      return { ...config, limits, conditionManifest };
    });
    // Custom runs (equalization) plan only the given (task, iteration)
    // slots; the task snapshot itself always stays complete. slotsByConfig
    // limits slots per configuration snapshot id (multi-config runs).
    const slotSet = slots ? new Set(slots.map((s) => `${s.ordinal}|${s.iteration}`)) : null;
    const perConfigSlots = slotsByConfig
      ? new Map(Object.entries(slotsByConfig).map(([id, list]) => [id, new Set(list.map((s) => `${s.ordinal}|${s.iteration}`))]))
      : null;
    const jobId = newId();
    const executions = [];
    for (const item of taskSnapshot.items) {
      for (const config of configSnapshots) {
        const batchId = sha256(`${jobId}:${item.ordinal}:${config.snapshotId}`);
        for (let iteration = 1; iteration <= iterations; iteration += 1) {
          if (slotSet && !slotSet.has(`${item.ordinal}|${iteration}`)) continue;
          const configSlots = perConfigSlots?.get(config.snapshotId);
          if (configSlots && !configSlots.has(`${item.ordinal}|${iteration}`)) continue;
          executions.push({
            id: executionIdFor(jobId, config.snapshotId, item.ordinal, iteration),
            batchId, taskOrdinal: item.ordinal, problemId: item.problemId,
            configSnapshotId: config.snapshotId, iteration, inputSha256: item.sha256, attempt: 1,
          });
        }
      }
    }
    return {
      job: {
        id: jobId, taskSetId, taskSetSnapshot: taskSnapshot, configSnapshots,
        conditionManifest: canonicalStringify({ configurations: configSnapshots.map((c) => c.conditionManifest), ...shared }),
        iterations, plannedCount: executions.length, replayedFromJobId, createdAt: nowIso(),
      },
      executions,
    };
  }

  async function prepareFreshJob({ taskSetId, presetIds, iterations, provider, modelId }) {
    const taskSet = store.getTaskSet(taskSetId);
    if (!corpus.available && taskSet?.problemIds.some(id => !catalog.has(id))) throw httpError(503, `corpus unavailable: ${corpus.error}`);
    if (!taskSet) throw httpError(404, `unknown task set: ${taskSetId}`);
    if (!Array.isArray(presetIds) || presetIds.length === 0) throw httpError(400, 'presetIds must be a nonempty array');
    if (!Number.isInteger(iterations) || iterations < 1) throw httpError(400, 'iterations must be a positive integer');
    if (new Set(presetIds).size !== presetIds.length) throw httpError(400, 'same configuration added twice');
    if (taskSet.problemIds.length === 0) throw httpError(400, 'task set is empty');

    const active = new Map(store.listPresets().map(p => [p.id, p]));
    let presets = presetIds.map((id) => {
      const preset = active.get(id);
      if (!preset) throw httpError(404, `unknown preset: ${id}`);
      return preset;
    });
    // Model is chosen per run now; the group value is only the fallback.
    if (provider || modelId) {
      if (!provider || !modelId) throw httpError(400, 'provider and modelId must be given together');
      presets = presets.map((p) => ({ ...p, provider, modelId }));
    }
    await validateModelsAvailable(presets);
    let piVersion;
    try { piVersion = await runner.version(); }
    catch (err) { throw httpError(503, `Pi runtime unavailable: ${err.message}`); }

    const items = [];
    for (const [index, problemId] of taskSet.problemIds.entries()) {
      const problem = getProblem(problemId);
      if (!problem) throw httpError(400, `problem unavailable in corpus: ${problemId}`);
      const text = formatTaskText(problem);
      items.push({
        ordinal: index + 1, problemId: problem.problem_id, frontendId: problem.frontend_id,
        slug: problem.problem_slug, title: problem.title, text, sha256: sha256(text),
        ...(catalog.has(problemId) ? { suite: revision, definitionHash: identity(problem), category: problem.category, followUps: problem.turns } : {}),
      });
    }
    const taskSnapshot = {
      taskSetId: taskSet.id, name: taskSet.name, corpusRevision: corpus.revision,
      formatterVersion: FORMATTER_VERSION, items,
    };

    const configSnapshots = [];
    for (const preset of presets) {
      const snapshot = await capturePreset(preset, piVersion);
      configSnapshots.push(snapshot);
      store.recordPresetUsed(preset.id, snapshot.extensions.map((f) => ({ path: f.path, sha256: f.sha256 })).filter(
        (f) => preset.extensionPaths.some((p) => path.basename(p) === path.basename(f.path))));
    }
    return buildJobRecord({ taskSetId: taskSet.id, taskSnapshot, configSnapshots, iterations });
  }

  async function runExecution(job, execution, config, item, budget) {
    const workspaceDir = path.join(settings.dataDir, 'workspaces', execution.id);
    await rm(workspaceDir, { recursive: true, force: true });
    await mkdir(workspaceDir, { recursive: true });
    const custom = catalog.get(item.problemId);
    if (item.suite && (!custom || identity(custom) !== item.definitionHash ||
        formatTaskText(custom) !== item.text || JSON.stringify(item.followUps) !== JSON.stringify(custom.turns))) {
      store.finishExecution(execution.id, { status: 'failed', error: 'Task definition changed. Create a new job.' });
      return;
    }
    if (custom) await stage(custom, workspaceDir);
    const stagedPaths = [];
    for (const file of config.extensions ?? []) {
      const target = path.join(workspaceDir, '.bench', 'extensions', file.path);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, stagedSkillContent(file), 'utf8');
      stagedPaths.push(target);
    }
    for (const file of config.skills ?? []) {
      const target = path.join(workspaceDir, '.bench', 'skills', file.path);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, stagedSkillContent(file), 'utf8');
    }
    const stagedSkillPaths = [...new Set((config.skills ?? []).map((f) => f.path.split('/')[0]))]
      .map((root) => path.join(workspaceDir, '.bench', 'skills', root));
    let globalInstructionsPath = null;
    const instructions = [config.globalInstructions?.content].filter(Boolean);
    if (!custom && config.baseline?.delivery === 'python-file-v1') {
      const entry = stubEntry(corpus.get(item.problemId));
      if (entry) instructions.push(`Save your Python 3 solution in solution.py in the working directory. Include all imports. Implement class ${entry.className} with method ${entry.method}(self, ${entry.params.join(', ')}). Return the result. A chat response alone is not a submission.`);
    }
    if (instructions.length) {
      globalInstructionsPath = path.join(workspaceDir, '.bench', 'global-instructions.md');
      await mkdir(path.dirname(globalInstructionsPath), { recursive: true });
      await writeFile(globalInstructionsPath, instructions.join('\n\n'), 'utf8');
    }
    const controller = new AbortController();
    activeAborts.set(execution.id, controller);
    executionActivity.set(execution.id, Date.now());
    store.startExecution(execution.id, workspaceDir);
    const startedMono = performance.now();
    let result;
    try {
      result = await runner.run({
        configArgs: buildPiArgs(config, stagedPaths, stagedSkillPaths, globalInstructionsPath),
        skillPaths: stagedSkillPaths,
        cwd: workspaceDir,
        taskText: item.text,
        followUps: item.followUps,
        beforePrompt: custom?.turns.length ? async i => {
          const prompt = i ? item.followUps[i-1] : item.text;
          await writeFile(path.join(workspaceDir, 'batch-' + (i+1) + '.json'), prompt.trim().split('\n').at(-1), { flag: 'wx' });
        } : undefined,
        ...budget,
        onActivity: () => executionActivity.set(execution.id, Date.now()),
        signal: controller.signal,
      });
    } catch (err) {
      result = { settledFired: false, abortedFlag: false, timedOut: false, abortRequested: controller.signal.aborted,
        promptError: err.message, userText: null, assistantText: '', usage: null, cost: null,
        transcriptLines: [], stderrTail: '', exitCode: null, stopReason: null, errorMessage: null, promptDisposition: null };
    } finally {
      activeAborts.delete(execution.id);
      executionActivity.delete(execution.id);
    }
    const durationMs = Math.round(performance.now() - startedMono);
    const inputProof = custom
      ? JSON.stringify(result.userTexts) === JSON.stringify([item.text, ...custom.turns])
      : result.userText !== null && result.userText !== undefined ? result.userText === item.text : null;

    let status;
    let reason = null;
    let error = null;
    if (result.timedOut) {
      status = 'timed_out';
      if (result.stalled) {
        reason = 'stall';
        store.addEvent('execution', execution.id, 'stall_timeout', {
          stallTimeoutMs: budget.stallTimeoutMs, idleMs: result.stallIdleMs ?? null,
        });
      }
    } else if (result.abortRequested) {
      status = 'aborted'; reason = 'operator_abort';
    } else if (result.abortedFlag) {
      status = 'aborted'; reason = 'provider_abort';
    } else if (result.promptError) {
      status = 'failed'; error = result.promptError;
    } else if (result.promptDisposition === 'handled') {
      status = 'failed'; error = 'prompt handled by extension; no run started';
    } else if (!result.settledFired) {
      status = 'failed';
      error = result.spawnError ?? `pi exited (code ${result.exitCode}) before settling`;
    } else if (result.stopReason === 'error') {
      status = 'failed'; error = result.errorMessage ?? 'provider error';
    } else if (result.stopReason === 'aborted') {
      status = 'aborted'; reason = 'provider_abort';
    } else if (result.stopReason && result.stopReason !== 'stop') {
      status = 'failed'; error = `unexpected stop reason: ${result.stopReason}`;
    } else {
      status = 'succeeded';
    }

    // A configured skill only counts when the model actually loaded its
    // SKILL.md during this run; otherwise the execution fails here and
    // the automatic retry pass gets one more attempt. The loaded roots
    // are stored on qualityStats so older executions stay readable.
    const skillRootsExpected = [...new Set((config.skills ?? []).map((f) => f.path.split('/')[0]))];
    const skillRootsLoaded = result.skillRootsLoaded ?? [];
    const missingSkills = skillRootsExpected.filter((r) => !skillRootsLoaded.includes(r));
    if (status === 'succeeded' && missingSkills.length) {
      status = 'failed';
      error = `skill not loaded: ${missingSkills.join(', ')}`;
    }
    // Built-in projects require positive verification. Legacy LeetCode
    // problems retain their separate unverifiable outcome.
    let verification = { status: 'unverifiable', passed: 0, total: 0, detail: 'no problem record' };
    try {
      const problem = corpus.get(item.problemId);
      if (custom) verification = await verifyTask(custom, workspaceDir);
      else if (problem) verification = await verifySolution({ workspaceDir, problem, requireFile: config.baseline?.delivery === 'python-file-v1' });
    } catch { verification = { status: 'unverifiable', passed: 0, total: 0, detail: 'verification error' }; }
    if (status === 'succeeded' && custom && (!inputProof || verification.status !== 'passed')) {
      status = 'failed';
      error = !inputProof ? 'Incomplete task prompt sequence' : verification.detail;
    } else if (status === 'succeeded' && verification.status === 'failed') {
      status = 'failed';
      error = verification.detail === 'no solution file found' ? 'Missing solution.py' : `verification failed: ${verification.passed} of ${verification.total} examples passed`;
    }
    const qualityStats = {
      ...(await computeQualityStats(workspaceDir, custom)),
      skillRootsExpected, skillRootsLoaded, verification,
    };
    store.finishExecution(execution.id, {
      status, durationMs, stopReason: result.stopReason, error, reason,
      inputProof, usage: result.usage, cost: result.cost, activityStats: result.activityStats ?? null,
      qualityStats,
    });
    store.addArtifact(execution.id, 'output', 'output.txt', result.assistantText ?? '');
    store.addArtifact(execution.id, 'transcript', 'transcript.jsonl', (result.transcriptLines ?? []).join('\n'));
    if (result.stderrTail) store.addArtifact(execution.id, 'diagnostics', 'stderr.txt', result.stderrTail);
    for (const rel of await walkFiles(workspaceDir)) {
      if (rel === '.bench' || rel.startsWith(`.bench${path.sep}`)) continue;
      const full = path.join(workspaceDir, rel);
      try {
        const info = await stat(full);
        if (info.size > 1024 * 1024) continue;
        const buffer = await readFile(full);
        if (buffer.includes(0)) continue;
        store.addArtifact(execution.id, 'file', rel, buffer);
      } catch { /* file vanished during run */ }
    }
    // Keep the Pi session log as a plain file in the workspace too, so its
    // path can be handed to other tools for inspection. Written after the
    // walk above so it is not duplicated as a file artifact. The database
    // artifact stays authoritative; this write is best-effort.
    try {
      await writeFile(path.join(workspaceDir, 'transcript.jsonl'), (result.transcriptLines ?? []).join('\n'));
    } catch { /* workspace unavailable */ }
    return { status, durationMs };
  }

  // Latest-slot statuses that a retry action reruns: every slot that did
  // not succeed, including interrupted/cancelled slots left behind when a
  // job stopped and slots that never started. Planned slots are reused
  // as-is (their row is already the scheduled attempt); every other
  // status gets a new attempt record. The automatic pass uses the same
  // set minus planned, so a resume-confirm kickstart of a waiting stopped
  // job reruns interrupted/cancelled slots too, not only failed ones.
  const MANUAL_RETRY_STATUSES = new Set(['failed', 'timed_out', 'aborted', 'cancelled', 'interrupted', 'planned']);
  const RETRYABLE_STATUSES = new Set(['failed', 'timed_out', 'aborted', 'cancelled', 'interrupted']);
  const TERMINAL_JOB_STATUSES = new Set(['completed', 'partly_completed', 'cancelled', 'interrupted']);

  function createRetryAttempts(jobId, trigger, statuses) {
    const retryable = store.slotLatest(jobId).filter((e) => statuses.has(e.status));
    if (retryable.length === 0) return 0;
    const rows = retryable.map((e) => {
      const attempt = (e.attempt ?? 1) + 1;
      return {
        id: executionIdFor(jobId, e.configSnapshotId, e.taskOrdinal, e.iteration, attempt),
        batchId: sha256(`${jobId}:${e.taskOrdinal}:${e.configSnapshotId}:${attempt}`),
        taskOrdinal: e.taskOrdinal, problemId: e.problemId,
        configSnapshotId: e.configSnapshotId, iteration: e.iteration,
        attempt, inputSha256: e.inputSha256,
      };
    });
    store.addRetryAttempts(jobId, rows, trigger);
    return rows.length;
  }

  async function runPlannedBatches(jobId, job) {
    const itemsByOrdinal = new Map(job.taskSetSnapshot.items.map((i) => [i.ordinal, i]));
    const configById = new Map(job.configSnapshots.map((c) => [c.snapshotId, c]));
    const configIndex = new Map(job.configSnapshots.map((c, i) => [c.snapshotId, i]));
    const { timeLimitS, stallTimeoutS } = commonLimits(job.configSnapshots);
    const budget = { timeoutMs: timeLimitS * 1000, stallTimeoutMs: stallTimeoutS * 1000 };
    // Rotate a full round, then filter to the slots still planned. Retrying
    // or resuming an incomplete job cannot reorder the remaining slots.
    const n = configIndex.size;
    const position = e => (configIndex.get(e.configSnapshotId) - (e.taskOrdinal + e.iteration - 2) % n + n) % n;
    const ordered = store.plannedExecutions(jobId).sort((a, b) =>
      a.taskOrdinal - b.taskOrdinal || a.iteration - b.iteration || position(a) - position(b));
    for (const execution of ordered) {
      const fresh = store.getJob(jobId);
      if (TERMINAL_JOB_STATUSES.has(fresh.status) || fresh.cancelRequested) return true;
      const { taskOrdinal, configSnapshotId, iteration, attempt } = execution;
      store.addEvent('job', jobId, 'batch_claimed', { taskOrdinal, configSnapshotId, iteration, attempt });
      store.addEvent('execution', execution.id, 'timeout_applied', budget);
      let last = Date.now(), delayed = false;
      const tick = () => {
        const now = Date.now();
        delayed ||= now - last > 2000;
        last = now;
      };
      const timer = mac && setInterval(tick, 500);
      try {
        await runExecution(fresh, execution, configById.get(configSnapshotId), itemsByOrdinal.get(taskOrdinal), budget);
      } finally {
        if (timer) clearInterval(timer);
        tick();
        // A delayed tick only triggers lookup. Only pmset can exclude a run.
        if (mac && delayed) await refreshSleep();
      }
    }
    return store.getJob(jobId)?.cancelRequested ?? false;
  }

  async function runJob(jobId) {
    let job = store.getJob(jobId);
    if (!job) return;
    const isManualRetry = manualRetryJobs.delete(jobId) || store.db.prepare(
      "SELECT json_extract(payload,'$.trigger') AS source FROM events WHERE entity_type='job' AND entity_id=? AND type='retry_scheduled' ORDER BY id DESC LIMIT 1"
    ).get(jobId)?.source === 'equalize_sleep';
    store.updateJobStatus(jobId, 'running', { startedAt: job.startedAt ?? nowIso() });
    job = store.getJob(jobId);

    let cancelled = await runPlannedBatches(jobId, job);
    job = store.getJob(jobId);
    if (TERMINAL_JOB_STATUSES.has(job.status)) return;
    if (!cancelled && !isManualRetry) {
      // One automatic retry pass at the very end for not-succeeded slots:
      // the batch continues past failures, then those slots get one more
      // attempt inside the same job before it is finalized.
      const retried = createRetryAttempts(jobId, 'automatic', RETRYABLE_STATUSES);
      if (retried > 0) cancelled = await runPlannedBatches(jobId, store.getJob(jobId));
      job = store.getJob(jobId);
      if (TERMINAL_JOB_STATUSES.has(job.status)) return;
    }
    if (cancelled || job.cancelRequested) {
      store.cancelPlannedExecutions(jobId);
      store.updateJobStatus(jobId, 'cancelled', { endedAt: nowIso() });
      store.addEvent('job', jobId, 'job_terminal', { status: 'cancelled' });
      return;
    }
    const succeeded = store.slotLatest(jobId).filter((e) => e.status === 'succeeded').length;
    const status = succeeded === job.plannedCount && job.plannedCount > 0 ? 'completed' : 'partly_completed';
    store.updateJobStatus(jobId, status, { endedAt: nowIso() });
    store.addEvent('job', jobId, 'job_terminal', { status });
  }

  async function wake() {
    if (scheduling) return;
    scheduling = true;
    let release;
    try {
      for (;;) {
        const next = store.nextWaitingJob();
        if (!next) break;
        try {
          if (mac) release ??= keepAwake(message => {
            console.warn('Idle sleep protection unavailable', message);
            store.addEvent('job', next.id, 'power_warning', { message });
          });
          await runJob(next.id);
        } catch (err) {
          // A job-level failure must not stop the scheduler loop.
          const job = store.getJob(next.id);
          if (job && (job.status === 'running' || job.status === 'cancelling')) {
            store.updateJobStatus(next.id, 'partly_completed', { endedAt: nowIso() });
            store.addEvent('job', next.id, 'job_terminal', { status: 'partly_completed', error: String(err?.message ?? err) });
          }
        }
      }
    } finally {
      release?.();
      scheduling = false;
    }
  }

  // True when the preset would capture the same skill/extension/package
  // content as the given snapshot. URL refs are resolved to their current
  // commit with ls-remote (no clone); any failure reads as changed.
  async function remoteCommit(repoUrl, ref) {
    const { stdout } = await execFileAsync('git', ['ls-remote', repoUrl, ref], { timeout: 30000 });
    const line = String(stdout).split('\n').find(Boolean);
    return line ? line.split(/\s+/)[0].toLowerCase() : null;
  }

  async function presetVersionUnchanged(preset, snapshot) {
    if (!preset || !snapshot) return false;
    if (snapshot.provider !== preset.provider || snapshot.modelId !== preset.modelId) return false;
    if (Boolean(snapshot.noExtensions) !== Boolean(preset.noExtensions)) return false;
    if (Boolean(snapshot.noBuiltinTools) !== Boolean(preset.noBuiltinTools)) return false;
    if (Boolean(snapshot.includeContextFiles) !== Boolean(preset.includeContextFiles)) return false;
    const giUrl = preset.globalInstructionsUrl || '';
    if (!giUrl) {
      if (snapshot.globalInstructions) return false;
    } else {
      const parsed = parseGlobalInstructionsUrl(giUrl);
      const snap = snapshot.globalInstructions;
      if (!parsed || !snap || snap.url !== giUrl) return false;
      try {
        if (parsed.ref && /^[a-f0-9]{40}$/i.test(parsed.ref)) {
          if (String(snap.commit).toLowerCase() !== parsed.ref.toLowerCase()) return false;
        } else if (parsed.ref) {
          const commit = await remoteCommit(parsed.repoUrl, parsed.ref);
          if (!commit || commit !== String(snap.commit).toLowerCase()) return false;
        } else {
          const content = await readFile(path.join(parsed.repoUrl, parsed.filePath), 'utf8');
          if (sha256(content) !== snap.sha256) return false;
        }
      } catch {
        return false;
      }
    }
    try {
      const currentExt = await captureExtensionBundle(settings, preset.extensionPaths ?? []);
      const snapExt = new Map((snapshot.extensions ?? []).map((f) => [f.path, f.sha256]));
      for (const f of currentExt) {
        if (snapExt.get(f.path) !== f.sha256) return false;
      }
    } catch {
      return false;
    }
    for (const givenRaw of preset.skillPaths ?? []) {
      const given = String(givenRaw);
      const url = parseSkillUrl(given);
      if (url) {
        let expected = null;
        try {
          expected = /^[a-f0-9]{40}$/i.test(url.ref) ? url.ref.toLowerCase() : await remoteCommit(url.repoUrl, url.ref);
        } catch { expected = null; }
        if (!expected) return false;
        const rev = (snapshot.revisions ?? []).find((r) => r.source === url.repoUrl.slice(0, -4) && r.path === url.folderPath);
        if (!rev || String(rev.commit).toLowerCase() !== expected) return false;
      } else {
        try {
          const dir = resolveSkillPath(settings, given);
          const snapSkills = new Map((snapshot.skills ?? []).map((f) => [f.path, f.sha256]));
          for (const rel of await walkFiles(dir)) {
            const absolute = path.join(dir, rel);
            const info = await stat(absolute);
            if (info.size > 1024 * 1024) return false;
            const digest = sha256(await readFile(absolute));
            if (snapSkills.get(`${given}/${rel}`) !== digest && snapSkills.get(rel) !== digest) return false;
          }
        } catch {
          return false;
        }
      }
    }
    for (const pkg of preset.packages ?? []) {
      const source = validatePackageSource(pkg.source ?? pkg);
      let expected = null;
      try {
        expected = (typeof pkg === 'object' && pkg.commit ? String(pkg.commit) : null)
          ?? await remoteCommit(source, 'HEAD');
      } catch { expected = null; }
      if (!expected) return false;
      const resolved = (snapshot.packagesResolved ?? []).find((p) => p.source === source);
      if (!resolved || String(resolved.commit).toLowerCase() !== expected.toLowerCase()) return false;
    }
    return true;
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  const loopbackHosts = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
  app.use((req, res, next) => {
    const rawHost = String(req.headers.host ?? '');
    const hostname = rawHost.startsWith('[') ? rawHost.slice(0, rawHost.indexOf(']') + 1) : rawHost.split(':')[0];
    if (!loopbackHosts.has(hostname)) {
      return res.status(403).json({ error: 'Host header not allowed' });
    }
    const origin = req.headers.origin;
    if (origin && req.method !== 'GET' && req.method !== 'HEAD') {
      try {
        const originHost = new URL(origin).hostname;
        if (!loopbackHosts.has(originHost)) return res.status(403).json({ error: 'Origin not allowed' });
      } catch {
        return res.status(403).json({ error: 'Origin not allowed' });
      }
    }
    next();
  });

  const wrap = (fn) => (req, res, next) => { Promise.resolve(fn(req, res, next)).catch(next); };

  app.get('/api/health', wrap(async (req, res) => {
    let piVersion = null;
    try { piVersion = await runner.version(); } catch { piVersion = null; }
    res.json({ ok: true, corpus: corpus.status(), piVersion, ...store.countsTotals() });
  }));

  app.get('/api/corpus/status', (req, res) => res.json(corpus.status()));
  app.get('/api/corpus/facets', (req, res) => {
    if (!corpus.available) return res.status(503).json({ error: corpus.error });
    res.json(library.facets());
  });
  app.get('/api/corpus/problems', wrap(async (req, res) => {
    if (!corpus.available) return res.status(503).json({ error: corpus.error });
    const limit = parseLimit(req);
    const offset = Number(req.query.offset ?? 0);
    if (!Number.isInteger(offset) || offset < 0) throw httpError(400, 'offset must be a nonnegative integer');
    res.json(library.search({
      q: String(req.query.q ?? ''), difficulty: String(req.query.difficulty ?? ''),
      topic: String(req.query.topic ?? ''), limit, offset,
    }));
  }));
  app.get('/api/corpus/problems/:problemId', (req, res) => {
    if (!corpus.available && !catalog.has(req.params.problemId)) return res.status(503).json({ error: corpus.error });
    const problem = getProblem(req.params.problemId);
    if (!problem) return res.status(404).json({ error: `unknown problem: ${req.params.problemId}` });
    res.json({
      problemId: problem.problem_id, frontendId: problem.frontend_id, slug: problem.problem_slug,
      title: problem.title, difficulty: problem.difficulty, topics: problem.topics ?? [],
      text: formatTaskText(problem),
      ...(catalog.has(req.params.problemId) ? { category: problem.category, followUps: problem.turns, workspace: problem.workspace } : {}),
    });
  });

  function validateProblemIds(problemIds) {
    if (!Array.isArray(problemIds)) throw httpError(400, 'problemIds must be an array');
    if (new Set(problemIds).size !== problemIds.length) throw httpError(400, 'duplicate problem in task set');
    if (!corpus.available && problemIds.some(id => !catalog.has(id))) throw httpError(503, `corpus unavailable: ${corpus.error}`);
    for (const problemId of problemIds) {
      if (!getProblem(problemId)) throw httpError(400, `unknown problem: ${problemId}`);
    }
  }

  app.get('/api/task-sets', (req, res) => {
    const items = store.listTaskSets().map(set => {
      if (!set.problemIds.length || !set.problemIds.every(id => catalog.has(id))) return set;
      const tasks = set.problemIds.map(id => catalog.get(id));
      return { ...set, development: {
        levels: difficulties.map(level => tasks.filter(task => task.difficulty === level).length),
        multiTurn: tasks.filter(task => task.turns.length).length,
      } };
    });
    res.json({ items });
  });
  app.post('/api/task-sets', wrap(async (req, res) => {
    requireFields(req.body, ['name']);
    validateProblemIds(req.body.problemIds ?? []);
    const created = store.createTaskSet({
      name: String(req.body.name), description: String(req.body.description ?? ''),
      problemIds: req.body.problemIds ?? [],
    });
    res.status(201).json(created);
  }));
  app.post('/api/task-sets/generate', wrap(async (req, res) => {
    if (!corpus.available) return res.status(503).json({ error: corpus.error });
    const count = Number(req.body.count);
    if (!Number.isInteger(count) || count < 1) throw httpError(400, 'count must be a positive integer');
    const { perTopic = false, balanced = false } = req.body;
    const difficulty = String(req.body.difficulty ?? '');
    const topic = String(req.body.topic ?? '');
    if (typeof perTopic !== 'boolean') throw httpError(400, 'perTopic must be a boolean');
    if (typeof balanced !== 'boolean') throw httpError(400, 'balanced must be a boolean');
    if (balanced && difficulty) throw httpError(400, 'balanced sampling requires difficulty: All');
    if (perTopic && topic) throw httpError(400, 'perTopic requires all topics');
    if (perTopic && difficulty && !difficulties.includes(difficulty)) throw httpError(400, 'unknown difficulty');
    const pool = topic && [...catalog.values()].some(task => task.topics.includes(topic)) ? library : corpus;
    const shuffled = pool.search({ difficulty, topic, limit: pool.problems.size }).items;
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    if (perTopic) {
      const topics = corpus.facets().topics;
      const levels = difficulty ? [difficulty] : difficulties;
      if (!topics.length) throw httpError(400, 'no topics available');
      if (!Number.isSafeInteger(count * topics.length * levels.length)) throw httpError(400, 'count is too large');
      const draft = sampleTopics(shuffled, topics, levels, count);
      const titles = Object.fromEntries(draft.problemIds.map(id => [id, corpus.get(id).title]));
      return res.json({ ...draft, titles });
    }
    if (balanced) {
      const draft = sampleBalanced(shuffled, difficulties, count);
      return res.json({ ...draft, matched: shuffled.length, requested: count, satisfied: shuffled.length >= count });
    }
    const picked = shuffled.slice(0, count).map(p => p.problemId);
    res.json({ problemIds: picked, matched: shuffled.length, requested: count, satisfied: shuffled.length >= count });
  }));
  app.get('/api/task-sets/:id', (req, res) => {
    const set = store.getTaskSet(req.params.id);
    if (!set) return res.status(404).json({ error: `unknown task set: ${req.params.id}` });
    res.json({
      ...set,
      problems: set.problemIds.map(problemId => {
        const task = getProblem(problemId);
        return { problemId, title: task?.title ?? null, difficulty: task?.difficulty, category: task?.category };
      }),
    });
  });
  app.patch('/api/task-sets/:id', wrap(async (req, res) => {
    if (!store.getTaskSet(req.params.id)) return res.status(404).json({ error: `unknown task set: ${req.params.id}` });
    if (req.body.problemIds !== undefined) validateProblemIds(req.body.problemIds);
    res.json(store.updateTaskSet(req.params.id, {
      name: req.body.name !== undefined ? String(req.body.name) : undefined,
      description: req.body.description !== undefined ? String(req.body.description) : undefined,
      problemIds: req.body.problemIds,
    }));
  }));
  app.post('/api/task-sets/:id/duplicate', (req, res) => {
    const copy = store.duplicateTaskSet(req.params.id);
    if (!copy) return res.status(404).json({ error: `unknown task set: ${req.params.id}` });
    res.status(201).json(copy);
  });
  app.delete('/api/task-sets/:id', (req, res) => {
    if (!store.getTaskSet(req.params.id)) return res.status(404).json({ error: `unknown task set: ${req.params.id}` });
    store.deleteTaskSet(req.params.id);
    res.status(204).end();
  });

  function normalizePackages(raw) {
    if (!Array.isArray(raw)) throw httpError(400, 'packages must be an array');
    return raw.map((entry) => ({ source: validatePackageSource(typeof entry === 'string' ? entry : entry?.source ?? '') }));
  }

  async function validatePresetBody(body, { partial = false } = {}) {
    if (!partial) requireFields(body, ['name', 'provider', 'modelId']);
    if (body.extensionPaths !== undefined) {
      if (!Array.isArray(body.extensionPaths)) throw httpError(400, 'extensionPaths must be an array');
      for (const given of body.extensionPaths) resolveExtensionPath(settings, String(given));
    }
    if (body.skillPaths !== undefined) {
      if (!Array.isArray(body.skillPaths)) throw httpError(400, 'skillPaths must be an array');
      await validateSkillPaths(settings, body.skillPaths);
    }
    if (body.packages !== undefined) normalizePackages(body.packages);
    if (body.globalInstructionsUrl !== undefined) sanitizeGlobalInstructionsUrl(body.globalInstructionsUrl);
  }

  function selectedDefinitions(body) {
    const ids = body.libraryIds;
    if (ids === undefined) return undefined;
    const available = new Set(store.listDefinitions().map(d => d.id));
    if (!Array.isArray(ids) || new Set(ids).size !== ids.length || ids.some(id => !available.has(id))) {
      throw httpError(400, 'Select distinct configurations from the library.');
    }
    return ids;
  }

  app.get('/api/configurations', (req, res) => res.json({ items: store.listDefinitions() }));
  const saveConfiguration = wrap(async (req, res) => {
    const current = store.listDefinitions().find(d => d.id === req.params.id);
    if (req.params.id && !current) throw httpError(404, 'Unknown configuration');
    const body = req.body;
    requireFields(body, ['name']);
    if (!String(body.name).trim()) throw httpError(400, 'A configuration name is required.');
    await validatePresetBody(body, { partial: true });
    const definition = {
      name: String(body.name).trim(), packages: normalizePackages(body.packages ?? []),
      skillPaths: (body.skillPaths ?? []).map(String), extensionPaths: (body.extensionPaths ?? []).map(String),
      noExtensions: Boolean(body.noExtensions), noBuiltinTools: Boolean(body.noBuiltinTools),
      includeContextFiles: Boolean(body.includeContextFiles),
      globalInstructionsUrl: sanitizeGlobalInstructionsUrl(body.globalInstructionsUrl),
    };
    const id = current?.id ?? newId();
    store.transaction(() => store.saveDefinition(id, definition));
    res.status(current ? 200 : 201).json({ id, ...definition });
  });
  app.post('/api/configurations', saveConfiguration);
  app.put('/api/configurations/:id', saveConfiguration);
  app.delete('/api/configurations/:id', wrap(async (req, res) => {
    const id = req.params.id;
    if (store.db.prepare('SELECT 1 FROM configuration_links WHERE library_id = ? AND active = 1').get(id)) {
      throw httpError(409, 'Remove this configuration from its groups first.');
    }
    store.transaction(() => {
      store.db.prepare('DELETE FROM presets WHERE id IN (SELECT preset_id FROM configuration_links WHERE library_id = ?)').run(id);
      if (!store.db.prepare('DELETE FROM configuration_library WHERE id = ?').run(id).changes) throw httpError(404, 'Unknown configuration');
    });
    res.status(204).end();
  }));

  app.get('/api/presets', (req, res) => res.json({ items: store.listPresets() }));
  app.get('/api/configuration-groups', (req, res) => res.json({ items: store.listGroups() }));
  app.post('/api/configuration-groups', wrap(async (req, res) => {
    requireFields(req.body, ['name']);
    res.status(201).json(store.transaction(() => store.createGroup({
      libraryIds: selectedDefinitions(req.body),
      name: String(req.body.name),
      description: req.body.description !== undefined ? String(req.body.description) : '',
      provider: req.body.provider !== undefined ? String(req.body.provider) : '',
      modelId: req.body.modelId !== undefined ? String(req.body.modelId) : '',
    })));
  }));
  app.patch('/api/configuration-groups/:id', wrap(async (req, res) => {
    if (!store.getGroup(req.params.id)) throw httpError(404, `unknown configuration group: ${req.params.id}`);
    res.json(store.updateGroup(req.params.id, {
      libraryIds: selectedDefinitions(req.body),
      name: req.body.name !== undefined ? String(req.body.name) : undefined,
      description: req.body.description !== undefined ? String(req.body.description) : undefined,
      provider: req.body.provider !== undefined ? String(req.body.provider) : undefined,
      modelId: req.body.modelId !== undefined ? String(req.body.modelId) : undefined,
    }));
  }));
  app.delete('/api/configuration-groups/:id', wrap(async (req, res) => {
    if (!store.deleteGroup(req.params.id)) throw httpError(404, `unknown configuration group: ${req.params.id}`);
    res.status(204).send();
  }));

  app.post('/api/presets', wrap(async (req, res) => {
    // Provider/model are chosen on the group; presets in a group inherit
    // them, so they are only required for presets without a group.
    requireFields(req.body, ['name']);
    await validatePresetBody(req.body, { partial: Boolean(req.body.groupId) });
    if (req.body.groupId && !store.getGroup(String(req.body.groupId))) {
      throw httpError(400, `unknown configuration group: ${req.body.groupId}`);
    }
    res.status(201).json(store.createPreset({
      name: String(req.body.name),
      provider: req.body.provider !== undefined ? String(req.body.provider) : undefined,
      modelId: req.body.modelId !== undefined ? String(req.body.modelId) : undefined,
      noExtensions: Boolean(req.body.noExtensions), noBuiltinTools: Boolean(req.body.noBuiltinTools),
      extensionPaths: (req.body.extensionPaths ?? []).map(String),
      packages: req.body.packages !== undefined ? normalizePackages(req.body.packages) : [],
      skillPaths: (req.body.skillPaths ?? []).map(String),
      includeContextFiles: Boolean(req.body.includeContextFiles),
      globalInstructionsUrl: sanitizeGlobalInstructionsUrl(req.body.globalInstructionsUrl),
      groupId: req.body.groupId ? String(req.body.groupId) : undefined,
    }));
  }));
  app.patch('/api/presets/:id', wrap(async (req, res) => {
    if (!store.getPreset(req.params.id)) return res.status(404).json({ error: `unknown preset: ${req.params.id}` });
    await validatePresetBody(req.body, { partial: true });
    if (req.body.groupId && !store.getGroup(String(req.body.groupId))) {
      throw httpError(400, `unknown configuration group: ${req.body.groupId}`);
    }
    res.json(store.editScopedPreset(req.params.id, {
      name: req.body.name !== undefined ? String(req.body.name) : undefined,
      provider: req.body.provider !== undefined ? String(req.body.provider) : undefined,
      modelId: req.body.modelId !== undefined ? String(req.body.modelId) : undefined,
      noExtensions: req.body.noExtensions !== undefined ? Boolean(req.body.noExtensions) : undefined,
      noBuiltinTools: req.body.noBuiltinTools !== undefined ? Boolean(req.body.noBuiltinTools) : undefined,
      extensionPaths: req.body.extensionPaths !== undefined ? req.body.extensionPaths.map(String) : undefined,
      packages: req.body.packages !== undefined ? normalizePackages(req.body.packages) : undefined,
      skillPaths: req.body.skillPaths !== undefined ? req.body.skillPaths.map(String) : undefined,
      includeContextFiles: req.body.includeContextFiles !== undefined ? Boolean(req.body.includeContextFiles) : undefined,
      globalInstructionsUrl: req.body.globalInstructionsUrl !== undefined ? sanitizeGlobalInstructionsUrl(req.body.globalInstructionsUrl) : undefined,
      groupId: req.body.groupId ? String(req.body.groupId) : undefined,
    }));
  }));
  app.delete('/api/presets/:id', (req, res) => {
    if (!store.getPreset(req.params.id)) return res.status(404).json({ error: `unknown preset: ${req.params.id}` });
    store.deletePreset(req.params.id);
    res.status(204).end();
  });

  app.get('/api/models', wrap(async (req, res) => {
    try {
      const models = await runner.listModels();
      res.json({ items: models });
    } catch (err) {
      res.status(503).json({ error: `Pi runtime unavailable: ${err.message}` });
    }
  }));

  // Models already measured in a group, most tested first. New run
  // defaults to the top entry that Pi currently offers.
  app.get('/api/results/group-models', wrap(async (req, res) => {
    const groupId = String(req.query.groupId ?? '');
    const taskSetId = req.query.taskSetId ? String(req.query.taskSetId) : null;
    if (!groupId) throw httpError(400, 'groupId is required');
    const group = store.getGroup(groupId);
    if (!group) throw httpError(404, `unknown configuration group: ${groupId}`);
    const memberIds = new Set(group.members.map((m) => m.id));
    const byModel = new Map();
    const jobs = partitionArchivedJobs(store.jobsForResults()).visible
      .filter((j) => TERMINAL_JOB_STATUSES.has(j.status) && (!taskSetId || j.taskSetId === taskSetId));
    for (const job of jobs) {
      const snapshots = new Map((job.configSnapshots ?? [])
        .filter((c) => memberIds.has(c.presetId)).map((c) => [c.snapshotId, c]));
      if (!snapshots.size) continue;
      for (const e of job.executions ?? []) {
        if (e.status !== 'succeeded') continue;
        const c = snapshots.get(e.configSnapshotId);
        if (!c) continue;
        const key = `${c.provider ?? ''}::${c.modelId ?? ''}`;
        const entry = byModel.get(key)
          ?? { provider: c.provider ?? '', modelId: c.modelId ?? '', executions: 0, jobIds: new Set(), latest: '' };
        entry.executions += 1;
        entry.jobIds.add(job.id);
        if (job.createdAt > entry.latest) entry.latest = job.createdAt;
        byModel.set(key, entry);
      }
    }
    const items = [...byModel.values()]
      .map(({ provider, modelId, executions, jobIds, latest }) => ({ provider, modelId, executions, jobCount: jobIds.size, latest }))
      .sort((a, b) => b.executions - a.executions || b.latest.localeCompare(a.latest));
    res.json({ items });
  }));

  app.get('/api/jobs/preview', wrap(async (req, res) => {
    const taskSetId = String(req.query.taskSetId ?? '');
    let presetIds = String(req.query.presetIds ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (req.query.groupId) {
      const group = store.getGroup(String(req.query.groupId));
      if (!group) throw httpError(400, `unknown configuration group: ${req.query.groupId}`);
      presetIds = group.members.map((m) => m.id);
    }
    const iterations = Number(req.query.iterations ?? 0);
    const taskSet = store.getTaskSet(taskSetId);
    if (!taskSet) throw httpError(404, `unknown task set: ${taskSetId}`);
    if (!Number.isInteger(iterations) || iterations < 1) throw httpError(400, 'iterations must be a positive integer');
    res.json({
      problems: taskSet.problemIds.length,
      configurations: presetIds.length,
      iterations,
      planned: taskSet.problemIds.length * presetIds.length * iterations,
    });
  }));

  // Per-configuration coverage of one task set plus a same-version check,
  // so New run can recommend excluding configurations that already ran
  // this set with unchanged skill/extension content.
  app.get('/api/run-recommendations', wrap(async (req, res) => {
    const taskSetId = String(req.query.taskSetId ?? '');
    const groupId = String(req.query.groupId ?? '');
    const iterations = Number.parseInt(String(req.query.iterations ?? ''), 10);
    // Coverage is per model: measurements under another model do not
    // count toward this run's basis, so optionally filter to one model.
    const modelProvider = String(req.query.provider ?? '');
    const modelId = String(req.query.modelId ?? '');
    const group = groupId ? store.getGroup(groupId) : null;
    if (!taskSetId || !group) return res.json({ items: [] });
    const presets = (group.members ?? [])
      .map((m) => store.getPreset(m.id))
      .filter((p) => p);
    let jobs = partitionArchivedJobs(store.jobsForResults()).visible
      .filter((j) => TERMINAL_JOB_STATUSES.has(j.status) && j.taskSetSnapshot?.taskSetId === taskSetId);
    if (modelProvider || modelId) {
      jobs = jobs.map((j) => ({
        ...j,
        configSnapshots: (j.configSnapshots ?? []).filter((c) =>
          (!modelProvider || c.provider === modelProvider) && (!modelId || c.modelId === modelId)),
      }));
    }
    const coverage = presetCoverage(jobs, taskSetId, Number.isSafeInteger(iterations) && iterations > 0 ? iterations : 0);
    const items = [];
    for (const preset of presets) {
      const cov = coverage.get(preset.id);
      const unchanged = cov?.latestSnapshot ? await presetVersionUnchanged(preset, cov.latestSnapshot) : false;
      // Coverage counts measurements of the preset's current content. When
      // a skill/package source has moved since the latest snapshot, that
      // content has no measurements yet: report 0%, not the old version's.
      let upstreamNewer = false;
      if (cov?.latestSnapshot) {
        const current = await currentSourceCommits(preset);
        if (current.size) {
          const snap = cov.latestSnapshot;
          const measured = [
            ...(snap.revisions ?? []).filter((r) => r.commit).map((r) => ({ source: r.source, commit: String(r.commit) })),
            ...(snap.packagesResolved ?? []).filter((p) => p.commit).map((p) => ({ source: p.source, commit: String(p.commit) })),
            ...(snap.globalInstructions?.commit ? [{ source: snap.globalInstructions.source, commit: String(snap.globalInstructions.commit) }] : []),
          ];
          upstreamNewer = newerSources(current, measured).length > 0;
        }
      }
      items.push({
        presetId: preset.id, name: preset.name,
        coverage: upstreamNewer ? 0 : cov?.coverage ?? 0,
        coveredSlots: upstreamNewer ? 0 : cov?.coveredSlots ?? 0,
        totalSlots: cov?.totalSlots ?? 0,
        unchanged, upstreamNewer, latestJobCreatedAt: cov?.latestJobCreatedAt ?? null, recommendExclude: false,
      });
    }
    const maxCoverage = Math.max(0, ...items.map((i) => i.coverage));
    for (const item of items) {
      item.recommendExclude = item.name !== 'Plain Pi (reference)'
        && item.unchanged && item.coverage >= 0.8 && item.coverage >= maxCoverage - 0.1;
    }
    res.json({ items });
  }));

  app.post('/api/jobs', wrap(async (req, res) => {
    if (req.body.groupId && req.body.presetIds) throw httpError(400, 'pass either groupId or presetIds, not both');
    if (!req.body.groupId) requireFields(req.body, ['taskSetId', 'presetIds', 'iterations']);
    else requireFields(req.body, ['taskSetId', 'iterations']);
    let presetIds = req.body.presetIds;
    if (req.body.groupId) {
      const group = store.getGroup(String(req.body.groupId));
      if (!group) throw httpError(400, `unknown configuration group: ${req.body.groupId}`);
      if (group.members.length === 0) throw httpError(400, 'configuration group has no configurations');
      presetIds = group.members.map((m) => m.id);
    }
    const { job, executions } = await prepareFreshJob({
      taskSetId: String(req.body.taskSetId),
      presetIds,
      iterations: Number(req.body.iterations),
      provider: req.body.provider ? String(req.body.provider) : undefined,
      modelId: req.body.modelId ? String(req.body.modelId) : undefined,
    });
    store.createJob(job, executions);
    res.status(201).json(jobSummary(store.getJob(job.id)));
    wake();
  }));

  app.get('/api/jobs', wrap(async (req, res) => {
    const limit = parseLimit(req);
    const cursor = parseCursor(req, ['createdAt', 'id']);
    const state = req.query.state ? String(req.query.state) : null;
    if (state && !['active', 'finished'].includes(state)) throw httpError(400, 'state must be active or finished');
    const status = req.query.status ? String(req.query.status) : null;
    if (status && !JOB_STATUSES.includes(status)) throw httpError(400, `unknown status: ${status}`);
    const { items, nextCursor } = store.listJobs({
      state, status,
      taskSetId: req.query.taskSetId ? String(req.query.taskSetId) : null,
      configurationId: req.query.configurationId ? String(req.query.configurationId) : null,
      limit, cursor,
    });
    res.json({ items: items.map(jobSummary), nextCursor });
  }));

  function getJobOr404(id) {
    const job = store.getJob(id);
    if (!job) throw httpError(404, `unknown job: ${id}`);
    return job;
  }

  app.get('/api/jobs/:id/comparison', (req, res) => {
    const job = store.getJob(req.params.id);
    if (!job) return res.status(404).json({ error: `unknown job: ${req.params.id}` });
    job.executions = store.allExecutionsByJob(job.id);
    // Skill versions are numbered globally (first appearance over finished
    // visible jobs, plus this job when it is not finished yet), matching
    // the execution page — never within this job alone.
    const allVisible = partitionArchivedJobs(store.jobsForResults()).visible;
    const orderPool = allVisible.some((j) => j.id === job.id)
      ? allVisible.map((j) => (j.id === job.id ? job : j)) : [...allVisible, job];
    const result = compareJob(job, skillVersionOrder(orderPool), instructionVersionOrder(orderPool));
    if (!TERMINAL_JOB_STATUSES.has(job.status)) {
      // Preview only: where this run is headed in the group's final
      // side-by-side comparison, with dashed provisional rows.
      const groups = store.listGroups(true);
      const group = groups.find(g => job.configSnapshots.length && job.configSnapshots.every(
        c => g.members.some(m => m.id === c.presetId)));
      result.projection = projectedComparison(orderPool, groups, group?.id ?? null, job.id);
    }
    res.json(result);
  });

  app.get('/api/jobs/:id/status', (req, res) => {
    const job = getJobOr404(req.params.id);
    res.json({ id: job.id, status: job.status });
  });

  // All logs for one run: one folder per execution with its Pi
  // transcript, output text and produced files, plus a manifest.json
  // describing every execution. Intended for inspection outside the
  // tool (for example by another AI session) either as a zip download
  // or as a prepared folder on disk whose path can be copied directly.
  function jobLogEntries(job) {
    const executions = store.allExecutionsByJob(job.id).sort((a, b) => a.taskOrdinal - b.taskOrdinal
      || a.iteration - b.iteration
      || (a.attempt ?? 1) - (b.attempt ?? 1)
      || String(a.configSnapshotId).localeCompare(String(b.configSnapshotId)));
    const entries = [];
    const manifest = [];
    for (const e of executions) {
      const cfg = (job.configSnapshots ?? []).find((c) => c.snapshotId === e.configSnapshotId);
      const slug = String(cfg?.name ?? e.configSnapshotId).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
      const folder = `task-${String(e.taskOrdinal).padStart(2, '0')}-${e.problemId}-${slug}-${String(e.configSnapshotId).slice(0, 8)}-attempt${e.attempt ?? 1}`;
      manifest.push({
        folder,
        executionId: e.id,
        taskOrdinal: e.taskOrdinal,
        problemId: e.problemId,
        configuration: cfg?.name ?? e.configSnapshotId,
        provider: cfg?.provider ?? null,
        modelId: cfg?.modelId ?? null,
        iteration: e.iteration,
        attempt: e.attempt ?? 1,
        status: e.status,
        durationMs: e.durationMs ?? null,
        startedAt: e.startedAt ?? null,
        endedAt: e.endedAt ?? null,
        workspacePath: e.workspacePath ?? null,
        logPath: e.workspacePath ? path.join(e.workspacePath, 'transcript.jsonl') : null,
      });
      for (const a of store.listArtifacts(e.id)) {
        const name = a.kind === 'file' ? `${folder}/files/${a.name}` : `${folder}/${a.name ?? a.kind}`;
        entries.push({ name, data: store.getArtifact(a.id)?.content ?? Buffer.alloc(0) });
      }
    }
    entries.unshift({
      name: 'manifest.json',
      data: Buffer.from(JSON.stringify({
        job: { id: job.id, status: job.status, createdAt: job.createdAt },
        executions: manifest,
      }, null, 2)),
    });
    return entries;
  }

  function jobLogsDir(jobId) {
    return path.join(settings.dataDir, 'logs', jobId);
  }

  // Write the run's log entries as a folder tree under the data
  // directory and return its absolute path. The caller can hand this
  // single path to another tool instead of downloading and unpacking.
  function materializeJobLogs(job) {
    const dir = jobLogsDir(job.id);
    const root = path.resolve(dir);
    for (const { name, data } of jobLogEntries(job)) {
      const target = path.resolve(root, name);
      if (target !== root && !target.startsWith(`${root}${path.sep}`)) continue;
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, data);
    }
    return dir;
  }

  app.get('/api/jobs/:id/logs.zip', (req, res) => {
    const job = store.getJob(req.params.id);
    if (!job) return res.status(404).json({ error: `unknown job: ${req.params.id}` });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="job-${job.id}-logs.zip"`);
    res.send(zipArchive(jobLogEntries(job)));
    return undefined;
  });

  app.get('/api/jobs/:id/logs-path', wrap(async (req, res) => {
    const job = store.getJob(req.params.id);
    if (!job) throw httpError(404, `unknown job: ${req.params.id}`);
    const dir = materializeJobLogs(job);
    res.json({
      path: dir,
      manifestPath: path.join(dir, 'manifest.json'),
      executionCount: store.allExecutionsByJob(job.id).length,
    });
  }));

  app.get('/api/jobs/:id', wrap(async (req, res) => {
    const job = getJobOr404(req.params.id);
    const limit = parseLimit(req, 200);
    const cursor = parseCursor(req, ['ordinal', 'configSnapshotId', 'iteration']);
    const { items, nextCursor } = store.listExecutions(job.id, { limit, cursor });
    const normalization = jobNormalization({ ...job, executions: store.slotLatest(job.id) });
    const droppedIds = new Set(normalization.droppedExecutionIds);
    // Header context: the live group each preset belongs to (for the
    // results link) and the global skill version numbers, so the run page
    // can show at a glance which skill versions are being measured.
    const groupByPreset = new Map(store.listGroups(true)
      .flatMap(g => (g.members ?? []).map(m => [m.id, g])));
    const allVisible = partitionArchivedJobs(store.jobsForResults()).visible;
    const orderPool = allVisible.some((j) => j.id === job.id)
      ? allVisible.map((j) => (j.id === job.id ? job : j)) : [...allVisible, job];
    const versionOrder = skillVersionOrder(orderPool);
    const instructionOrder = instructionVersionOrder(orderPool);
    res.json({
      job: jobSummary(job),
      taskSetSnapshot: job.taskSetSnapshot,
      configurations: job.configSnapshots.map((c) => {
        const group = c.presetId ? groupByPreset.get(c.presetId) : undefined;
        return {
          ...c,
          groupId: group?.id ?? null,
          groupName: group?.name ?? null,
          skillVersions: versionedSkillVersions(c, versionOrder),
          globalInstructionsVersion: c.globalInstructions?.sha256
            ? instructionOrder.get(c.globalInstructions.sha256) ?? null : null,
        };
      }),
      executions: items.map((e) => ({
        ...e,
        lastActivityAt: lastActivityIso(e.id),
        ...(droppedIds.has(e.id) ? { normalizedOut: true } : {}),
      })),
      normalization: { applied: normalization.applied, droppedSlots: normalization.droppedSlots },
      logsPath: jobLogsDir(job.id),
      nextCursor,
    });
  }));

  app.post('/api/jobs/:id/cancel', wrap(async (req, res) => {
    const job = getJobOr404(req.params.id);
    if (['completed', 'partly_completed', 'cancelled', 'interrupted'].includes(job.status)) {
      throw httpError(409, `job already ended: ${job.status}`);
    }
    if (job.status === 'waiting') {
      store.addEvent('job', job.id, 'cancellation_requested', { from: 'waiting' });
      store.cancelPlannedExecutions(job.id);
      store.updateJobStatus(job.id, 'cancelled', { endedAt: nowIso(), cancelRequested: true });
      store.addEvent('job', job.id, 'job_terminal', { status: 'cancelled' });
    } else if (!job.cancelRequested) {
      store.updateJobStatus(job.id, 'cancelling', { cancelRequested: true });
      store.addEvent('job', job.id, 'cancellation_requested', { from: job.status });
      // Abort the in-flight execution so cancellation takes effect now
      // instead of after the current batch (including its remaining
      // iterations) runs to completion or timeout.
      const running = store.allExecutionsByJob(job.id).find((e) => e.status === 'running');
      const controller = running && activeAborts.get(running.id);
      if (controller) controller.abort();
    }
    res.json(jobSummary(store.getJob(job.id)));
  }));

  app.post('/api/jobs/:id/resume-confirm', wrap(async (req, res) => {
    const job = getJobOr404(req.params.id);
    if (job.status !== 'waiting') throw httpError(409, `job is not waiting: ${job.status}`);
    store.updateJobStatus(job.id, 'waiting', { needsReconfirm: false });
    res.json(jobSummary(store.getJob(job.id)));
    wake();
  }));

  // Shared by Continue and Retry failed: planned slots are reused as-is,
  // attempted slots get a new attempt row, then the job runs again.
  function resumeJobSlots(job, slots, trigger = 'manual') {
    const plannedExisting = slots.filter((e) => e.status === 'planned');
    const toCreate = slots.filter((e) => e.status !== 'planned');
    const rows = toCreate.map((e) => {
      const attempt = (e.attempt ?? 1) + 1;
      return {
        id: executionIdFor(job.id, e.configSnapshotId, e.taskOrdinal, e.iteration, attempt),
        batchId: sha256(`${job.id}:${e.taskOrdinal}:${e.configSnapshotId}:${attempt}`),
        taskOrdinal: e.taskOrdinal, problemId: e.problemId,
        configSnapshotId: e.configSnapshotId, iteration: e.iteration,
        attempt, inputSha256: e.inputSha256,
      };
    });
    if (rows.length > 0) store.addRetryAttempts(job.id, rows, trigger);
    else store.addEvent('job', job.id, 'retry_scheduled', { trigger: 'manual', count: 0, existingPlanned: plannedExisting.length });
    store.updateJobStatus(job.id, 'waiting', { cancelRequested: false, needsReconfirm: false, finalized: false, endedAt: null });
    manualRetryJobs.add(job.id);
    wake();
    return rows.length + plannedExisting.length;
  }

  const ACTIVE_JOB_STATUSES = ['waiting', 'running', 'cancelling'];

  // Continue: run the executions that never started on a stopped job.
  app.post('/api/jobs/:id/continue', wrap(async (req, res) => {
    const job = getJobOr404(req.params.id);
    if (job.status === 'waiting' && job.needsReconfirm) {
      store.updateJobStatus(job.id, 'waiting', { needsReconfirm: false });
      wake();
      return res.json({ ...jobSummary(store.getJob(job.id)), continuedCount: 0 });
    }
    if (ACTIVE_JOB_STATUSES.includes(job.status)) {
      throw httpError(409, `job is ${job.status}; it is already continuing`);
    }
    if (job.finalized) throw httpError(409, 'job was completed as-is and cannot be continued');
    const unstarted = store.slotLatest(job.id)
      .filter((e) => e.status === 'planned' || (e.status === 'cancelled' && !e.startedAt));
    if (unstarted.length === 0) throw httpError(409, 'no unstarted executions: use Retry failed for failed attempts');
    const continuedCount = resumeJobSlots(job, unstarted);
    res.json({ ...jobSummary(store.getJob(job.id)), continuedCount });
  }));

  // Complete: store the job as it is, with the status its results earn
  // (completed / partly completed / cancelled). No further actions after.
  app.post('/api/jobs/:id/complete', wrap(async (req, res) => {
    const job = getJobOr404(req.params.id);
    if (ACTIVE_JOB_STATUSES.includes(job.status)) {
      throw httpError(409, `job is ${job.status}; cancel it first to stop it`);
    }
    if (job.finalized) throw httpError(409, 'job is already completed');
    const succeeded = store.slotLatest(job.id).filter((e) => e.status === 'succeeded').length;
    const status = succeeded >= job.plannedCount && job.plannedCount > 0 ? 'completed'
      : succeeded > 0 ? 'partly_completed' : 'cancelled';
    store.updateJobStatus(job.id, status, { finalized: true, needsReconfirm: false, endedAt: job.endedAt ?? nowIso() });
    store.addEvent('job', job.id, 'job_terminal', { status, finalized: true, successful: succeeded, planned: job.plannedCount });
    res.json(jobSummary(store.getJob(job.id)));
  }));

  app.post('/api/jobs/:id/equalize-sleep', wrap(async (req, res) => {
    const job = getJobOr404(req.params.id);
    const ids = req.body?.executionIds;
    if (!Array.isArray(ids) || !ids.length) throw httpError(400, 'Select affected executions');
    const selected = new Set(ids);
    const latest = store.slotLatest(job.id);
    if (ACTIVE_JOB_STATUSES.includes(job.status) || job.finalized || job.archivedAt ||
        latest.some(e => e.status === 'planned' || e.status === 'running')) {
      throw httpError(409, 'Job is unavailable for targeted retries');
    }
    const slots = latest.filter(e => selected.has(e.id) && e.environmentExclusion?.reason === 'system_sleep');
    if (slots.length !== ids.length) throw httpError(409, 'Affected executions changed. Refresh the report.');
    const retriedCount = resumeJobSlots(job, slots, 'equalize_sleep');
    res.json({ id: job.id, retriedCount });
  }));

  app.post('/api/jobs/:id/retry-failed', wrap(async (req, res) => {
    const job = getJobOr404(req.params.id);
    if (ACTIVE_JOB_STATUSES.includes(job.status)) {
      throw httpError(409, `job is ${job.status}; retry is available once it has ended`);
    }
    if (job.finalized) throw httpError(409, 'job was completed as-is and cannot be retried');
    // mode 'failed' retries only attempted slots; default retries every
    // unsuccessful slot, including never-started ones.
    const failedOnly = req.body?.mode === 'failed';
    const needing = store.slotLatest(job.id).filter((e) => MANUAL_RETRY_STATUSES.has(e.status)
      && (!failedOnly || e.status !== 'planned'));
    if (needing.length === 0) {
      throw httpError(409, failedOnly ? 'no failed executions to retry' : 'no executions to retry: every slot has succeeded');
    }
    const retriedCount = resumeJobSlots(job, needing);
    res.json({ ...jobSummary(store.getJob(job.id)), retriedCount });
  }));

  app.post('/api/jobs/:id/replay', wrap(async (req, res) => {
    const source = getJobOr404(req.params.id);
    await validateModelsAvailable(source.configSnapshots);
    const configSnapshots = source.configSnapshots.map((c) => ({ ...c, snapshotId: newId() }));
    const { job, executions } = buildJobRecord({
      taskSetId: source.taskSetId,
      taskSnapshot: source.taskSetSnapshot,
      configSnapshots,
      iterations: source.iterations,
      replayedFromJobId: source.id,
    });
    store.createJob(job, executions);
    res.status(201).json(jobSummary(store.getJob(job.id)));
    wake();
  }));

  app.post('/api/executions/:id/abort', wrap(async (req, res) => {
    const execution = store.getExecution(req.params.id);
    if (!execution) throw httpError(404, `unknown execution: ${req.params.id}`);
    const controller = activeAborts.get(execution.id);
    if (!controller) throw httpError(409, `execution is not running: ${execution.status}`);
    controller.abort();
    res.json({ id: execution.id, status: 'running', abortRequested: true });
  }));

  // Absolute path of the execution's Pi session log on disk. Executions
  // recorded before log files were written at commit time are materialized
  // from the stored transcript artifact on first request.
  function materializeTranscriptPath(execution) {
    const dir = execution?.workspacePath;
    if (!dir) return null;
    const file = path.join(dir, 'transcript.jsonl');
    try {
      if (existsSync(file)) return file;
      if (!existsSync(dir)) return null;
      const artifact = store.listArtifacts(execution.id).find((a) => a.kind === 'transcript');
      if (!artifact) return null;
      const got = store.getArtifact(artifact.id);
      if (!got) return null;
      writeFileSync(file, got.content);
      return file;
    } catch {
      return null;
    }
  }

  app.get('/api/executions/:id', (req, res) => {
    const execution = store.getExecution(req.params.id);
    if (!execution) return res.status(404).json({ error: `unknown execution: ${req.params.id}` });
    const job = store.getJob(execution.jobId);
    const item = job?.taskSetSnapshot.items.find((i) => i.ordinal === execution.taskOrdinal) ?? null;
    const config = job?.configSnapshots.find((c) => c.snapshotId === execution.configSnapshotId) ?? null;
    const allVisible = partitionArchivedJobs(store.jobsForResults()).visible;
    const orderPool = job
      ? (allVisible.some((j) => j.id === job.id) ? allVisible.map((j) => (j.id === job.id ? job : j)) : [...allVisible, job])
      : allVisible;
    const versionOrder = skillVersionOrder(orderPool);
    const instructionOrder = instructionVersionOrder(orderPool);
    const normalizedOut = job
      ? jobNormalization({ ...job, executions: store.slotLatest(job.id) }).droppedExecutionIds.includes(execution.id)
      : false;
    const attempts = job
      ? store.allExecutionsByJob(job.id)
        .filter((e) => e.taskOrdinal === execution.taskOrdinal
          && e.configSnapshotId === execution.configSnapshotId
          && e.iteration === execution.iteration)
        .sort((a, b) => (a.attempt ?? 1) - (b.attempt ?? 1))
        .map((e) => ({ id: e.id, attempt: e.attempt ?? 1, status: e.status }))
      : [];
    res.json({
      execution,
      attempts,
      logPath: materializeTranscriptPath(execution),
      workspacePath: execution.workspacePath ?? null,
      lastActivityAt: lastActivityIso(execution.id),
      normalizedOut,
      task: item,
      configuration: config ? {
        ...config,
        skillVersions: versionedSkillVersions(config, versionOrder),
        globalInstructionsVersion: config.globalInstructions?.sha256
          ? instructionOrder.get(config.globalInstructions.sha256) ?? null : null,
      } : null,
      skillVersions: config ? versionedSkillVersions(config, versionOrder) : [],
      conditionManifest: config?.conditionManifest ?? null,
      artifacts: store.listArtifacts(execution.id),
    });
  });

  app.get('/api/executions/:id/artifacts/:artifactId', (req, res) => {
    const artifact = store.getArtifact(req.params.artifactId);
    if (!artifact || artifact.meta.executionId !== req.params.id) {
      return res.status(404).json({ error: 'unknown artifact' });
    }
    const filename = (artifact.meta.name ?? 'artifact.txt').replace(/["\r\n]/g, '_');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(artifact.content);
  });

  app.get('/api/results/jobs', wrap(async (req, res) => {
    const items = partitionArchivedJobs(store.jobsForResults()).visible
      .filter((job) => ['completed', 'partly_completed', 'cancelled', 'interrupted'].includes(job.status))
      .map((job) => compareJob(job))
      .map((c) => ({
        jobId: c.jobId, createdAt: c.createdAt, status: c.status, taskSetName: c.taskSetName,
        configurations: c.configurations.map((cfg) => ({
          snapshotId: cfg.snapshotId, name: cfg.name, provider: cfg.provider, modelId: cfg.modelId,
          successful: cfg.successful, planned: cfg.planned, medianMs: cfg.duration.median,
          normalizedOut: cfg.normalizedOut ?? 0,
        })),
        comparison: c.comparison,
        normalization: c.normalization ?? { applied: false, droppedSlots: [] },
      }))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    res.json({ items });
  }));

  const plannedLimits = c => ({ ...c.limits, ...commonLimits([c]) });
  const planScope = c => comparisonScope({ ...c, limits: plannedLimits(c) });
  const jobsForPlanning = () => planningJobs(store.jobsForResults(), plannedLimits);

  app.get('/api/results/dashboard', wrap(async (req, res) => {
    const key = req.query.groupId ? String(req.query.groupId) : null;
    const items = dashboardResults(store.jobsForResults(), store.listGroups(true), key,
      (problemId) => getProblem(problemId)?.difficulty ?? null, planScope);
    if (key && !items.length) throw httpError(404, 'Unknown result group');
    res.json({ items });
  }));

  // Top performers per individual task, pooled across all groups.
  app.get('/api/results/tasks', wrap(async (req, res) => {
    res.json({ items: taskResults(store.jobsForResults(), store.listGroups(true)) });
  }));

  // Equalization basis per preset version: the (task, iteration) slots it
  // lacks in each shared task set. POST creates a custom run with only
  // those slots and the version's exact frozen snapshot; no new task set.
  app.get('/api/results/equalize', wrap(async (req, res) => {
    const groupId = String(req.query.groupId ?? '');
    const presetId = String(req.query.presetId ?? '');
    if (!groupId || !presetId) throw httpError(400, 'groupId and presetId are required');
    res.json(equalizationPlan(store.jobsForResults(), store.listGroups(true), groupId, presetId));
  }));

  // Freeze a preset's current setup for a configuration that has no
  // measurements yet, mirroring prepareFreshJob's per-preset capture.
  async function freezeCurrentPreset(presetId) {
    const preset = store.getPreset(presetId);
    if (!preset) throw httpError(404, `unknown preset: ${presetId}`);
    await validateModelsAvailable([preset]);
    let piVersion;
    try { piVersion = await runner.version(); }
    catch (err) { throw httpError(503, `Pi runtime unavailable: ${err.message}`); }
    return capturePreset(preset, piVersion);
  }

  async function createEqualizeJob({ groupId, presetId, versionId, setKey, missing, scope = null }) {
    const source = versionSource(scope ? jobsForPlanning() : store.jobsForResults(), store.listGroups(true), groupId, presetId, versionId, setKey, scope);
    if (!source) throw httpError(404, 'version snapshot not found');
    const snapshot = source.snapshot ?? await freezeCurrentPreset(presetId);
    if (scope && comparisonScope(snapshot) !== scope) throw httpError(409, 'Model or environment changed. Run the current setup with Plain Pi first.');
    await validateModelsAvailable([snapshot]);
    const { job, executions } = buildJobRecord({
      taskSetId: source.taskSetId,
      taskSnapshot: source.taskSetSnapshot,
      configSnapshots: [{ ...snapshot, snapshotId: newId() }],
      iterations: Math.max(...missing.map((s) => s.iteration)),
      slots: missing,
    });
    store.createJob(job, executions);
    wake();
    return jobSummary(store.getJob(job.id));
  }

  app.post('/api/results/equalize', wrap(async (req, res) => {
    requireFields(req.body, ['groupId', 'presetId', 'versionId', 'setKey']);
    const { groupId, presetId, versionId, setKey } = {
      groupId: String(req.body.groupId), presetId: String(req.body.presetId),
      versionId: String(req.body.versionId), setKey: String(req.body.setKey),
    };
    const entry = equalizationPlan(store.jobsForResults(), store.listGroups(true), groupId, presetId).entries
      .find((e) => e.versionId === versionId && e.setKey === setKey);
    if (!entry) throw httpError(404, 'no missing tests for this version in this task set');
    res.status(201).json(await createEqualizeJob({ groupId, presetId, versionId, setKey, missing: entry.missing }));
  }));

  // Group-level equalization: bring each configuration's newest version up
  // to the basis the representatives measured, so it can join the overall
  // comparison instead of entering by coverage or not at all.
  app.get('/api/results/equalize-group', wrap(async (req, res) => {
    const groupId = String(req.query.groupId ?? '');
    if (!groupId) throw httpError(400, 'groupId is required');
    res.json(groupEqualizationPlan(store.jobsForResults(), store.listGroups(true), groupId));
  }));

  app.post('/api/results/equalize-group', wrap(async (req, res) => {
    requireFields(req.body, ['groupId', 'presetId', 'versionId', 'setKey']);
    const { groupId, presetId, versionId, setKey } = {
      groupId: String(req.body.groupId), presetId: String(req.body.presetId),
      versionId: String(req.body.versionId), setKey: String(req.body.setKey),
    };
    const entry = groupEqualizationPlan(store.jobsForResults(), store.listGroups(true), groupId).entries
      .find((e) => e.presetId === presetId && e.versionId === versionId && e.setKey === setKey);
    if (!entry) throw httpError(404, 'no missing tests for this version in this task set');
    res.status(201).json(await createEqualizeJob({ groupId, presetId, versionId, setKey, missing: entry.missing }));
  }));

  // Standardized group equalization: one custom run per task set holding
  // every configuration's newest version with only its missing tests
  // (1 iteration per missing test), each on its exact frozen snapshot.
  app.post('/api/results/equalize-group-all', wrap(async (req, res) => {
    requireFields(req.body, ['groupId', 'setKey']);
    const groupId = String(req.body.groupId);
    const setKey = String(req.body.setKey);
    const groups = store.listGroups(true);
    const jobs = store.jobsForResults();
    const entries = groupEqualizationPlan(jobs, groups, groupId).entries.filter((e) => e.setKey === setKey);
    if (!entries.length) throw httpError(404, 'no missing tests in this task set');
    const configSnapshots = [];
    const slotsByConfig = {};
    let taskSnapshot = null;
    let taskSetId = null;
    for (const entry of entries) {
      const source = versionSource(jobs, groups, groupId, entry.presetId, entry.versionId, setKey);
      if (!source) throw httpError(404, 'version snapshot not found');
      const snapshot = { ...source.snapshot, snapshotId: newId() };
      configSnapshots.push(snapshot);
      slotsByConfig[snapshot.snapshotId] = firstIterationPerTask(entry.missing);
      taskSnapshot ??= source.taskSetSnapshot;
      taskSetId ??= source.taskSetId;
    }
    await validateModelsAvailable(configSnapshots);
    const iterations = Math.max(...Object.values(slotsByConfig).flat().map((s) => s.iteration));
    const { job, executions } = buildJobRecord({
      taskSetId, taskSnapshot, configSnapshots, iterations, slotsByConfig,
    });
    store.createJob(job, executions);
    wake();
    res.status(201).json(jobSummary(store.getJob(job.id)));
  }));

  // Minimum basis: the smallest run set that gives every version shared
  // measurements in the strongest task set (at least five rounds per task).
  app.get('/api/results/equalize-minimum', wrap(async (req, res) => {
    const groupId = String(req.query.groupId ?? '');
    const presetId = String(req.query.presetId ?? '');
    if (!groupId || !presetId) throw httpError(400, 'groupId and presetId are required');
    res.json(await withUpstreamMinimum(
      minimumBasisPlan(jobsForPlanning(), store.listGroups(true), groupId, presetId, req.query.setKey || null, req.query.scope || null),
      groupId, presetId, req.query.scope || null));
  }));

  app.post('/api/results/equalize-minimum', wrap(async (req, res) => {
    requireFields(req.body, ['groupId', 'presetId']);
    const groupId = String(req.body.groupId);
    const presetId = String(req.body.presetId);
    const plan = await withUpstreamMinimum(
      minimumBasisPlan(jobsForPlanning(), store.listGroups(true), groupId, presetId, req.body.setKey || null, req.body.scope || null),
      groupId, presetId, req.body.scope || null);
    if (!plan.primarySet) throw httpError(404, 'no task set with measurements for this configuration or its group');
    const needing = plan.versions.filter((v) => v.missing.length);
    if (!needing.length) throw httpError(409, `every version already has the minimum basis in ${plan.primarySet.setName}`);
    const coverage = pendingCoverage(store.jobsForResults(), store.listGroups(true), groupId, plan.primarySet.setKey, req.body.scope || null);
    const jobs = [];
    for (const version of needing) {
      const { slots } = pendingForVersion(coverage, presetId, version.versionId);
      const missing = remainingSlots(version.missing, slots);
      if (!missing.length) continue;
      jobs.push(await createEqualizeJob({
        groupId, presetId, versionId: version.versionId, setKey: plan.primarySet.setKey, missing, scope: req.body.scope || null,
      }));
    }
    if (!jobs.length) throw httpError(409, 'the missing tests are already covered by queued or running jobs');
    res.status(201).json({ jobs, primarySet: plan.primarySet });
  }));

  // A measured version is only the newest one until its source moves:
  // resolve current skill/package commits (ls-remote, cached 10 min)
  // and flag presets whose source has a newer version to measure.
  const upstreamCache = new Map();
  async function currentSourceCommits(preset) {
    const key = JSON.stringify([preset.skillPaths ?? [], preset.packages ?? [], preset.globalInstructionsUrl ?? '']);
    const hit = upstreamCache.get(preset.id);
    if (hit && hit.key === key && Date.now() - hit.at < 10 * 60 * 1000) return hit.commits;
    const commits = new Map();
    for (const givenRaw of preset.skillPaths ?? []) {
      const url = parseSkillUrl(String(givenRaw));
      if (!url) continue;
      try {
        const commit = /^[a-f0-9]{40}$/i.test(url.ref) ? url.ref.toLowerCase() : await remoteCommit(url.repoUrl, url.ref);
        if (commit) commits.set(url.repoUrl.slice(0, -4), commit.toLowerCase());
      } catch { /* unreachable source reads as unknown */ }
    }
    for (const pkg of preset.packages ?? []) {
      let source = null;
      try { source = validatePackageSource(pkg.source ?? pkg); } catch { continue; }
      if (!/^https:\/\/github\.com\//.test(source)) continue;
      try {
        const commit = await remoteCommit(source, 'HEAD');
        if (commit) commits.set(source, commit.toLowerCase());
      } catch { /* unreachable source reads as unknown */ }
    }
    const gi = parseGlobalInstructionsUrl(preset.globalInstructionsUrl ?? '');
    if (gi?.ref) {
      try {
        const commit = /^[a-f0-9]{40}$/i.test(gi.ref) ? gi.ref.toLowerCase() : await remoteCommit(gi.repoUrl, gi.ref);
        if (commit) commits.set(gi.source, commit.toLowerCase());
      } catch { /* unreachable source reads as unknown */ }
    }
    upstreamCache.set(preset.id, { key, at: Date.now(), commits });
    return commits;
  }

  async function withUpstreamVersions(plan, groupId, scope = null) {
    if (!plan.primarySet) return plan;
    const allSlots = (plan.primarySet.coreOrdinals ?? []).flatMap(o => Array.from({ length: plan.primarySet.targets[o] }, (_,i) => ({ ordinal: o, iteration: i+1 })));
    if (!allSlots.length) return plan;
    let coverage = null;
    for (const entry of plan.presets) {
      if (entry.unmeasured || entry.versionId === null) continue;
      const preset = store.getPreset(entry.presetId);
      if (!preset) continue;
      const current = await currentSourceCommits(preset);
      if (!current.size) continue;
      const measured = [
        ...(entry.revisions ?? []).filter((r) => r.commit).map((r) => ({ source: r.source, commit: String(r.commit) })),
        ...(entry.packages ?? []).filter((p) => p.commit).map((p) => ({ source: p.source, commit: String(p.commit) })),
        ...(entry.globalInstructions?.commit ? [{ source: entry.globalInstructions.source, commit: String(entry.globalInstructions.commit) }] : []),
      ];
      const newer = newerSources(current, measured);
      if (!newer.length) continue;
      entry.upstreamNewer = true;
      // The run freezes the preset's current setup, so it executes with
      // the preset's current provider/model, not the measured snapshot's.
      entry.provider = preset.provider ?? null;
      entry.modelId = preset.modelId ?? null;
      entry.newerSources = newer;
      entry.missing = allSlots;
      entry.missingCount = allSlots.length;
      coverage ??= pendingCoverage(store.jobsForResults(), store.listGroups(true), groupId, plan.primarySet.setKey, scope);
      const pend = pendingForVersion(coverage, entry.presetId, null);
      entry.pendingCount = allSlots.length - remainingSlots(allSlots, pend.slots).length;
      entry.pendingJobIds = entry.pendingCount ? pend.jobIds : [];
    }
    return plan;
  }

  // Per-configuration plan: when the newest measured version's source has
  // moved, append a synthetic upstream entry (0% coverage, every core slot
  // missing). Its null versionId makes the POST freeze the preset's current
  // setup, exactly like a never-measured configuration.
  async function withUpstreamMinimum(plan, groupId, presetId, scope = null) {
    if (!plan.primarySet || !plan.versions.length) return plan;
    if (plan.versions.some(v => v.upstreamNewer || v.unmeasured)) return plan;
    const preset = store.getPreset(presetId);
    if (!preset) return plan;
    const newest = [...plan.versions].sort((a, b) => b.version - a.version)[0];
    const current = await currentSourceCommits(preset);
    if (!current.size) return plan;
    const measured = [
      ...(newest.revisions ?? []).filter((r) => r.commit).map((r) => ({ source: r.source, commit: String(r.commit) })),
      ...(newest.packages ?? []).filter((p) => p.commit).map((p) => ({ source: p.source, commit: String(p.commit) })),
      ...(newest.globalInstructions?.commit ? [{ source: newest.globalInstructions.source, commit: String(newest.globalInstructions.commit) }] : []),
    ];
    const newer = newerSources(current, measured);
    if (!newer.length) return plan;
    const allSlots = (plan.primarySet.coreOrdinals ?? []).flatMap(o => Array.from({ length: plan.primarySet.targets[o] }, (_, i) => ({ ordinal: o, iteration: i + 1 })));
    if (!allSlots.length) return plan;
    const coverage = pendingCoverage(store.jobsForResults(), store.listGroups(true), groupId, plan.primarySet.setKey, scope);
    const pend = pendingForVersion(coverage, presetId, null);
    const pendingCount = allSlots.length - remainingSlots(allSlots, pend.slots).length;
    plan.versions.push({
      versionId: null, version: newest.version + 1, upstreamNewer: true, newerSources: newer,
      isNewest: false, isRepresentative: false,
      provider: preset.provider ?? null, modelId: preset.modelId ?? null,
      revisions: [], packages: [], globalInstructions: null,
      coveragePct: 0, coveredTasks: 0, missing: allSlots, missingCount: allSlots.length,
      pendingCount, pendingJobIds: pendingCount ? pend.jobIds : [],
    });
    plan.versions.sort((a, b) => a.version - b.version);
    return plan;
  }

  app.get('/api/results/equalize-group-minimum', wrap(async (req, res) => {
    const groupId = String(req.query.groupId ?? '');
    if (!groupId) throw httpError(400, 'groupId is required');
    const setKey = req.query.setKey ? String(req.query.setKey) : null;
    res.json(await withUpstreamVersions(
      groupMinimumBasisPlan(jobsForPlanning(), store.listGroups(true), groupId, setKey, req.query.scope || null), groupId, req.query.scope || null));
  }));

  app.post('/api/results/equalize-group-minimum', wrap(async (req, res) => {
    requireFields(req.body, ['groupId']);
    const groupId = String(req.body.groupId);
    const plan = await withUpstreamVersions(
      groupMinimumBasisPlan(jobsForPlanning(), store.listGroups(true), groupId,
        req.body.setKey ? String(req.body.setKey) : null, req.body.scope || null), groupId, req.body.scope || null);
    if (!plan.primarySet) throw httpError(404, 'no task set with measurements for this group');
    const needing = plan.presets.filter((p) => p.missing.length);
    if (!needing.length) throw httpError(409, `every newest version already has the minimum basis in ${plan.primarySet.setName}`);
    const coverage = pendingCoverage(store.jobsForResults(), store.listGroups(true), groupId, plan.primarySet.setKey, req.body.scope || null);
    const jobs = [];
    for (const preset of needing) {
      // A newer source version has no frozen snapshot yet: freeze the
      // current setup, exactly like a never-measured configuration.
      const versionId = preset.upstreamNewer ? null : preset.versionId;
      const { slots } = pendingForVersion(coverage, preset.presetId, versionId);
      const missing = remainingSlots(preset.missing, slots);
      if (!missing.length) continue;
      jobs.push(await createEqualizeJob({
        groupId, presetId: preset.presetId, versionId, setKey: plan.primarySet.setKey, missing, scope: req.body.scope || null,
      }));
    }
    if (!jobs.length) throw httpError(409, 'the missing tests are already covered by queued or running jobs');
    res.status(201).json({ jobs, primarySet: plan.primarySet });
  }));

  // Versions of each skill/extension folder in one result group (or all
  // jobs), with frozen content per version for diffing v1 against v2.
  app.get('/api/results/skill-versions', wrap(async (req, res) => {
    const key = req.query.groupId ?? null;
    let jobs = store.jobsForResults();
    if (key) {
      const [item] = dashboardResults(jobs, store.listGroups(true), key);
      const jobIds = new Set((item?.runs ?? []).map((run) => run.id));
      jobs = jobs.filter((job) => jobIds.has(job.id));
    }
    const orderJobs = partitionArchivedJobs(store.jobsForResults()).visible;
    res.json(skillAndExtensionVersions(jobs, orderJobs));
  }));

  // Per-problem activity statistics across all jobs and configurations:
  // median duration and idle measures learned from succeeded runs.
  app.get('/api/task-activity-stats', wrap(async (req, res) => {
    const taskSetId = req.query.taskSetId ? String(req.query.taskSetId) : null;
    const jobs = store.jobsForResults()
      .filter((j) => !taskSetId || j.taskSetSnapshot?.taskSetId === taskSetId);
    res.json({ items: taskActivityStats(jobs) });
  }));

  // Archived finished jobs (group deleted), excluding ones already
  // retrieved into the active views by a rerun of the same setup.
  app.get('/api/results/archived', wrap(async (req, res) => {
    const jobs = partitionArchivedJobs(store.jobsForResults()).archived
      .filter((job) => ['completed', 'partly_completed', 'cancelled', 'interrupted'].includes(job.status));
    const items = jobs
      .map((job) => compareJob(job))
      .map((c) => ({
        jobId: c.jobId, createdAt: c.createdAt, status: c.status, taskSetName: c.taskSetName,
        archivedAt: jobs.find((j) => j.id === c.jobId)?.archivedAt ?? null,
        configurations: c.configurations.map((cfg) => ({
          snapshotId: cfg.snapshotId, name: cfg.name, provider: cfg.provider, modelId: cfg.modelId,
          successful: cfg.successful, planned: cfg.planned, medianMs: cfg.duration.median,
          normalizedOut: cfg.normalizedOut ?? 0,
        })),
        comparison: c.comparison,
        normalization: c.normalization ?? { applied: false, droppedSlots: [] },
      }))
      .sort((a, b) => String(b.archivedAt).localeCompare(String(a.archivedAt)));
    res.json({ items });
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: `unknown API route: ${req.method} ${req.path}` }));

  if (settings.dev) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(settings.publicDir));
    app.use((req, res) => {
      if (req.method !== 'GET') return res.status(404).json({ error: 'not found' });
      return res.sendFile(path.join(settings.publicDir, 'index.html'), (err) => {
        if (err) res.status(503).send('Client not built. Run: npm run build');
      });
    });
  }

  app.use((err, req, res, next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) return res.status(400).json({ error: 'invalid JSON body' });
    console.error(err);
    return res.status(500).json({ error: 'internal error' });
  });

  return {
    app, settings, store, corpus, runner, wake,
    close() {
      for (const controller of activeAborts.values()) controller.abort();
      store.close();
    },
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const created = await createApp(process.argv.includes('--dev') ? { dev: true } : {});
  const server = created.app.listen(created.settings.port, created.settings.host, () => {
    console.log(`pi-benchmark-webtool listening on http://${created.settings.host}:${created.settings.port}`);
    console.log(`corpus: ${created.corpus.status().available ? `${created.corpus.problemCount} problems @ ${created.corpus.revision}` : `unavailable (${created.corpus.error})`}`);
    created.wake();
  });
  const shutdown = () => { server.close(() => { created.close(); process.exit(0); }); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
