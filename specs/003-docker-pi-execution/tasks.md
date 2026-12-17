# Tasks: Docker Environment for Pi Benchmarks

**Input**: `spec.md` and `plan.md` in this directory, including the minimal deployment defaults table; shared contracts in `specs/005-job-results-overview/`.

**Prerequisites**: Shared setup (005 T002–T004), corpus pinned under `data/corpus/` (see `data/README.md`). Tests before implementation. Real provider tests require explicit cost authorization.

## Phase 1: Local deployment

- [ ] T001 Write `Dockerfile` and `compose.yaml` for the pinned controller (Node 24.24.0, Pi 1.10.0): loopback-only published port, persistent data volume, read-only corpus and extension mounts, documented startup/shutdown in `README.md` (FR-001, FR-002).
- [ ] T002 [P] Write startup tests: ready only when healthy, missing credentials or Docker reported without claiming readiness, records survive stop/start in `tests/integration/deployment.test.ts`.
- [ ] T003 Implement deployment settings loading (limits, ceiling, locale/time-zone, mapped directories, selected-provider credential env only) in `src/execution/settings.ts`; secrets never enter the repository or diagnostics (FR-012).

## Phase 2: Worker and Pi RPC producer

- [ ] T004 [P] Write fake-Pi RPC contract tests: LF-only JSONL framing (U+2028/U+2029 safe), exact Unicode input, `agent_settled` vs prompt acceptance, provider error, extension input transformation, abort, timeout, drained stdout/stderr in `tests/integration/pi-rpc-contract.test.ts`.
- [ ] T005 Implement the Pi RPC adapter in `src/execution/pi-rpc.ts`: send exact recorded UTF-8 input, verify the Pi user message, record usage/cost or unavailable, wait for settlement (FR-003, FR-009, FR-013, FR-014).
- [ ] T006 [P] Write worker lifecycle tests: fresh worker per execution, private workspace/temp/process tree, same baseline for a problem's configurations and iterations, recorded limits in `tests/integration/worker-lifecycle.test.ts`.
- [ ] T007 Implement the Docker worker controller in `src/execution/worker.ts`: pinned image, CPU/memory/PID/time limits from the defaults table, no Docker socket, controller store or host mounts in workers (FR-006–FR-008).

## Phase 3: Isolation, evidence and recovery

- [ ] T008 [P] Write isolation tests: two concurrent worker primitives cannot read or modify each other's files, marker from one execution absent in the next baseline, process-tree termination on abort/timeout in `tests/integration/worker-isolation.test.ts`.
- [ ] T009 Implement append-only event/artifact persistence with the single SQLite store and consistent single-file backup in `src/storage/` with feature 002; never prune, surface disk/write failures (FR-010).
- [ ] T010 [P] Write recovery tests: surviving worker reconciled, interrupted execution and `partly_completed`/`interrupted` job identifiable, unstarted executions `planned`, waiting job not auto-started, no duplicate workers in `tests/integration/recovery-backup.test.ts`.
- [ ] T011 Implement restart reconciliation and backup/restore support in `src/execution/recovery.ts` (FR-011).
- [ ] T012 Run one real pinned-Pi execution with a trusted test extension and an explicitly authorized provider/model; record actual versions and digests (release prerequisite, FR-005, SC-007).

**Checkpoint**: FR-001–FR-014 covered; independent security/concurrency review remains a release gate (005 T043).
