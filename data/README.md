# Local data setup

Minimal local setup for the benchmark tool. Nothing in `data/corpus/` or
`data/extensions/` is committed; the corpus is pinned by manifest instead.

## Corpus (feature 001)

- Source: `neenza/leetcode-problems`, pinned revision
  `16c26d1bcfdc17a0290f7083e86c4e9387b2e248` (2,913 problems).
- Expected local path: `data/corpus/leetcode-problems` (read-only mount for
  the controller).
- Manifest: `data/corpus-manifest.json` (format v1, outside the corpus
  directory, committed). It records the revision and, per file, SHA-256 plus
  `problem_id`, `frontend_id` and `problem_slug`.

Docker builds include the validated problems. For native use, run this from the repository root:

```sh
npm run corpus
```

This fetches the pinned commit into a temporary directory and checks every file before installation. If the target already exists, the command only validates it. If validation fails, move the existing directory aside before retrying.

Regenerate the manifest only when deliberately pinning a new revision:

```sh
python3 scripts/corpus.py manifest data/corpus/leetcode-problems data/corpus-manifest.json <new-revision>
```

Validated 2026-12-15 against the full corpus: manifest matches all 2,913
files, identities are unique, and formatter `leetcode-task-text/v1` produces
valid preserved text for every problem. Known residuals: 692 problems carry
example images (excluded from sent text by the formatter), 2 have no examples
and 116 have no constraints; those sections are simply omitted.

## Extensions (feature 002/003)

Put trusted extension files under the extensions directory (default
`<BENCH_DATA_DIR>/extensions`). Only code the user trusts belongs
there; workers receive captured snapshots, never this directory.

## Skills

Skill folders (each a folder with `SKILL.md`) resolve under the skills
directory (default `<BENCH_DATA_DIR>/skills`). Point `BENCH_SKILLS_DIR`
at your own skills root, or symlink/copy your skill folders there. Prefer
symlinks to your working clones: job snapshots re-read the files when a
job is created, so edits land in the next run with a new sha (shown as
`folder@sha` in reports), while existing runs keep their frozen snapshot.
A GitHub blob/tree URL to a skill folder works too and is fetched at job
creation.

## Credentials

Provider credentials come from environment variables only (see the defaults
table in `specs/003-docker-pi-execution/plan.md`). Never place credential
files in this directory or in the repository.
