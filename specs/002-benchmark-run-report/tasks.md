# Tasks: Configure and Run a Benchmark, Then Read the Report

**Input**: `spec.md` and `plan.md` in this directory; shared contracts in `specs/005-job-results-overview/`. Reporting pages are feature 005; this feature is the producer.

**Prerequisites**: Feature 001 snapshot preparation, feature 003 worker/RPC producer, shared setup (005 T002–T004). Tests before implementation.

## Phase 1: Configurations and model selection

- [ ] T001 [P] Write tests for preset create/save/reuse, identical-settings visibility and duplicate-preset handling in `tests/integration/presets.test.ts`.
- [ ] T002 Implement named reusable Pi configuration presets (model, disabling flags, extension paths within mapped directories) in `src/execution/presets.ts` (FR-002, FR-003, FR-006).
- [ ] T003 [P] Write tests for model listing from Pi `get_available_models`, no hardcoded list, unavailable runtime/model blocking start in `tests/integration/model-listing.test.ts`.
- [ ] T004 Implement model availability lookup through the feature 003 Pi adapter with the same image/settings/credential scope as execution (FR-004, FR-005).
- [ ] T005 Implement extension capture: contents and recursive local dependency bundle from mapped directories, last-used digest warning metadata, refuse uncapturable imports (FR-007, FR-008).

## Phase 2: Durable job start

- [ ] T006 [P] Write start-validation tests: no configuration, no/empty task set, invalid iterations, unavailable model, unreadable extension, matrix count `problems × configurations × iterations` in `tests/integration/job-start.test.ts`.
- [ ] T007 Implement setup drafts as setup state outside the job record in `src/web/run-setup.ts` and `src/storage/drafts.ts` (no snapshots or executions before start).
- [ ] T008 Implement preparation: capture configuration/condition snapshots per the producer contract partition (preset → snapshot → manifest), baseline and limits from deployment settings in `src/execution/preparation.ts`.
- [ ] T009 Implement atomic durable start: job, snapshots and all planned executions with deterministic IDs committed in one transaction before acknowledgement in `src/storage/job-start.ts` (FR-010–FR-013).

## Phase 3: Scheduling, cancellation and recovery

- [ ] T010 [P] Write scheduler tests: one execution at a time across jobs, waiting jobs claimed in durable creation order, waiting visibility in `tests/integration/scheduler.test.ts`.
- [ ] T011 Implement the single scheduler with durable claims/leases in `src/execution/scheduler.ts` (FR-019).
- [ ] T012 [P] Write cancellation tests: batch-boundary effect, both cancellation/claim serializations, failed durable write not acknowledged, waiting job cancelled directly, retained results in `tests/integration/cancellation.test.ts`.
- [ ] T013 Implement whole-job cancellation and individual abort handling (abort records `aborted`, stops only that worker tree, batch continues) in `src/execution/cancellation.ts` (FR-016, FR-017).
- [ ] T014 [P] Write recovery tests: surviving-worker reconciliation, `partly_completed` vs `interrupted`, unstarted executions remain `planned`, pending cancellation never becomes `cancelled`, waiting job needs explicit reconfirmation, no silent resume in `tests/integration/recovery.test.ts`.
- [ ] T015 Implement restart recovery with feature 003 in `src/execution/recovery.ts` (FR-020).

## Phase 4: Replay and report producer boundary

- [ ] T016 [P] Write replay tests: one-action replay from recorded snapshots, `replayedFromJobId` provenance, original unchanged, named refusal when a recorded dependency is unavailable, no substitution in `tests/integration/replay.test.ts`.
- [ ] T017 Implement one-action replay in `src/execution/replay.ts` and its UI action via feature 004 (FR-033, SC-015).
- [ ] T018 Verify producer records against the feature 005 read contract with fixture jobs (statuses, progress counts, exclusions, corrections) in `tests/integration/producer-contract.test.ts` (FR-018, FR-021–FR-032).

**Checkpoint**: FR-001–FR-033 covered; feature 005 reads only committed producer records.
