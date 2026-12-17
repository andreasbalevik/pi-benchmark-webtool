# Feature Specification: Configure and Run a Benchmark, Then Read the Report

**Feature Branch**: `002-benchmark-run-report`
**Created**: 2026-12-15
**Status**: Draft
**Input**: User description: "I shall be able to choose a new run. Add X Pi configurations (we can reuse earlier setups). I choose a test set. I choose a model (fetched from Pi). I shall choose iterations. And press run. In the report overview I shall see the latest runs. Show the report and see the data. The same Pi configuration on the same dataset strengthens the dataset. The report shows the current run, and all runs."

## Context

A run is one benchmark: a task set (definitions from feature `001-task-sets`), a list of Pi configurations, and an iteration count. Pressing run executes every combination — each problem, against each configuration, for each iteration — and the report shows both the run in front of the user and everything run before it.

The unit that carries evidence is not a run but a pairing: the same configuration on the same task set, repeated. Repeating that pairing is what turns a handful of observations into a dataset.

A Pi configuration is a launch specification, not an abstraction over one:
`pi --no-extensions --no-builtin-tools -e ./path/to/extension.ts --model your-model`. It names a model, decides which extensions and built-in tools the agent gets, and lists the extension files it loads. Two configurations that differ in any of those are different experiments, so the invocation actually used is part of the data.

## Clarifications

### Session 2026-12-15

- Q: What happens to a run in progress when the tool stops mid-run (restart, crash, power loss)? → A: Executions in flight are recorded as interrupted and the run is marked partly completed (or interrupted if no execution was terminal; see refinement below); no work resumes automatically.
- Q: Is the Pi runtime version part of the recorded configuration? → A: Yes; the version is recorded per run and shown in the report, and executions under different versions form separate groups that are never combined into one figure.
- Q: Do executions in a run run in parallel? → A: No; one execution at a time, so recorded durations are not distorted by contention.
- Q: What language does the interface use? → A: English, with technical identifiers left in their original form.
- Q: Are runs and their outputs ever deleted? → A: No; every run and every execution output is kept permanently, with no deletion path.
- Q: When does job cancellation take effect? → A: At the active batch boundary: the current batch finishes, later batches do not start, and the user sees cancellation pending. A waiting job can be cancelled before any execution starts.
- Q: When does a job end as interrupted rather than partly completed? → A: If the tool stops before any execution of the job reached a terminal status, the job is interrupted; if at least one execution was already terminal, it is partly completed. Executions that never started remain planned (not run) in both cases. (Refined 2026-12-15 during T001 reconciliation; the mid-run clarification above is the at-least-one-terminal case.)

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Start a run from reusable configurations (Priority: P1)

A user chooses "new run", adds one or more Pi configurations by either picking a saved preset or setting one up on the spot, selects the model from what Pi offers, picks a task set, sets the iteration count, and presses run.

**Why this priority**: Nothing else in the tool produces data. This is the whole loop in one story, and it is valuable on its own the first time it is used.

**Independent Test**: With two saved presets and a task set of three problems, create a run with two configurations and five iterations, press run, and confirm thirty executions start and every one of them uses the selected model and its problem's text.

**Acceptance Scenarios**:

1. **Given** saved presets exist, **When** the user adds configurations to a new run, **Then** each preset can be added by name without re-entering its model or settings.
2. **Given** no suitable preset exists, **When** the user configures a new one during run setup, **Then** it can be saved for reuse without leaving the run setup.
3. **Given** a configuration in the run, **When** the user chooses its model, **Then** the choices are the models the Pi runtime reports as available, not a fixed list written into the tool.
4. **Given** configurations, a task set and an iteration count, **When** the user presses run, **Then** the run starts in one action and appears in the overview immediately.
5. **Given** three problems, two configurations and five iterations, **When** the run starts, **Then** exactly thirty executions are planned and the user saw that number before starting.
6. **Given** a preset whose model is no longer offered by the Pi runtime, **When** the user tries to start the run, **Then** the start is refused and the user is told which configuration and model are the problem.

