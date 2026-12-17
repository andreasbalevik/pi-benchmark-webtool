# Tasks: Simple Benchmark Web Interface

**Input**: `spec.md` and `plan.md` in this directory. This feature is presentation only; records and calculations belong to features 001–003 and reports to feature 005.

**Prerequisites**: Shared web shell (005 T010–T011), feature 001 task-set UI inputs, feature 002 setup/cancellation/replay actions, feature 005 read contract. Tests before implementation.

## Phase 1: Run setup workflows

- [ ] T001 [P] Write browser tests for run setup: saved set and configuration selectable, model and iteration shown, planned count correct, invalid input and unavailable model refused visibly in `tests/browser/run-setup.test.ts`.
- [ ] T002 Implement run setup forms over feature 002 in `src/ui/pages/RunSetup.tsx` (Astryx form components): selected set, configurations, models, iterations and matrix count before start (FR-001, FR-002, SC-002).
- [ ] T003 Implement corpus search, problem preview and task-set management screens over feature 001 in `src/ui/pages/TaskSets.tsx` (US3, FR-001).

## Phase 2: Job controls and reports

- [ ] T004 [P] Write browser tests for job controls: `cancelling` shown as active until the batch finishes then `cancelled`, individual abort labelled distinctly, replay action and unavailable-dependency refusal in `tests/browser/job-controls.test.ts`.
- [ ] T005 Implement whole-job cancellation, individual abort and one-action replay controls over feature 002 in `src/ui/components/JobControls.tsx` (FR-009, SC-007).
- [ ] T006 Register feature 005 report routes (active, history, detail, results) in the React client router without redefining their contract, with distinct empty states and successful-only progress in `src/ui/App.tsx` (FR-004, FR-005).

## Phase 3: Accessibility and viewport

- [ ] T007 [P] Write keyboard, visible-focus, status-not-by-color-only and 320/1440px viewport tests across setup, controls and reports in `tests/browser/accessibility.test.ts`.
- [ ] T008 Fix findings from T007 in the shared layout and page templates; verify English UI text with technical identifiers preserved (FR-006–FR-008, SC-004, SC-005).

**Checkpoint**: FR-001–FR-009 and SC-001–SC-007 covered through the mounted application; no interface behavior redefines producer or report contracts.
