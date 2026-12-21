import { execFile } from 'node:child_process';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual as equal, promisify } from 'node:util';
import path from 'node:path';
import { sha256 } from '../reports.mjs';
import tasks from './tasks.json' with { type: 'json' };

export const catalog = new Map(tasks.map(task => [task.problem_id, task]));
export const suiteName = 'Real World Development';
export const suiteId = 'real-world-development-v1';
export const revision = 'rwd/v1';
const execute = promisify(execFile);
const files = { review: 'findings.json', docs: 'README.md', tests: 'cases.json', code: 'service.mjs', refactor: 'service.mjs' };

export function identity(task) {
  return sha256(JSON.stringify([revision, task]));
}

export function seed(store) {
  store.transaction(() => {
    store.db.exec('CREATE TABLE IF NOT EXISTS installed_suites (id TEXT PRIMARY KEY)');
    const inserted = store.db.prepare('INSERT OR IGNORE INTO installed_suites VALUES (?)').run(suiteId);
    if (!inserted.changes || store.getTaskSet(suiteId)) return;
    const now = new Date().toISOString();
    store.db.prepare('INSERT INTO task_sets (id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(suiteId, suiteName, '30 JavaScript development tasks · 10 easy, 10 medium, 10 hard · 3 multi-turn sessions', now, now);
    store.replaceTaskSetItems(suiteId, [...catalog.keys()]);
  });
}

export async function stage(task, dir) {
  for (const [name, source] of Object.entries(task.workspace)) {
    await writeFile(path.join(dir, name), source, { flag: 'wx' });
  }
}

// Compare outputs in the parent. The child receives no expected results,
// credentials, workspace read grants or subprocess permissions.
const harness = `
const requests = JSON.parse(Buffer.from(process.argv[1], 'base64').toString());
const results = [];
for (const [source, inputs, extract] of requests) {
  const load = code => import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  const mod = await load(source);
  if (extract) {
    // Substitute a probe to ensure run actually delegates to the extracted helper.
    const probe = await load(source + '\\nconvert = () => "probe";');
    if (JSON.stringify(probe.run([1,2])) !== '["probe","probe"]') throw Error('Unused helper');
  }
  results.push(inputs.map(input => {
    const original = JSON.stringify(input);
    const value = mod.run(input);
    if (value === undefined || value instanceof Promise) throw Error('Expected synchronous return value');
    if (JSON.stringify(input) !== original) throw Error('Input was mutated');
    if (extract && JSON.stringify(input.map(x => mod.convert(x))) !== JSON.stringify(value)) throw Error('Extraction mismatch');
    return value;
  }));
}
process.stdout.write(JSON.stringify(results));
`;

async function evaluate(requests) {
  const { stdout } = await execute(process.execPath, [
    '--permission', '--no-addons', '--max-old-space-size=64', '--input-type=module', '-e', harness,
    Buffer.from(JSON.stringify(requests)).toString('base64'),
  ], { env: {}, cwd: path.parse(process.cwd()).root, timeout: 4000, killSignal: 'SIGKILL', maxBuffer: 512 * 1024 });
  return JSON.parse(stdout);
}

function validCase(id, input) {
  switch (id) {
    case 'rwd-15': return Number.isInteger(input) && input >= 0 && input <= 120;
    case 'rwd-16': return input !== null && typeof input === 'object' && !Array.isArray(input)
      && (!Object.hasOwn(input, 'enabled') || typeof input.enabled === 'boolean');
    case 'rwd-17': return Number.isSafeInteger(input) && input >= 0;
    case 'rwd-18': return Array.isArray(input) && input.length === 4 && input.every(Number.isSafeInteger)
      && input[0] < input[1] && input[2] < input[3];
    default: return false;
  }
}

function outcome(checks, detail) {
  const passed = checks.filter(Boolean).length;
  const ok = passed === checks.length && passed > 0;
  return { status: ok ? 'passed' : 'failed', passed, total: checks.length, detail: ok ? null : detail };
}

export async function verifyTask(task, dir) {
  const { kind, checks } = task.verification;
  const target = files[kind];
  const fail = detail => outcome([false], detail);
  try {
    for (const [name, original] of Object.entries(task.workspace)) {
      if (name === target) continue;
      const file = path.join(dir, name);
      const info = await lstat(file);
      if (!info.isFile() || info.size !== Buffer.byteLength(original) || await readFile(file, 'utf8') !== original)
        return fail('Changed fixture: ' + name);
    }
    const file = path.join(dir, target);
    const info = await lstat(file);
    if (!info.isFile() || info.size > 128 * 1024) return fail('Invalid submission file');
    const text = await readFile(file, 'utf8');
    if (!text.trim() || text === task.workspace[target]) return fail('Missing or unchanged ' + target);
    if (kind === 'docs') {
      const blocks = [...text.matchAll(/^```json\s*\n([\s\S]*?)^```\s*$/gm)];
      return outcome([text.trimStart().split(/\r?\n/)[0] === '# ' + task.title,
        blocks.length === 1 && equal(JSON.parse(blocks[0][1]), checks)], 'Incorrect title, API contract or example');
    }
    if (kind === 'review') {
      const findings = JSON.parse(text);
      if (!Array.isArray(findings)) return fail('Expected a findings array');
      return outcome([findings.length === checks.length, ...checks.map(c => findings.some(f => equal(f, c)))], 'Missing or unexpected findings');
    }
    if (kind === 'tests') {
      const cases = JSON.parse(text);
      if (!Array.isArray(cases) || !cases.length || cases.length > 12 ||
          !cases.every(c => Array.isArray(c) && c.length === 2 && validCase(task.problem_id, c[0]))) return fail('Invalid test cases');
      const [expected, ...mutants] = await evaluate([task.workspace['service.mjs'], ...checks].map(s => [s, cases.map(c => c[0])]));
      return outcome([equal(expected, cases.map(c => c[1])), ...mutants.map(m => !equal(m, expected))], 'Wrong expectation or surviving regression');
    }
    const [values] = await evaluate([[text, checks.map(c => c[0]), kind === 'refactor']]);
    return outcome(checks.map(([, expected], i) => equal(values[i], expected)), 'Incorrect service output');
  } catch (err) {
    if (err.code === 'ENOENT' && !err.syscall?.startsWith('spawn')) return fail('Missing required file');
    if (err.syscall?.startsWith('spawn') || ['EIO','EMFILE','ENFILE'].includes(err.code))
      return { status: 'unverifiable', passed: 0, total: 0, detail: 'Verifier unavailable' };
    return fail(err.killed ? 'Verification timed out' : 'Invalid submission or runtime error');
  }
}