---

### User Story 2 - Watch the current run and the latest runs (Priority: P2)

The user opens the report overview, sees the most recent runs with their status and progress, opens the run that is executing now, and follows the data as it arrives.

**Why this priority**: A run nobody can watch is a run nobody trusts. It is second because the run must exist before there is anything to watch.

**Independent Test**: Start a run, open the overview, and observe the run's progress change from running to completed while the per-problem and per-configuration results fill in.

**Acceptance Scenarios**:

1. **Given** several runs exist, **When** the user opens the report overview, **Then** the most recent runs are listed newest first with time, task set, configuration count, iteration count, status and progress.
2. **Given** a run is executing, **When** the user opens it, **Then** completed and remaining executions are visible per configuration and overall, and the view updates without a manual reload.
3. **Given** a completed run, **When** the user opens it, **Then** the data per problem and per configuration is visible, including the output each execution produced.
4. **Given** a run that partly failed, **When** the user opens it, **Then** the failures are visible as failures and are not counted as successes.

---

### User Story 3 - Accumulate evidence across runs (Priority: P3)

The same configuration has now been run on the same task set several times. The user switches from looking at one run to looking at that pairing across runs, retaining earlier evidence and adding new eligible observations to the sample.

**Why this priority**: This is what makes the tool a benchmark rather than a demo. It depends on runs and reports existing, so it comes last, but without it repeated runs produce disconnected snapshots.

**Independent Test**: Run the same configuration on the same set twice with five iterations each, then confirm the pairing view reports ten executions with a spread, and that the second run visibly increased the sample rather than replacing the first.

**Acceptance Scenarios**:

1. **Given** several runs share a configuration and a task set, **When** the user opens that pairing, **Then** the report shows total recorded executions and their statuses separately from each eligible condition group's contributing count, median and spread; exclusions and their reasons are visible.
2. **Given** an aggregate, **When** the user drills into it, **Then** the individual executions behind the figure are listed with which run each came from.
3. **Given** a single execution for a pairing, **When** the aggregate is displayed, **Then** it states the sample count so that one observation is never read as a result.
4. **Given** all runs are requested, **When** the user filters by task set, configuration or status, **Then** the list narrows to matching runs and still reports each run's own totals.

---

### Edge Cases

- The Pi runtime reports no models, or is unreachable: the user cannot complete model selection, and the run start is blocked with an explanation rather than a silently empty choice.
- A preset points at an extension file that no longer exists at that path: the user is told which file, and the run is refused until it is fixed or removed.
- An extension file's content changed since the preset was last used: the change is surfaced before starting, because the same invocation now describes a different agent.
- A pairing spans executions made with different extension content: they are shown as separate groups, since combining those observations mixes two experiments under one label.
- The Pi runtime is upgraded between runs: the version change is surfaced and executions under each version form separate groups, because an identical invocation on a changed runtime no longer describes the same agent.
- A saved preset's model disappears from Pi between runs: the preset is marked unavailable where it is listed, and any run containing it is refused with the reason.
- The same preset is added twice to one run: it is refused or clearly marked, since two identical columns produce duplicate data that looks independent.
- Two presets differ only by name but have identical settings: allowed, but the report shows the settings so the user can see they are the same.
- A task set is empty, deleted, or contains a problem no longer in the corpus: the run is refused or the affected executions are marked unavailable, and neither is silently skipped.
- Iterations are zero, negative or not a number: refused with a message naming the field.
- The planned matrix is very large (for example 20 problems × 6 configurations × 25 iterations): the user is warned with the execution count before starting.
- A run is cancelled while a batch is active: the run shows cancellation pending while the active batch finishes; its completed and unsuccessful executions are retained. Later batches do not start, their planned executions are recorded as cancelled, and the run ends as cancelled rather than completed.
- The tool stops mid-run — a restart, a crash, a closed lid: executions in flight are recorded as interrupted, the run is marked partly completed (or interrupted if no execution had reached a terminal status), executions never started remain planned (not run), a waiting run is retained as waiting without starting automatically after restart, and nothing is re-run behind the user's back.
- A run shows interrupted executions: they are visibly distinct from failures, since a failure is a result and an interruption is missing data.
- An individual execution crashes or exceeds its time limit: the run continues, and the run's overall status shows it is partial.
- The task set is edited or deleted after a run: the run still shows the problem text it used.
- The user opens a run while it is still executing: figures are marked as incomplete instead of being presented as final.
- Cost or token figures are absent for a model that does not report them: the field is shown as unavailable rather than as zero.
- Two runs are requested: the second waits, is shown as waiting, and does not begin until the first finishes, so it is never interleaved or blended with the first.
- A run waiting behind another is cancelled before it starts: nothing executes and it is recorded as cancelled.

