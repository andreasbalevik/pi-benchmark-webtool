# Implementation Plan: Docker and Pi Execution

**Status**: Proposed design; no implementation or test results. [Specification](spec.md). Shared [data model](../005-job-results-overview/data-model.md), [producer contract](../005-job-results-overview/contracts/producer.md), [research](../005-job-results-overview/research.md) and [dependency status](../005-job-results-overview/dependency-status.md) govern this feature. Producer contracts were reconciled on 2026-12-15 (T001); implementation remains gated on validation and review items in dependency-status.

## Summary and technical context

Deploy one local controller and isolated Docker worker per execution. Use the existing pinned Pi CLI 1.10.0 in RPC mode inside a pinned worker image; Node 24, Express 5, SQLite and the React 19/Astryx client are shared with feature 005. Pin actual image digests and Node minor at implementation time and record effective versions. Runtime selection and external-provider use are not verified by this plan.

## Minimal deployment defaults (decided 2026-12-15 for one-shot readiness)

These are deployment settings, recorded into every condition manifest; they are not per-preset fields. Changing one changes conditions and therefore partitions aggregates.

| Setting | Default |
|---|---|
| Runtime pin | Node 24.24.0 LTS (Krypton), base image `node:24.24.0-bookworm-slim` (`node@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8`, verified with `node:sqlite` 2026-12-15); worker image digest recorded per execution |
| Pi pin | `@earendil-works/pi-coding-agent` 1.10.0, CLI in RPC mode |
| Per-execution time limit | 600 seconds |
| CPU / memory / PID limits | 2 CPUs / 2 GiB / 256 PIDs per worker |
| Global concurrency ceiling | 1 (same value as the production scheduler's stricter sequential limit) |
| Baseline workspace | Fresh empty directory; no starter code, corpus or host files. Worker image tools: Pi built-ins, POSIX shell/coreutils, git, python3 and node |
| Recorded environment | `TZ=UTC`, `LANG=C.UTF-8` |
| Network policy | Default bridge egress so the selected provider endpoint is reachable; recorded as such. Only trusted extensions are supported |
| Corpus mount (host default) | `data/corpus/leetcode-problems` (read-only), manifest at `data/corpus-manifest.json` (outside the corpus directory) |
| Extension mount (host default) | `data/extensions/` (read-only, trusted code only) |
| Credentials | Only the selected provider's environment variable is passed to the worker (for example `OPENROUTER_API_KEY`); the host's `~/.pi` directory is never mounted |

## Design and producer boundary

- Controller accesses Docker Engine as trusted host-level infrastructure; workers receive neither its socket nor the controller database or another execution's files. Explicitly mapped dataset and trusted-extension directories are read-only to the controller; workers receive only captured snapshots. No host network or privileged worker; use read-only root where compatible and private workspace/temp/process tree.
- Apply and record CPU, memory, PID and time limits. Enforce a configurable positive global ceiling and the scheduler's stricter sequential-across-jobs ceiling. For the same problem in a job, initialize every configuration and iteration from the same baseline, as required by feature 003 FR-006; record baseline and conditions.
- Start Pi in RPC mode, send the exact recorded UTF-8 input, drain stdout/stderr and preserve ordered transcript/output without automatic truncation. Verify the actual Pi user message against submitted bytes before marking input comparable. Treat transformed or unproven inputs as incomplete, not equivalent.
- Record terminal `succeeded`, `failed`, `aborted` (operator-requested or provider-reported, with reason when known) or `timed_out`, and reported usage/cost; do not infer correctness. On individual abort or timeout stop the whole worker process tree, record its status and let the batch continue. Whole-job cancellation follows feature 002's batch-boundary contract and does not itself stop the active execution.
- Persist evidence and reconcile surviving workers on restart before marking interruption (committed evidence stands; a still-running worker is stopped and its uncommitted work discarded as an outcome); jobs end partly completed or interrupted, unstarted executions remain planned, waiting jobs are claimed only after explicit reconfirmation, and nothing silently resumes. Store append-only events and artifacts in the controller's single SQLite store and back up through the SQLite backup API. Surface disk/write failures and stop new work; do not prune.
- Only trusted extensions are supported. Snapshot their dependencies or refuse start; disclose external dependencies. A worker's extension can access its supplied provider credential and network: Docker alone is not a defense against malicious code. The trusted controller's Docker access is also privileged and must be documented.

## Constitution check

| Principle | Design | Required proof |
|---|---|---|
| I | Fixed input, effective configuration and baseline per batch. | Input proof and workspace equality tests. |
| II | Retained input, output, transcript, times and stable IDs; replay producer in 002. | Restart and replay integration tests. |
| III | Separate worker/workspace/process/temp and configured limits; individual failures continue batch. | Concurrent isolation primitives, resource limits, abort and crash tests. |
| IV | Record status, duration and reported usage/cost; 005 handles summaries. | Provider/fake RPC status and measurement tests. |
| V | No new UI stack or unreviewed dependency. | Dependency and security review. |

These are design intentions, not verified passes. Producer contracts were reconciled on 2026-12-15 (T001); real-runtime, isolation and recovery tests and independent review remain required proof.

## Structure and verification

Proposed `src/execution/` holds Docker controller, worker lifecycle and Pi RPC adapter; `Dockerfile` and `compose.yaml` define pinned local deployment. Test FR-001–FR-014, including worker socket/database separation, CPU/memory/PID/time limits, process-tree termination, two concurrently isolated primitives, surviving-worker recovery, failed storage and backup restore. Test real pinned Pi with a trusted extension before release; obtain authorization before tests that could incur provider charges. Independent security/concurrency review remains required. Task breakdown: [tasks.md](tasks.md). No implementation has been generated for this feature.
