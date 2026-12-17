# Feature Specification: Simple Benchmark Web Interface

**Feature Branch**: `004-simple-web-interface`
**Created**: 2026-12-15
**Status**: Draft
**Input**: User description: "bruke kun tailwindcss, enkleste web rammeverk"

**Update 2026-12-15**: The user decided the interface SHALL use [Astryx](https://github.com/meta/astryx) (`@astryxdesign/core` with the neutral theme). This supersedes the Tailwind-only constraint below; React 19 with Vite is the client stack, Express remains the local server and API. Astryx is pinned exactly (0.7.25 at decision time) because it is in beta.

## User Scenarios & Testing *(mandatory)*

The input adds technology constraints to the existing web application rather than requesting new benchmark functionality. The scenarios below use the workflows described in `001-task-sets` and `002-benchmark-run-report`.

### User Story 1 - Configure a benchmark (Priority: P1)

A user opens the local application, chooses a saved task set, adds Pi configurations, selects models and iterations, and starts a run.

**Why this priority**: The primary purpose of the interface is to let the user start a benchmark without manually assembling commands.

**Independent Test**: With a saved task set and Pi configuration available, configure and start a run from the interface, then verify that its recorded configuration matches the selections.

**Acceptance Scenarios**:

1. **Given** a saved task set and configuration, **When** the user selects them and a valid iteration count, **Then** the interface shows the planned execution count and allows the run to start.
2. **Given** an invalid iteration count or an unavailable selected model, **When** the user attempts to start, **Then** the interface identifies the problem and does not start the run.
3. **Given** a run has started, **When** the user opens the overview, **Then** its status and progress are visible.
4. **Given** the application is open, **When** the user navigates the setup and report controls with a keyboard at desktop or narrow width, **Then** focus is visible and every control and report field is reachable.
5. **Given** the application is open, **When** the user inspects the interface, **Then** it uses dark mode and English, preserves technical identifiers, and does not require an account.

### User Story 2 - Inspect current and past results (Priority: P2)

A user opens the recent-run overview, inspects a run and its individual outputs, and views accumulated observations for a configuration and task set.

**Why this priority**: The user needs to see what happened and understand the evidence behind each aggregate.

**Independent Test**: With two stored runs for the same configuration and task set, open both a run detail and their aggregate, and trace an aggregate to its contributing executions.

**Acceptance Scenarios**:

1. **Given** stored runs, **When** the user opens the overview, **Then** recent runs are shown newest first with their status and progress.
2. **Given** a running or partly failed run, **When** the user opens its report, **Then** progress updates without manual reload and failures are visibly distinct from completed executions.
3. **Given** an aggregate, **When** the user opens its contributing executions, **Then** the sample count and source runs are visible; a single observation is not presented as a result.

### User Story 3 - Find and manage a task set (Priority: P3)

A user searches the problem dataset and creates or edits a reusable task set for a later run.

**Why this priority**: Reusable task sets make benchmark setup repeatable; their detailed behavior is specified separately in `001-task-sets`.

**Independent Test**: Find a problem, add it to a named set, and verify that the set is available when configuring a run.

**Acceptance Scenarios**:

1. **Given** the dataset is available, **When** the user searches for a problem, **Then** matching problems can be inspected and added to a set.
2. **Given** a saved set, **When** the user opens run setup, **Then** it is available for selection.

### Edge Cases

- No runs exist: the overview says there are no runs rather than showing an unexplained empty table.
- No matching problems or models are available: the interface states the condition; an unavailable selection cannot be used to start a run.
- A run is waiting, interrupted or partly failed: its status is shown accurately and incomplete data is not presented as final.
- Cancellation is pending (`cancelling`) or a single execution was individually aborted: the interface shows `cancelling` as an active state distinct from finished jobs, and labels individual abort distinctly from whole-job cancellation; neither is presented as immediate whole-job termination.
- A user navigates with a keyboard: interactive controls remain reachable and their focus is visible.
- At a narrow viewport, the user can still reach controls and read run data without losing content.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The interface MUST provide the task-set, run-setup and report workflows specified in `001-task-sets` and `002-benchmark-run-report`; it MUST NOT change their underlying benchmark records or calculations.
- **FR-002**: Run setup MUST show the selected task set, configurations, models, iteration count and planned execution count before the user starts a run.
- **FR-003**: The interface MUST identify invalid input and unavailable models or task sets and MUST NOT represent a refused start as a started run.
- **FR-004**: The interface MUST show recent and historical runs, their statuses and progress, and allow users to inspect individual execution outputs and the data behind aggregates.
- **FR-005**: Each comparison figure MUST show its iteration count and be traceable to stored execution records. Reports MUST show failures and exclusions as required by constitution principle IV.
- **FR-006**: The application MUST use dark mode only, have no accounts or external telemetry, and use English for interface text while retaining technical identifiers in their original form.
- **FR-007**: All controls in these workflows MUST be operable by keyboard, have a visible focus indicator, and communicate status without relying on color alone.
- **FR-008**: At viewport widths of 320 CSS pixels and above, users MUST be able to reach all controls and read all report data; horizontally scrollable tables are acceptable.
- **FR-009**: The interface MUST expose whole-job cancellation with its pending (`cancelling`) state and batch-boundary effect, and MUST label an individual execution abort distinctly from whole-job cancellation. It MUST provide one-action replay of a recorded run from its snapshots (`002-benchmark-run-report` FR-033), reporting unavailable recorded dependencies instead of substituting current presets, sets or files.

### Technical Constraints

- Astryx (`@astryxdesign/core`, neutral theme, dark scheme only) is the sole component and styling system. The plan MUST NOT introduce Tailwind or a second styling framework. Astryx packages and React are pinned exactly in the lockfile because Astryx is in beta; upgrades are deliberate and use the Astryx CLI codemods with browser tests.
- The plan MUST choose the simplest web framework that supports the specified workflows, live progress, local deployment and constitution. It MUST explain the choice against viable simpler alternatives; no specific framework is selected by this specification.
- The application runs in the local Docker environment described in `003-docker-pi-execution`. Execution isolation, persisted records and resource limits remain governed by that feature and the constitution.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In a test with an existing task set and configuration, the user can start a run in under 60 seconds without entering task text manually.
- **SC-002**: In a test run, the task set, configurations, models, iteration count and planned execution count displayed before starting match the stored run configuration in 100% of cases.
- **SC-003**: In a report test with at least two runs, every displayed comparison figure can be traced to its contributing executions and shows its iteration count.
- **SC-004**: A user can complete run setup, open a report and navigate back using only a keyboard, with a visible focus indicator at every step.
- **SC-005**: At widths of 320 and 1440 CSS pixels, all run-setup controls and report data are reachable and readable without clipping content.
- **SC-006**: In a run with a forced failure, the report identifies the failed execution and does not display it as successful.
- **SC-007**: In a cancellation test, the interface shows the run as cancelling (active, not finished) until its active batch finishes, then as cancelled; an individual abort is shown as that execution's aborted status with the batch continuing.

## Assumptions

- This specification constrains the presentation of existing workflows; it does not redefine their data, execution or reporting rules.
- A run covers the whole selected task set for every selected configuration and iteration, as agreed and recorded in `001-task-sets`, `002-benchmark-run-report` and `005-job-results-overview`. The interface shows the resulting planned execution count.
- Report pages consume the read contract in `005-job-results-overview` (canonical statuses, finished-filter definition, successful-only progress, pagination and error behavior); this interface does not redefine them.
- The original "only Tailwind CSS" instruction was superseded on 2026-12-15 by the user decision to use Astryx; the underlying intent (one styling system, simplest workable framework) is preserved by using Astryx alone without Tailwind.
- Local, single-user operation and dark mode follow the constitution. The interface language follows the clarification recorded in `002-benchmark-run-report`.

## Out of Scope

- Changing task-set selection, agent execution, aggregation or retention semantics.
- Choosing the web framework in the specification or prescribing an architecture before planning.
- Adding accounts, a light theme, telemetry, solution scoring or new task sources.