## Requirements *(mandatory)*

Requirements are grouped by run setup, execution, and the two report views (the current run and everything before it). Compare `.specify/memory/constitution.md` principles I–V: the same task text per problem across every configuration and iteration (I), recorded artifacts and replay (II), isolation and limits (III), and aggregates that show sample count and spread (IV).

### Functional Requirements

**Run setup**

- **FR-001**: Users MUST be able to start a new run and select, for that run, a task set, one or more Pi configurations and an iteration count.
- **FR-002**: A Pi configuration preset MUST be named, reusable across runs, and selectable into a run without re-entering its settings.
- **FR-003**: A Pi configuration MUST capture the launch specification passed to the Pi runtime: the model, whether the runtime's own extensions are disabled, whether built-in tools are disabled, zero or more extension files to load, and any Pi packages referenced by source URL. A referenced package is fetched at its latest version during preparation, and the resolved version and commit are recorded in the snapshot.
- **FR-004**: The model choices MUST be those the Pi runtime reports as available, and the system MUST NOT present a hardcoded model list as if it were current.
- **FR-005**: When the Pi runtime reports no models or cannot be reached, the system MUST say so and MUST NOT allow a run to start.
- **FR-006**: A configuration MUST support zero or more extension files, each a path within the controller's configured mapped extension directories (host directories mounted read-only into the controller; paths outside them are refused with mapping instructions), and MUST be valid with none.
- **FR-007**: The system MUST record, for every run, the launch specification actually used per configuration, including the content of each extension file at run time and the version of the Pi runtime that executed it — so a later change to either cannot retroactively reinterpret the run.
- **FR-008**: When an extension file named by a preset is missing, or its content differs from what the preset was last used with, the user MUST be told before the run starts and the message MUST name the file. The preset records the extension digests from its last job start for this comparison; preparation always captures current content, so proceeding after the warning snapshots the changed content as a different condition.
- **FR-009**: Iterations MUST be a whole number of at least one, and every configuration in the run MUST use the same iteration count.
- **FR-010**: Before a run starts, the system MUST show how many executions it will produce, derived from problems × configurations × iterations.
- **FR-011**: The system MUST refuse to start a run when it has no configuration, no task set, an invalid iteration count, a configuration whose model is unavailable, or an extension file that cannot be read, and MUST name the condition that failed.
- **FR-012**: Starting a run MUST be one action, and the run MUST appear in the overview immediately.
- **FR-013**: The configuration recorded for a run MUST be immutable once the run starts, so editing the preset later does not change an existing run.

**Execution**

