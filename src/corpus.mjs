import { createReadStream } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

export const FORMATTER_VERSION = 'leetcode-task-text/v1';

// leetcode-task-text/v1: UTF-8, LF newlines, no Unicode normalization.
// Description verbatim (trailing whitespace trimmed), then one section per
// example, then constraints. Hints, snippets, solution and images excluded.
export function formatTaskText(problem) {
  const parts = [problem.description.replace(/\s+$/u, '')];
  for (const example of problem.examples ?? []) {
    parts.push('', `Example ${example.example_num}:`, String(example.example_text).replace(/\s+$/u, ''));
  }
  if ((problem.constraints ?? []).length > 0) {
    parts.push('', 'Constraints:', ...problem.constraints.map((c) => String(c).replace(/\s+$/u, '')));
  }
  return parts.join('\n') + '\n';
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export class Corpus {
  constructor(dir, manifestPath) {
    this.dir = dir;
    this.manifestPath = manifestPath;
    this.problems = new Map();
    this.available = false;
    this.revision = null;
    this.problemCount = 0;
    this.error = null;
  }

  async load() {
    const problemsDir = path.join(this.dir, 'problems');
    try {
      const names = (await readdir(problemsDir)).filter((n) => n.endsWith('.json')).sort();
      const manifest = JSON.parse(await readFile(this.manifestPath, 'utf8'));
      this.revision = manifest.revision;
      const expected = new Map(manifest.files.map((e) => [e.file, e]));
      const errors = [];
      if (names.length !== expected.size) {
        errors.push(`file count ${names.length} != manifest ${expected.size}`);
      }
      for (const name of names) {
        const filePath = path.join(problemsDir, name);
        const entry = expected.get(name);
        if (!entry) { errors.push(`${name}: not in manifest`); continue; }
        if ((await sha256File(filePath)) !== entry.sha256) {
          errors.push(`${name}: sha256 mismatch`);
          continue;
        }
        let problem;
        try {
          problem = JSON.parse(await readFile(filePath, 'utf8'));
        } catch {
          errors.push(`${name}: malformed JSON`);
          continue;
        }
        if (problem.problem_id !== entry.problem_id
          || problem.frontend_id !== entry.frontend_id
          || problem.problem_slug !== entry.problem_slug) {
          errors.push(`${name}: identity mismatch with manifest`);
          continue;
        }
        if (this.problems.has(problem.problem_id)) {
          errors.push(`${name}: duplicate problem_id ${problem.problem_id}`);
          continue;
        }
        this.problems.set(problem.problem_id, problem);
      }
      this.problemCount = this.problems.size;
      if (errors.length > 0) {
        this.error = `corpus validation failed: ${errors.slice(0, 5).join('; ')}`;
        this.available = false;
        return;
      }
      this.available = true;
    } catch (err) {
      this.error = `corpus unavailable at ${this.dir}: ${err.message}`;
      this.available = false;
    }
  }

  status() {
    return {
      available: this.available,
      revision: this.revision,
      problemCount: this.problemCount,
      formatterVersion: FORMATTER_VERSION,
      error: this.error,
    };
  }

  get(problemId) {
    return this.problems.get(String(problemId)) ?? null;
  }

  search({ q = '', difficulty = '', topic = '', limit = 50, offset = 0 } = {}) {
    const needle = q.trim().toLowerCase();
    const matches = [];
    for (const problem of this.problems.values()) {
      if (difficulty && problem.difficulty !== difficulty) continue;
      if (topic && !(problem.topics ?? []).includes(topic)) continue;
      if (needle) {
        const hit = String(problem.frontend_id).toLowerCase() === needle
          || String(problem.title).toLowerCase().includes(needle)
          || String(problem.problem_slug).toLowerCase().includes(needle)
          || (problem.topics ?? []).some((t) => t.toLowerCase().includes(needle));
        if (!hit) continue;
      }
      matches.push(problem);
    }
    matches.sort((a, b) => Number(a.frontend_id) - Number(b.frontend_id));
    return {
      total: matches.length,
      items: matches.slice(offset, offset + limit).map((p) => ({
        problemId: p.problem_id,
        frontendId: p.frontend_id,
        slug: p.problem_slug,
        title: p.title,
        difficulty: p.difficulty,
        topics: p.topics ?? [],
      })),
    };
  }

  facets() {
    const difficulties = new Set();
    const topics = new Set();
    for (const p of this.problems.values()) {
      difficulties.add(p.difficulty);
      for (const t of p.topics ?? []) topics.add(t);
    }
    return { difficulties: [...difficulties].sort(), topics: [...topics].sort() };
  }
}
