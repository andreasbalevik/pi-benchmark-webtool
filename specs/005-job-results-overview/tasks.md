# Tasks: Jobs and Results Overview

**Input**: `specs/005-job-results-overview/plan.md`, `spec.md`, `research.md`, `data-model.md`, `contracts/overview.md` and `quickstart.md` in the same feature directory.

**Scope and gate**: This feature reads existing jobs; starting, cancelling, executing and replaying them belong to features 001–004. Those features have proposed plans but no implementations. T001 producer-contract reconciliation completed on 2026-12-15 (evidence in dependency-status.md); the validation prerequisites recorded there gate live producer integration, not fixture-based report work. Fixture-based story tests are not evidence that real jobs can run. End-to-end release additionally requires the upstream capabilities and checks in the final phase.

**Format**: `[P]` identifies tasks that can run concurrently after their stated prerequisites; `[USn]` maps to the corresponding story. Tests are included because the specification requires scenario verification and the constitution mandates persistence, aggregation, isolation and crash-continuation tests. Write each story's tests before its implementation.

## Phase 1: Setup

- [x] T001 Reconcile the plans for features 001–004 with the snapshot, event, replay and read contracts in `specs/005-job-results-overview/data-model.md` and `specs/005-job-results-overview/contracts/overview.md`, including the accepted batch-boundary job cancellation and individual abort continuation under constitution principle III; record evidence and unresolved dependencies in `specs/005-job-results-overview/dependency-status.md` and stop before implementation until the contracts are reconciled.
- [ ] T002 Initialize the TypeScript/Node 24 project with pinned Express 5, React 19, Vite, Astryx `@astryxdesign/core` 0.7.25 exact, `@astryxdesign/theme-neutral` 0.7.25, `@astryxdesign/cli` 0.7.25 (exact, dev) and test dependencies, Node test scripts and lockfile in `package.json` and `package-lock.json`.
- [ ] T003 [P] Configure TypeScript compilation, Node test discovery and separate application/test outputs in `tsconfig.json`.
- [ ] T004 [P] Configure the Vite React client with Astryx: run `npx @astryxdesign/cli init` once and review its AGENTS.md guide, wire the CSS import order (theme fonts, core reset, core, theme) and the neutral-theme dark `Theme` provider in `src/ui/`, with build output to `public/`; add an `astryx` npm script per the CLI guidance. No Tailwind.

**Checkpoint**: T001 gate passed on 2026-12-15 at design level; this is not a claim that upstream features are implemented or validated. T002–T004 may start; T037–T040 remain gated on upstream implementations and validation.

## Phase 2: Foundational Read Boundary

**Purpose**: Establish shared fixtures, persisted read access and web safety before story work. Do not create an alternative producer or overwrite the upstream record schema.

- [ ] T005 [P] Write persistence/read-boundary tests for committed snapshots, append-only corrections, artifact retention, consistent reads, null metrics and restart in `tests/integration/record-store.test.ts`.
- [ ] T006 [P] Create reusable immutable fixture builders for job matrices, statuses, task bytes, condition manifests, corrections and artifacts in `tests/fixtures/jobs.ts`.
- [ ] T007 Define typed read models for jobs, task/configuration snapshots, conditions, executions, event corrections and artifacts in `src/storage/read-model.ts`, following the agreed producer contract and retaining unknown fields as incomplete.
- [ ] T008 Implement SQLite read-only queries and transactional consistent snapshots over the agreed producer schema in `src/storage/read-store.ts`; surface database errors instead of returning empty records.
- [ ] T009 Implement validated stable cursors, limits 1–200 with default 50, status filters and deterministic newest-first ordering in `src/storage/pagination.ts`.
- [ ] T010 Implement the shared React app shell with Astryx components, English text, dark-mode navigation and accessible status text in `src/ui/App.tsx`; never render task or output text as raw HTML.
- [ ] T011 Implement an Express application shell with host-loopback-only access, Host validation, no broad CORS, safe error responses and route registration in `src/web/app.ts`; support Docker port forwarding without exposing the host port publicly, and do not add state-changing report routes.

**Checkpoint**: Shared read contracts and fixture tests pass; the upstream producer is still required for real data.

## Phase 3: User Story 1 — Find Jobs That Are Running (P1) 🎯