- **FR-014**: Each execution MUST pair one problem, one configuration and one iteration, and MUST record its status, start, end, duration, token usage, cost where reported, and the output produced.
- **FR-015**: Every configuration and iteration in a run MUST receive the same task text for a given problem.
- **FR-016**: A failing, timed-out or individually aborted execution MUST NOT stop its batch; its terminal status MUST be recorded and the remaining executions in that batch MUST continue. An individual abort targets only the active execution, whether the operator requests it or the provider reports it; it is recorded as `aborted` with its reason when known, and the worker process tree is stopped (feature `003-docker-pi-execution`). An otherwise finished run with unsuccessful executions MUST be marked partly completed unless a cancellation was requested.
- **FR-017**: Users MUST be able to request cancellation of a running run. The system MUST visibly mark cancellation pending, finish the active batch, retain all its execution results, prevent later batches from starting and record their unstarted executions as cancelled. The run MUST then be marked cancelled, not completed. A waiting run MUST be cancellable before any execution starts; it is then recorded `cancelled` directly and never enters `cancelling`, because no batch is active. Acceptance of cancellation and claiming the next batch MUST be serialized durably: if cancellation is accepted first, no new batch may be claimed; if a batch is claimed first, it is active even before its worker starts and MUST finish before cancellation takes effect. The system MUST NOT acknowledge cancellation if its durable write fails. If no batch is active when cancellation is accepted, no new batch may start. Cancellation of a running run is not necessarily immediate.
- **FR-018**: Progress MUST be observable while a run executes, both per configuration and for the run as a whole, counting only successfully completed executions against the planned total with every other status shown separately (feature `005-job-results-overview` FR-001).
- **FR-019**: Executions MUST run one at a time. A run started while another is executing MUST wait, be visible as waiting in the overview, and begin only when the earlier run has finished; waiting runs are claimed in the order they were durably created.
- **FR-020**: When the tool stops while a run is executing, any surviving worker MUST be reconciled before outcomes are finalized (evidence committed before the stop stands; a worker found still running is stopped and its uncommitted work is not recorded as an outcome; no duplicate worker is launched), every execution that was in flight MUST be recorded as interrupted, executions that never started MUST remain planned (not run), and the run MUST be marked partly completed — or interrupted if none of its executions had reached a terminal status. If a cancellation was pending, the run still ends partly completed or interrupted (never cancelled), unstarted executions remain planned, and the cancellation request stays in the record. The system MUST NOT resume or repeat any of this work on its own. A run that was waiting when the tool stopped MUST be retained as waiting and MUST NOT start automatically after restart; it starts only after the user explicitly reconfirms it.

**Report: current run**

- **FR-021**: The overview MUST list the most recent runs, newest first, with time, task set, number of configurations, iterations, status and progress.
- **FR-022**: Opening a run MUST show its data per problem and per configuration, including each execution's output and the launch specification its configuration used.
- **FR-023**: A run still executing MUST update its figures as executions finish, and figures derived from an incomplete run MUST be marked incomplete.
- **FR-024**: Failed, timed-out, aborted, cancelled, interrupted and not-run (planned) executions MUST be shown as such and MUST NOT be counted as successes.

**Report: all runs**

- **FR-025**: Users MUST be able to list all runs and filter them by task set, configuration and status.
- **FR-026**: Users MUST be able to view a pairing — one configuration on one task set — aggregated across every run that used it.
- **FR-027**: An aggregate MUST report the number of executions behind it together with median and spread. Duration figures MUST be calculated only from eligible successfully completed executions with a recorded duration, labelled per execution, showing contributing execution count and distinct iteration count separately; fewer than two distinct contributing iterations MUST NOT be presented as a benchmark result. A single execution MUST never be presented as a result.
- **FR-028**: An aggregate MUST group only executions whose canonical recorded conditions are identical — task-set identity and exact ordered task snapshot, effective launch specification contents (including extension content and dependency bundle), Pi runtime and worker image, baseline workspace and recorded limits. Executions under differing conditions MUST appear as separate visible groups within the pairing view, never combined into one numeric figure.
- **FR-029**: Every displayed figure MUST be traceable to the executions it derives from, including which run each came from.
- **FR-030**: Adding a run to an existing pairing MUST retain earlier observations and show the total recorded execution count and status counts separately from each figure's eligible contributor count. New eligible executions MUST increase the applicable contributor count; ineligible executions MUST remain visible with their exclusion reasons without increasing it. A visible, append-only correction that changes eligibility MAY decrease the current contributor count, while the original evidence remains retrievable.
- **FR-031**: Where a model reports no token or cost figures, the report MUST show them as unavailable rather than as zero.
- **FR-032**: Runs, their executions and their outputs MUST be kept permanently. The system MUST NOT offer a way to delete a run or the data behind it, and MUST NOT prune older runs to make room for new ones.
- **FR-033**: The user MUST be able to replay any recorded run in one action. Replay MUST create a new run from the recorded task, configuration, baseline, limit and dependency snapshots — recording the source run it came from and leaving the original unchanged — and MUST refuse with a named reason, rather than substitute current presets, task-set contents, extension files or models, when a required recorded dependency is unavailable. Replayed executions are new records; they enter the same aggregate group as the original only when their captured conditions are identical.
- **FR-034**: When executions fail, time out or are individually aborted, the scheduler MUST continue with the next planned execution and MUST retry each such slot once automatically at the end of the job. The user MUST be able to retry all not-yet-succeeded slots of an ended job in one action; each retry is a new attempt record for the slot with earlier attempts retained, and job completion, progress and aggregates use the latest attempt per slot.

