# Pi-benchmark-webtool

Local web interface for testing Pi agent configurations against the LeetCode
corpus. Create task sets, define Pi configurations (model, extension/tool
flags, extension files), run jobs over set × configurations × iterations,
and compare accumulated results under identical recorded conditions.

UI text is English. The client is React 19 with Astryx
(`@astryxdesign/core`, neutral theme, dark only); Express serves the JSON
API and the built client. Records live in one local SQLite store. Nothing
is deleted automatically.

## Prerequisites

- Node.js 24+ (deployment image pins Node 24.24.0)
- Pi CLI 1.10.0 on the host (`pi --version`), with at least one provider
  configured (for example via `pi` login, or the provider's API-key
  environment variable)
- Pinned corpus under `data/corpus/leetcode-problems` with
  `data/corpus-manifest.json` — see `data/README.md` to recreate it:

  ```sh
  git clone --depth 1 https://github.com/neenza/leetcode-problems.git data/corpus/leetcode-problems
  python3 scripts/corpus.py validate data/corpus/leetcode-problems data/corpus-manifest.json
  ```

## Run locally

```sh
npm install
npm run build
npm start
```

Open http://127.0.0.1:4317 in a browser.

Your configurations, runs and workspaces are stored outside the
repository by default, in `BENCH_DATA_DIR` (default:
`pi-benchmark-webtool` in the system temp directory). Nothing
user-specific is written into the checkout, so a fresh clone starts
with an empty database. Set `BENCH_DATA_DIR` to a durable path if
you want records to survive temp-folder cleanup; skills and
extensions default to subfolders of the data directory.

For development (Vite middleware + API in one process):

```sh
npm run dev
```

Open http://127.0.0.1:4317 in a browser.

## Run with Docker

```sh
docker compose up --build
```

Open http://127.0.0.1:4317 in a browser. The published port binds to
loopback only. Corpus and extension directories are mounted read-only;
application data persists in `./data/app`. Copy `.env.example` to `.env`
and set the selected provider's API key there if your Pi setup needs it
(uncomment the provider line in `compose.yaml` so the key reaches the
container; never commit real values).

Stop with `docker compose stop`. A normal restart retains all records;
jobs that were running end as partly completed or interrupted and waiting
jobs require explicit reconfirmation before they start again.

## How testing works

1. **Task sets**: search the corpus and build a named set, or generate
   one automatically by difficulty/topic.
2. **Configurations** are reusable. Enter a name and add GitHub repository
   URLs for Pi extension packages or links to skill folders or SKILL.md files.
   In **Groups**, choose a model and select saved configurations from the
   dropdown. Changes to a shared configuration apply to future runs in
   every linked group. Removing a link keeps both the saved definition and
   previous runs. Deleting a group archives its runs. New groups
   start with a plain-Pi reference configuration (no extensions, skills,
   packages or context files); the other members get a per-task time
   limit of `BENCH_REFERENCE_TIMEOUT_FACTOR` (default 2) times the
   reference's median duration for that task, floored at
   `BENCH_REFERENCE_TIMEOUT_MIN_S` (default 30) and capped at
   `BENCH_TIME_LIMIT_S`. Save Pi setups
   with advanced options such as `--no-extensions`, `--no-builtin-tools`, extension files
   under the extensions directory (only trusted code), Pi packages by
   GitHub URL, and skill directories (each a folder with `SKILL.md`;
   staged into the workspace and passed as `--skill`, while discovered
   host skills stay disabled). For a fair measurement the staged copy drops
   frontmatter flags that hide a skill from the model
   (`disable-model-invocation`, `allow_implicit_invocation: false` and
   spelling variants); the recorded snapshot keeps the original file and
   hash. Skills resolve under `BENCH_SKILLS_DIR`
   (default `<data-dir>/skills`); point it at your own skills root, for
   example `BENCH_SKILLS_DIR=$HOME/.agents/skills`, and use folder names
   such as `balevikit-developer`. Skill folders may be symlinks to your
   working clones: snapshots re-read the files when a run is prepared, so
   edits upstream are picked up with a new content hash, while existing
   runs keep their frozen snapshot. A GitHub blob/tree URL to a skill
   folder also works and is fetched at the same moment (private
   repositories use your configured git credentials). Packages are always fetched at their latest version when a
   run is prepared, and the resolved version/commit is recorded in that
   run. Start by creating a configuration group in the UI (each new group
   includes plain Pi as a reference), then add configurations with your
   own packages and skills.
3. **New run**: pick a set, a whole group or one member and an iteration
   count. The planned count is shown before starting. Executions run one
   at a time; each gets a fresh workspace, the exact task text, and the
   recorded configuration snapshot. Cancelling a job stops it (the running
   execution is aborted immediately); aborting a single execution stops
   only that run. Failed executions are skipped for the moment and retried
   once automatically at the end of the job. On a stopped job, **Continue
   job** runs the executions that never started and **Retry failed**
   reruns failed attempts, both in the same job; **Complete job** stores
   the result as it is.
4. **Results** opens with all groups. Choose a group for the overall
   comparison, then a task set or configuration for a narrower comparison.
   The dashboard matches task snapshots, conditions and iterations. It
   compares versions within each configuration before comparing the selected
   versions across configurations. Without two distinct matched iterations,
   it shows coverage instead of declaring a version winner.
   Version numbers follow first use of a recorded setup. Git SHA links and
   commit dates identify source revisions tested here. They do not track
   untested upstream changes. Older records may have only a package release
   or a file hash. Open a run for the underlying executions.

Each execution is replayable in one action from its recorded snapshots;
replay refuses with a named reason instead of substituting changed files.

Current runner mode is `host-pi-rpc`: the controller spawns Pi in RPC
mode per execution in an isolated workspace directory. The Docker-worker
mode from feature 003 is remaining work and will partition aggregates
through the recorded manifest when introduced.

## Configuration

Environment variables (defaults in `.env.example` and
`specs/003-docker-pi-execution/plan.md`). The server reads process
environment variables; it does not load `.env` itself on the host, so
export values in your shell (Docker Compose reads `.env` for
substitution):

| Variable | Default |
|---|---|
| `BENCH_PORT` | `4317` |
| `BENCH_HOST` | `127.0.0.1` |
| `BENCH_DATA_DIR` | `pi-benchmark-webtool` in the system temp directory |
| `BENCH_CORPUS_DIR` | `./data/corpus/leetcode-problems` |
| `BENCH_MANIFEST` | `./data/corpus-manifest.json` |
| `BENCH_EXTENSIONS_DIR` | `<BENCH_DATA_DIR>/extensions` |
| `BENCH_SKILLS_DIR` | `<BENCH_DATA_DIR>/skills` |
| `BENCH_TIME_LIMIT_S` | `600` |
| `BENCH_REFERENCE_TIMEOUT_FACTOR` | `2` |
| `BENCH_REFERENCE_TIMEOUT_MIN_S` | `30` |
| `BENCH_PI_BIN` | `pi` |

## Tests

```sh
npm test
```

Unit tests cover the task-text formatter, execution IDs and duration
aggregation. The integration test runs the full flow against a fake Pi
RPC process (no provider cost). A real Pi execution requires an
explicitly configured provider; do not incur provider charges without
authorization.

## Security notes

- The server binds to loopback and validates `Host`/`Origin`; no CORS.
- Credentials come from the environment or your Pi login. They are never
  written into job records or manifests. Backups can still contain
  secrets emitted by extensions or models — treat them as sensitive.
- Only run extensions you trust: extension code executes inside the Pi
  worker with the provider credential available to that process.