**Goal**: Identify running and waiting work and see successful progress update without a reload.

**Independent test**: With one running and one waiting fixture, open `/jobs`, observe both statuses and a terminal event update via polling; a 3 × 2 × 5 matrix shows 30 planned, and two successes plus one failure shows 2/3 and the failure separately.

### Tests

- [ ] T012 [P] [US1] Write `GET /api/jobs?state=active` contract tests for waiting/running/cancelling, 30 planned executions, 2/3 success plus failure, the status lookup including absent IDs, cursor validation and persistence errors in `tests/integration/active-jobs-api.test.ts`.
- [ ] T013 [P] [US1] Write browser tests for status distinction, no-active-jobs state, opening a running job's detail page from the overview and polling after success, failure or terminal transition without reload; test terminal status and history link when the active list becomes empty, a still-active job disappearing due to pagination and later reaching terminal status while off-page, and status-lookup error with retry in `tests/browser/active-jobs.test.ts`.

### Implementation

- [ ] T014 [US1] Implement the active-job projection with planned count, success-only progress and separate counts for each other execution status in `src/reports/active-jobs.ts`.
- [ ] T015 [US1] Implement the read-only active-job API, `GET /api/jobs/:jobId/status` lookup JSON API in `src/web/active-jobs.ts` and the React `/jobs` page in `src/ui/pages/ActiveJobs.tsx`, plus a minimal job detail API and React page showing recorded status and progress; use accessible status labels and link to history when work ends.
- [ ] T016 [P] [US1] Implement two-second visible-page polling in the React client, status lookup for jobs missing from a refreshed page, continued checks for those confirmed active until terminal while the overview remains open, terminal-status/history display, safe React state updates and visible retry/error feedback without assuming disappearance means completion in `src/ui/hooks/useActiveJobs.ts`.
- [ ] T017 [US1] Mount the active-job and minimal job-detail routers in `src/web/app.ts` and pass T012–T013 using fixture-backed storage.

**Checkpoint**: The active overview and running-job detail are independently demonstrable against fixtures; the full US1 scenario for opening an ended job from history also requires US2's history route. Do not claim live benchmark execution.

## Phase 4: User Story 2 — Find a Finished Job and Inspect Its Results (P1)

**Goal**: Filter history and inspect each recorded execution, including failures and retained output.

**Independent test**: Seed completed, partly completed, cancelled, interrupted, running and waiting jobs; filter finished, open one job and inspect an execution's output or failure. Verify no-history and no-filter-match states differ.

### Tests

- [ ] T018 [P] [US2] Write job-history API tests for newest-first stable pagination, combined status/task-set/configuration filters, finished versus explicit completed status, exclusion of cancelling jobs from finished, invalid cursors and empty results in `tests/integration/job-history-api.test.ts`.
- [ ] T019 [P] [US2] Write job/execution detail and artifact API tests for snapshots after set changes/deletion, missing metrics, errors, safe downloads and absent IDs in `tests/integration/job-detail-api.test.ts`.
- [ ] T020 [P] [US2] Write browser tests for filtering at least 20 jobs, all ended statuses, incomplete labels, accessible output/failure, clear-filter behavior, distinct empty states and opening both `/jobs/history` and `/jobs/:jobId` through the mounted application in `tests/browser/job-history.test.ts`.

### Implementation

- [ ] T021 [P] [US2] Implement history filtering and job/execution detail reads from recorded snapshots, including paginated executions and superseding corrections, in `src/reports/job-history.ts`.
- [ ] T022 [P] [US2] Implement ordered artifact streaming with safe content type, attachment disposition and `nosniff` in `src/web/artifacts.ts`.
- [ ] T023 [US2] Implement `/jobs/history`, `/executions/:executionId` and their read-only APIs in `src/web/job-history.ts`; extend US1's `/jobs/:jobId` router in `src/web/job-detail.ts` and its read-only API to expose recorded configurations, per-problem executions, failures, corrections and nullable metrics.
- [ ] T024 [US2] Mount history and artifact routers with the fixed `/jobs/history` route before the existing `/jobs/:jobId` route in `src/web/app.ts` after T017 and pass T018–T020 with fixture-backed storage.

