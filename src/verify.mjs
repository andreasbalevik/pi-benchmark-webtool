import { execFile } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

// Post-run correctness check: run the produced Python solution against
// the problem's own examples (from the corpus) and record how many it
// passes. Results are { status, passed, total, detail } where status is
// 'passed' (all examples), 'failed' (entry point ran but answers were
// wrong or the file does not import), or 'unverifiable' (no examples,
// no parseable entry point, or no solution file — never punished).

function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let inStr = false;
  let esc = false;
  let current = '';
  for (const ch of text) {
    if (inStr) {
      current += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; current += ch; continue; }
    if ('([{'.includes(ch)) depth += 1;
    if (')]}'.includes(ch)) depth -= 1;
    if (ch === ',' && depth === 0) { parts.push(current); current = ''; continue; }
    current += ch;
  }
  if (current.trim() !== '') parts.push(current);
  return parts;
}

const LITERALS = [['true', 'true'], ['false', 'false'], ['null', 'null']];
function parseLiteral(raw) {
  const text = raw.trim();
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    const hit = LITERALS.find(([tok]) => text.startsWith(tok, i)
      && !/[A-Za-z0-9_]/.test(text[i - 1] ?? ' ')
      && !/[A-Za-z0-9_]/.test(text[i + tok.length] ?? ' '));
    if (hit) { out += hit[1]; i += hit[0].length - 1; continue; }
    out += ch;
  }
  return JSON.parse(out);
}

export function parseExampleText(text) {
  const match = String(text).match(/Input:\s*([\s\S]*?)\nOutput:\s*([\s\S]*?)(?:\nExplanation:|$)/);
  if (!match) return null;
  try {
    const inputs = splitTopLevel(match[1].trim().replace(/\n/g, ' ')).map((part) => {
      const named = part.match(/^\s*([A-Za-z_][\w]*)\s*=\s*([\s\S]*)$/);
      if (named) return { name: named[1], value: parseLiteral(named[2]) };
      return { name: null, value: parseLiteral(part) };
    });
    return { inputs, output: parseLiteral(match[2].trim()) };
  } catch {
    return null;
  }
}

export function parseExamples(problem) {
  return (problem?.examples ?? []).map((e) => parseExampleText(e.example_text)).filter(Boolean);
}

export function stubEntry(problem) {
  const stub = problem?.code_snippets?.python3 || problem?.code_snippets?.python || '';
  const classMatch = stub.match(/class\s+(\w+)\s*:/);
  if (!classMatch) return null;
  const defs = [...stub.slice(classMatch.index).matchAll(/(?:^|\n)\s+def\s+(\w+)\s*\(([^)]*)\)/g)];
  if (defs.some((d) => d[1] === '__init__')) return null;
  const method = defs.find((d) => d[1] !== '__init__');
  if (!method) return null;
  const params = splitTopLevel(method[2])
    .map((p) => p.split(':')[0].split('=')[0].trim())
    .filter((p) => p && p !== 'self');
  return { className: classMatch[1], method: method[1], params };
}

function argsFor(example, entry) {
  if (!entry.params.length) return example.inputs.map((i) => i.value);
  const byName = new Map(example.inputs.filter((i) => i.name).map((i) => [i.name, i.value]));
  if (entry.params.every((p) => byName.has(p))) return entry.params.map((p) => byName.get(p));
  if (example.inputs.length === entry.params.length && example.inputs.every((i) => !i.name)) {
    return example.inputs.map((i) => i.value);
  }
  return null;
}

