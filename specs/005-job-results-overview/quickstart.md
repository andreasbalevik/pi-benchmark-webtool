# Quickstart and Verification

**Status**: Proposed instructions for the future implementation. The application, Compose file, scripts and tests do not exist yet; these commands have not been run and are not a claim of readiness.

## Prerequisites

- Docker Engine and Compose on one local machine; enough persistent disk for the corpus, database and all future outputs. Nothing is automatically pruned.
- A pinned local copy of `neenza/leetcode-problems`, with revision recorded. An available Pi model and its provider credentials where needed; credentials come from environment variables, not Git or screenshots. A local model must be supported without a cloud benchmark service; remote model access is optional and requires network access.
- Configure the dataset and extension host directories as explicit read-only mounts to the controller; paths outside those mappings must be rejected with instructions to map the appropriate directory. For extensions: only user-trusted code and its captured dependencies. The execution worker may read its supplied provider credential and access the network; Docker is not a defense against a malicious extension. The trusted controller's Docker Engine socket grants broad control of the host. Do not use this setup with untrusted users or code.

## Proposed local startup

After the implementation adds `compose.yaml`, the pinned images and `.env.example`:

```sh
# Supply required provider environment variables privately; never commit their values.
docker compose up --build
```

Open the host-loopback URL printed by the application. The server must show startup failures, not a false readiness state. Configure a set, available Pi configurations and iteration count through the application; verify the preview equals `problems × configurations × iterations`, then start once. Use `docker compose stop` to stop the app. A normal restart must retain the configured data volume; do not run volume-removal commands for ordinary shutdown.

The report pages are `/jobs`, `/jobs/history`, `/jobs/:jobId` and `/results`. To inspect output, open a job then an execution. Replay belongs to the upstream job feature: its single UI action must reproduce the stored snapshot and configuration rather than silently using current set or extension contents; unavailable recorded dependencies must be reported.

## Proposed automated checks

The implementation must provide `npm test` and a Docker integration test command documented in its README. Before feature 005 ships, run:

1. Unit tests for record persistence, deterministic IDs, immutable event history and aggregation; use the 2/4-second timeout and two-problem examples in `data-model.md`.
2. API/UI tests for active polling, unsuccessful progress, finished/status filters, stable pagination, all three empty states, per-execution drill-down, missing metrics, traceability and changed/unknown comparability conditions. Exercise keyboard navigation, visible focus and narrow/desktop viewports.
3. RPC contract tests using a fake Pi process: LF framing with U+2028/U+2029, exact Unicode/markup input, prompt acceptance vs `agent_settled`, provider error, extension input transformation, exit, cancel, timeout and stderr/stdout handling. Separately test a real pinned Pi with an explicitly configured provider and a trusted test extension; do not incur provider charges without user authorization.
4. Docker integration tests for private workspaces, CPU/memory/pid/time limits and process-tree termination; the constitution additionally requires a test of two concurrent isolation primitives even though the production scheduler runs only one execution at a time. Test an execution crash followed by another successful execution.
5. Queue, unclean restart and recovery tests, including a surviving worker and a previously waiting job. Confirm no unfinished work resumes silently and no duplicate worker starts.
6. Persistence and backup/restore tests, including normal restart, disk-full/write failure, large chunked artifacts, set deletion without history deletion, and restoring a consistent single-file SQLite backup. Do not copy a live database without SQLite's backup API or a documented safe shutdown.
7. Security tests for loopback binding, Host/Origin checks, output escaping, no worker Docker socket or controller store mount, credential non-disclosure in app-generated diagnostics, and no automatic deletion. Verify dependency versions and perform independent review of execution isolation, credentials, data retention and concurrency.

## Manual acceptance data

- Create or load a fixture job with three problems, two configurations and five iterations: planned count is 30.
- With two successes and one failure out of three planned, progress says 2/3 and displays the failure separately.
- Filter finished history: completed, partly completed, cancelled and interrupted are included; running, waiting and cancelling are not.
- Two comparable iterations show a median and min–max spread, execution and iteration counts, explicit exclusions, and links to each contributing record. A changed task, model or extension is a separate group; incomplete comparison metadata is visible but excluded.