**Checkpoint**: US2's history queries and router can be tested with fixtures. The mounted-application browser test and full job-detail behavior depend on US1's router and mounting tasks; they do not depend on US3 data.

## Phase 5: User Story 3 — Find Accumulated Results Under Equivalent Conditions (P2)

**Goal**: Show traceable per-configuration duration summaries only for equivalent recorded inputs and conditions.

**Independent test**: Aggregate two matching jobs and inspect contributing executions; a changed model or exact task text creates a different group, a rename alone does not, and missing metadata is visible but excluded. Verify both specified median examples and exclusion counts.

### Tests

- [ ] T025 [P] [US3] Write comparison-identity tests for set ID/order/membership/exact UTF-8 bytes, rename, separate job-specific configuration snapshot IDs with identical contents, changed model/extensions/runtime/workspace/limits, hash collision verification and unknown metadata in `tests/unit/comparability.test.ts`.
- [ ] T026 [P] [US3] Write statistics tests for success-only duration, contributor count changes for new eligible versus ineligible executions, 2 s/4 s plus timeout → median 3 s, two problems × two iterations → median 4 s, min–max, per-problem counts, distinct job iterations and fewer-than-two-iteration handling in `tests/unit/duration-summary.test.ts`.
- [ ] T027 [P] [US3] Write results API contract tests for grouping, incomplete records, one primary exclusion per execution, distinct aborted status and exclusion counts, retained recorded totals versus eligible contributor counts, a visible append-only correction that reduces the eligible count without deleting evidence, traceable job/execution IDs, pagination, null metrics and read failures in `tests/integration/results-api.test.ts`.
- [ ] T028 [P] [US3] Write browser tests for group discovery, visible condition differences, per-problem breakdown, contributing execution links, exclusion reasons and no benchmark figure for one iteration in `tests/browser/results.test.ts`.

### Implementation

- [ ] T029 [P] [US3] Implement collision-safe equality over set identity, ordered problem identities/exact bytes and canonical condition bytes, excluding job-specific configuration snapshot IDs and display names but including effective configuration contents, per-execution input proof and incomplete reasons, in `src/reports/comparability.ts`.
- [ ] T030 [P] [US3] Implement finite nonnegative duration filtering, success-only median and min–max, counts by status/exclusion and distinct `(job ID, iteration)` in `src/reports/duration-summary.ts`.
- [ ] T031 [US3] Implement grouped and per-problem projections over consistent recorded data with contributor IDs, explicit incomplete observations and no invented metric values in `src/reports/results.ts`.
- [ ] T032 [US3] Implement `/results`, `/api/results` and `/api/results/:groupId` in `src/web/results.ts`, with per-execution labels, iteration counts, min–max, exclusions and navigable evidence.
- [ ] T033 [US3] Mount the results router in `src/web/app.ts` after T024 and pass T025–T028 using fixture-backed storage.

**Checkpoint**: US3's calculations and router can be tested independently against fixtures; integration with live producers remains a release gate.

## Phase 6: Cross-Cutting Verification and Release Gates