### Key Entities *(include if feature involves data)*

- **Pi Configuration (preset)**: A named, reusable launch specification. Attributes: name, model, whether the runtime's extensions are disabled, whether built-in tools are disabled, extension files loaded, creation and last-used time.
- **Extension**: A local file a configuration loads. Attributes: path, and the content recorded at run time so the exact agent behind a result is identifiable.
- **Model Option**: What the Pi runtime reports as selectable — an identifier and a human-readable label. Not stored as a fixed list in the tool.
- **Run**: One benchmark attempt. Attributes: task set, the launch specifications as recorded at start, the Pi runtime version that executed them, iteration count, planned execution count, status (waiting, running, cancelling, completed, partly_completed, cancelled, interrupted; a pre-start draft is setup state, not a run status), start and end time, and the source run ID when created by replay.
- **Execution**: The smallest unit of data — one problem, one configuration, one iteration. Attributes: stable ID derived from run, job-scoped configuration snapshot, task ordinal and iteration; status (planned, running, succeeded, failed, timed_out, aborted, cancelled, interrupted — `succeeded` is the only success status), start, end, monotonic duration in milliseconds where available, token usage, cost where available, output artifact.
- **Pairing**: A configuration on a task set, used as the unit of accumulated evidence. Aggregate attributes: execution count, median, spread, contributing runs.
- **Report View**: The current run, all runs, or one pairing. Not stored data; a projection over runs and executions.

## Success Criteria *(mandatory)*

Outcomes MUST be verifiable from stored run data, and any comparison figure MUST state the
iteration count it derives from (principle IV).

### Measurable Outcomes

- **SC-001**: A user with saved presets can go from opening the application to a started run in at most five interactions and under 60 seconds.
- **SC-002**: 100% of repeated runs reuse existing presets without re-entering model or settings.
- **SC-003**: The execution count planned for a run equals problems × configurations × iterations in 100% of cases, verified on at least one non-trivial matrix.
- **SC-004**: The overview lists the 20 most recent runs within two seconds on a local installation.
- **SC-005**: 100% of figures displayed in a report can be traced to the executions behind them, including their run.
- **SC-006**: In a test with unchanged conditions, re-running a configuration on the same task set increases the applicable duration contributor count by exactly the number of new eligible executions. Ineligible new executions are shown in recorded and status counts with exclusion reasons but do not increase that contributor count. Where a figure is eligible to be shown, its spread is visible in both the single-run and pairing views.
- **SC-007**: In a cancellation test with an active batch and a later batch, cancellation is visibly pending until the active batch finishes; no execution in the later batch starts, all finished executions remain available, and the run ends cancelled. A waiting run cancels without starting an execution.
- **SC-008**: Attempts to start a run with an invalid configuration, empty task set or invalid iteration count are blocked 100% of the time with a message naming the condition.
- **SC-009**: A run whose executions partly fail is reported as partly completed in 100% of cases, with the failures visible.
- **SC-010**: The launch specification recorded for an execution reproduces the invocation that was actually run in 100% of cases, and is visible in the report.
- **SC-011**: When extension content or the Pi runtime version changes between runs, 100% of observations made under the changed content or version are kept out of figures for the original conditions and shown as separate groups, so no figure silently mixes two different agents.
- **SC-012**: Executions never overlap in time in 100% of cases; a run started during another waits and records its start when it actually begins.
- **SC-013**: 100% of interface text is English, with technical identifiers — model names, launch flags and recorded status values — left in their original form.
- **SC-014**: After any number of subsequent runs, 100% of earlier runs and outputs remain retrievable. In a test where a visible append-only correction makes a previously eligible execution ineligible, its original evidence and correction remain accessible, and the current contributor count decreases accordingly without deleting the execution from the recorded total.
- **SC-015**: Replaying a recorded run after its task set, preset or extension files changed creates a new run from the recorded snapshots with the original unchanged; replay with a required recorded dependency unavailable is refused with the reason in 100% of cases and substitutes nothing.

