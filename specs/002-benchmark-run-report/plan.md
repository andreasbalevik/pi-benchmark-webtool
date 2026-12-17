# Implementation Plan: Benchmark Run and Report

**Status**: Proposed design; no implementation or test results. [Specification](spec.md). Shared [data model](../005-job-results-overview/data-model.md), [producer contract](../005-job-results-overview/contracts/producer.md), [read contract](../005-job-results-overview/contracts/overview.md) and [dependency status](../005-job-results-overview/dependency-status.md) govern integration. The sample-count specification conflict and the remaining producer-contract questions were reconciled on 2026-12-15 (T001); implementation remains gated on the validation items in dependency-status.

## Summary and technical context

Use the shared TypeScript/Node 24, Express 5, SQLite, React 19/Astryx and Pi RPC architecture in [feature 005's plan](../005-job-results-overview/plan.md). A job is the full task-set × configurations × iterations matrix. One internal batch fixes one task input and effective configuration; each iteration is one execution. Validate model availability and all inputs before durable acceptance.

## Design and producer boundary

- Feature 001 supplies a validated ordered task snapshot. Capture effective configuration, extension dependencies, runtime/image, baseline workspace, limits and complete condition manifest before start; refuse an incomplete configuration. Persist snapshots, planned executions and job creation atomically before acknowledging start.
- The scheduler uses durable serialized claims and runs one execution at a time across jobs, claiming waiting jobs in durable creation order. A waiting job remains visible. Setup drafts are setup state outside the job record and create no snapshots or planned executions until durable start. Record per-execution stable ID, actual input proof, times, terminal status, measurements and retained output/transcript as specified by the producer contract.
- An individual abort is recorded as `aborted` and the batch continues. Whole-job cancellation is accepted durably and takes effect at the active batch boundary; cancellation and the next batch claim are serialized. If a claim wins, that batch is active even before its worker starts; if cancellation wins, no new batch starts. A write failure is an error, not an accepted cancellation. Preserve completed work and mark unstarted later-batch executions cancelled.
- On restart, reconcile surviving workers first (committed evidence stands; a still-running worker is stopped and its uncommitted work discarded as an outcome); jobs end partly completed or interrupted (no terminal execution yet), unstarted executions remain planned, and no work silently resumes, including after a pending cancellation (which ends partly completed or interrupted, never cancelled). A waiting job is retained as waiting and claimed only after explicit user reconfirmation following a restart.
- A single UI action replays the recorded job and batch configurations from immutable snapshots into a new job. Validate availability of required recorded dependencies and refuse clearly if replay cannot reproduce them; never silently use updated presets, set contents or extension files. The new job records its source job; replayed executions join the original's aggregate group only under an identical captured manifest. External provider/network behavior is not guaranteed identical.
- Feature 005 reads committed evidence and computes reports, not a second mutable source of truth. Feature 002 FR-030 and SC-006/SC-014 distinguish retained recorded executions from eligible contributors, including visible corrections that change eligibility.

## Constitution check

| Principle | Design | Required proof |
|---|---|---|
| I | Immutable input, condition and baseline snapshots per batch. | Producer-to-worker exact-byte and workspace tests. |
| II | Deterministic IDs, retained evidence and one-action replay. | Replay after changes and missing dependency refusal. |
| III | Serial scheduler plus isolated 003 workers; abort continues batch. | Abort, cancellation-race, timeout and crash-continuation tests. |
| IV | 005 uses per-configuration median/min–max and explicit exclusions. | Reproducible figures and counts, including visible corrections and changed eligibility. |
| V | Shared local interface and no unreviewed dependency. | Browser and dependency review. |

These are design intentions, not verified passes. Producer contracts were reconciled on 2026-12-15 (T001); race, recovery and replay tests and independent review remain required proof, not completed reconciliation.

## Structure and verification

Proposed `src/execution/` coordinates scheduling and Pi workers; `src/storage/` owns transactional producer writes; `src/web/` owns setup, cancellation and replay; reports use `src/reports/`. Test every FR-001–FR-034, particularly invalid starts, planned matrix, accepted-cancellation/claim race in both orders, durable-write failure, recovery, replay and evidence retention. Test navigation/time outcomes and obtain independent review for concurrency, record and security changes. Task breakdown: [tasks.md](tasks.md). No implementation has been generated for this feature.