const HARNESS = `
import importlib.util, json, os, sys
cfg = json.loads(os.environ.pop("BENCH_VERIFY_JSON"))
spec = importlib.util.spec_from_file_location("candidate", cfg["file"])
mod = importlib.util.module_from_spec(spec)
try:
    spec.loader.exec_module(mod)
except Exception as e:
    print(json.dumps({"importError": type(e).__name__ + ": " + str(e)}))
    sys.exit(0)
cls = getattr(mod, cfg["className"], None)
fn = None
if cls is not None:
    fn = getattr(cls(), cfg["method"], None)
if fn is None:
    fn = getattr(mod, cfg["method"], None)
if fn is None:
    print(json.dumps({"noEntry": True}))
    sys.exit(0)
def eq(a, b):
    if isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)):
        return len(a) == len(b) and all(eq(x, y) for x, y in zip(a, b))
    if isinstance(a, bool) or isinstance(b, bool):
        return a is b
    if isinstance(a, float) or isinstance(b, float):
        if not isinstance(a, (int, float)) or not isinstance(b, (int, float)):
            return False
        try:
            return abs(float(a) - float(b)) <= 1e-5 * max(1.0, abs(float(b)))
        except Exception:
            return False
    return a == b
results = []
for ex in cfg["examples"]:
    try:
        value = fn(*ex["args"])
        if cfg["method"] == "twoSum" and isinstance(value, (list, tuple)):
            value = sorted(value)
        results.append(bool(eq(value, ex["output"])))
    except Exception:
        results.append(False)
print(json.dumps({"results": results}))
`;

async function findSolutionFile(workspaceDir, entry) {
  try {
    await readFile(path.join(workspaceDir, 'solution.py'), 'utf8');
    return path.join(workspaceDir, 'solution.py');
  } catch { /* fall through to other .py files */ }
  let names = [];
  try {
    names = (await readdir(workspaceDir)).filter((n) => n.endsWith('.py')).sort();
  } catch {
    return null;
  }
  for (const name of names) {
    try {
      const text = await readFile(path.join(workspaceDir, name), 'utf8');
      if (text.includes(`class ${entry.className}`) || text.includes(`def ${entry.method}(`)) {
        return path.join(workspaceDir, name);
      }
    } catch { /* keep looking */ }
  }
  return null;
}

export async function verifySolution({ workspaceDir, problem, requireFile = false, timeoutMs = 15000 }) {
  const unverifiable = (detail) => ({ status: 'unverifiable', passed: 0, total: 0, detail });
  const entry = stubEntry(problem);
  if (!entry) return unverifiable('no entry point in problem stub');
  const file = await findSolutionFile(workspaceDir, entry);
  const missing = detail => requireFile ? { status: 'failed', passed: 0, total: 0, detail } : unverifiable(detail);
  if (!file) return missing('no solution file found');
  const parsed = parseExamples(problem);
  const examples = parsed
    .map((e) => ({ args: argsFor(e, entry), output: e.output }))
    .filter((e) => e.args !== null);
  if (!examples.length) return unverifiable('no parseable examples');
  // Some records also include illustrative diagrams in the examples array.
  // Require every actual input/output case, including malformed ones.
  const cases = problem.examples.filter(e => /(?:Input|Output):/i.test(e.example_text));
  if (examples.length !== cases.length) return unverifiable('some examples could not be parsed');
  const run = await new Promise((resolve) => {
    execFile('python3', ['-c', HARNESS], {
      cwd: workspaceDir,
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      env: {
        PATH: process.env.PATH ?? '',
        PYTHONDONTWRITEBYTECODE: '1',
        BENCH_VERIFY_JSON: JSON.stringify({ file, className: entry.className, method: entry.method, examples }),
      },
    }, (error, stdout) => resolve({ error, stdout: String(stdout ?? '') }));
  });
  if (run.error?.code === 'ENOENT') return unverifiable('Python unavailable');
  if (run.error) {
    return { status: 'failed', passed: 0, total: examples.length, detail: 'verification timed out or crashed' };
  }
  let parsedOut = null;
  try {
    const lines = run.stdout.trim().split('\n').filter(Boolean);
    parsedOut = JSON.parse(lines.at(-1));
  } catch {
    return unverifiable('verification harness failed');
  }
  if (parsedOut.importError) {
    return { status: 'failed', passed: 0, total: examples.length, detail: `import failed: ${parsedOut.importError}` };
  }
  if (parsedOut.noEntry) return missing('entry point not found in solution');
  const results = Array.isArray(parsedOut.results) ? parsedOut.results : [];
  if (results.length !== examples.length || results.some(v => typeof v !== 'boolean')) return unverifiable('invalid verification result');
  const passed = results.filter(Boolean).length;
  return {
    status: passed === examples.length ? 'passed' : 'failed',
    passed, total: examples.length,
    detail: passed === examples.length ? null : `${passed} of ${examples.length} examples passed`,
  };
}