- [ ] T034 [P] Add security tests for loopback/Host validation, no permissive CORS, output escaping, safe artifact downloads and non-disclosure in application-generated errors in `tests/integration/report-security.test.ts`.
- [ ] T035 [P] Add keyboard, visible-focus, English text and narrow/desktop viewport checks across all three stories in `tests/browser/accessibility.test.ts`.
- [ ] T036 [P] Add read-side load and navigation checks for the 20-job history, paginated large matrices and the specification's navigation/time targets in `tests/integration/report-performance.test.ts`; report observed timings, not assumed success.
- [ ] T037 After features 001–004 are implemented, add producer-to-report integration tests for whole-set matrix records, Unicode/markup input, retained artifacts, restart, task-set deletion, corrections and one-action replay of recorded snapshots in `tests/integration/upstream-contract.test.ts`.
- [ ] T038 After the upstream worker exists, test two concurrent isolated workers, separate workspaces/process trees, global limit, enforced CPU/memory/PID/time limits, process-tree termination on individual abort and timeout, no worker access to the Docker socket or controller database, crash-continuation, a recorded individual abort followed by a successful execution in the same batch, and batch-boundary job cancellation including pending status, retained results, no later batch start, cancellation between batches, both serializations of concurrent cancellation and batch claim, no cancellation acknowledgment on durable write failure, and immediate cancellation of a waiting job in `tests/integration/worker-isolation.test.ts`; production job execution must still remain sequential.
- [ ] T039 After the upstream scheduler and store exist, test waiting/running/cancelling recovery, surviving-worker reconciliation, no duplicate or silent resume, disk-write failure and consistent single-file backup/restore in `tests/integration/recovery-backup.test.ts`.
- [ ] T040 After the upstream Pi adapter exists, test RPC framing, exact input proof, transformation, provider error, known provider abort recorded as `aborted`, individual abort/timeout and retained transcript with a fake Pi process in `tests/integration/pi-rpc-contract.test.ts`; require explicit authorization before any provider test that can incur charges.
- [ ] T041 Integrate the report server into the upstream pinned controller image and local deployment in `Dockerfile` and `compose.yaml`; bind the published host port to loopback, retain the data volume and reuse the upstream worker configuration.
- [ ] T042 Before release, run the documented unit, browser, Docker and recovery checks including T038's isolation, resource-limit and cancellation checks; verify dependency versions and record actual results and any unverified manual/provider checks in `specs/005-job-results-overview/verification.md`.
- [ ] T043 Obtain an independent agent/person review of changed execution isolation, credentials, concurrency, data retention and record contracts; review every added runtime and development dependency against its stated purpose, and record dependency versions, reviewers and unresolved findings in `specs/005-job-results-overview/verification.md`. No unreviewed dependency may be included at release.
- [ ] T044 Update actual startup, test and backup instructions and trusted-extension/Docker-socket warnings in `README.md` after validating them against `specs/005-job-results-overview/quickstart.md`.

## Dependencies and Execution Order

```text
T001 upstream plan/contract reconciliation
  → T002–T004 setup
  → T005–T011 shared fixtures, read boundary and web shell
  → US1 T012–T017 ─┐
  → US2 T018–T024 ─┼→ T034–T036 cross-story checks
  → US3 T025–T033 ─┘
Upstream 001–004 implementations → T037–T041 → T042–T044 → release
```

- T001 completed on 2026-12-15: producer contracts reconciled, with evidence and remaining validation prerequisites in `dependency-status.md`. T001 started no implementation; obtain authorization for further work outside feature 005.
- All stories depend on the shared read boundary, not on another story's fixtures or calculations. Their tests and separate router work can proceed concurrently once Phase 2 completes. US2's T023 extends the job-detail router created by US1's T015 and therefore follows T015. Shared `/src/web/app.ts` mounting is serialized T017 → T024 → T033; US2 and US3 isolated router tests do not require those mounting tasks. T020 may be written before implementation, but its mounted-application test runs after T017 and the route mounting in T024, as part of passing T024.
- Within each story, write its test tasks first. T014 → T015 → T017; T021/T022 → T023 → T024; T029/T030 → T031 → T032 → T033. T016 can run alongside T014/T015 after the US1 tests exist.
- T034–T036 can run concurrently after their relevant story implementations. T037–T041 require actual upstream functionality, not stubs; T042 depends on all required checks, T043 on the changes under review, and T044 on verified startup/backup behavior. Release waits for all three.

## Parallel Examples

- **US1**: After Phase 2, write T012 and T013 in parallel; after the tests exist, T016's browser polling file can be built alongside T014/T015's server projection/router.
- **US2**: After Phase 2, write T018, T019 and T020 in parallel; then implement T021 and T022 in separate files before T023.
- **US3**: After Phase 2, write T025–T028 in parallel; then implement T029 and T030 in separate files before T031.

## Implementation Strategy

1. T001 was resolved first (2026-12-15); proposed upstream plans are still not evidence of implemented or validated producer behavior.
2. Complete shared setup/read boundary, then deliver the active overview and running-job detail as a fixture-backed MVP. Validate the ended-job history scenario after US2; a fixture-backed demo is not a live benchmark release.
3. Add US2 and US3 as independent increments; serialize only their shared application wiring.
4. Connect the actual upstream producer only after its isolation, replay, retention and recovery contracts exist. Complete cross-cutting tests and independent review before end-to-end release.