## Assumptions

- A Pi configuration is represented at the level of the invocation it produces: model, the disabling flags, and extension files. Arbitrary additional command-line flags are not supported.
- Extensions are files on the local machine. Their content at run time is part of what makes a configuration, since the same path can hold different code later.
- The Pi runtime version is part of what makes a run reproducible: the same invocation on a different runtime is reported as a different experiment, not assumed equivalent.
- A run covers the whole selected task set: executions = problems in the set × configurations × iterations. As defined in `001-task-sets`, the user-visible run can contain internal batches, each with one exact problem input and one configuration.
- Iterations are a property of the whole run, not per configuration, since the user sets one iteration count before pressing run.
- A run's output per execution is the agent's produced result (for a coding problem, the code it wrote). Judging whether that result is correct is out of scope; the report shows the output and the measurements.
- "New run" drafts are kept until they are started or discarded, so a half-configured run survives a reload. Drafts are setup state outside the run record: they have no snapshots or planned executions and never appear as runs until started.
- The overview shows the 20 most recent runs by default with the full history behind "all runs"; the exact default page size is a display decision.
- Executions run one at a time on the local machine. A run started during another waits rather than interleaving, so recorded durations are never measured under contention. Concurrency is not a per-run setting.
- Interface text is English. Technical identifiers — model names, launch flags, extension paths and recorded status values — keep their original form and are not translated in the report.
- Configurations and reports are shared within the single local installation, in line with the no-account rule.
- Cancelling a running run takes effect at the active batch boundary; it does not terminate the active execution or discard finished work. Executions in later batches are recorded as cancelled without starting. An individually aborted execution is recorded as aborted and its batch continues. An interruption by the tool stopping is recorded as interrupted; unfinished work does not resume automatically.
- Interrupted work is deliberately not resumed. A run that was cut short is read as partly completed (or interrupted if no execution was terminal), and the user decides whether to run again.
- Limits and related deployment settings (per-execution time/CPU/memory/PID limits, the global concurrency ceiling, locale and time zone) are controller deployment settings recorded into every run's conditions, not per-configuration preset fields; mapped corpus and extension directories are deployment settings too, but only their captured contents are recorded in conditions — mount paths are not condition identity; the production scheduler still runs one execution at a time (FR-019).
- The record is permanent. Runs accumulate, later runs add to pairings, and no earlier observation is ever removed to save space.

## Out of Scope

- Judging, scoring or ranking the quality of an execution's output.
- Compiling or testing an execution's solution against problem test cases.
- Automatic scheduling, retries of failed executions, or resuming a cancelled or interrupted run.
- Comparing pairings against each other in a dedicated comparison view; this feature aggregates a pairing, not several.
- Exporting reports or raw executions to files or external systems.
- Sharing runs, configurations or reports between installations or users.
- Deleting runs, executions or outputs. The record is permanent, so no deletion UI, no soft delete and no pruning.
- Arbitrary command-line flags beyond the model, the extension and built-in-tool disabling flags, and extension loading.
- Editing the task set or corpus from within a run or report view.
