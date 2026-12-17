# Feature Specification: Find Jobs and Their Results

**Feature Branch**: `005-job-results-overview`
**Created**: 2026-12-15
**Status**: Draft
**Input**: User description: "we shall show jobs that are running, and easily find jobs that are finished, and easily find results for that job, and easily find the total result on larger datasets where the conditions are equal"

## Clarifications

### Session 2026-12-15

- Q: Can accumulated results combine observations from different task sets? → A: No. Accumulation is limited to the same, unchanged task set under equivalent conditions.
- Q: Does a job cover one problem or the whole selected task set? → A: The whole set: every problem is run for every selected configuration and iteration.
- Q: How are failures and timeouts treated in the duration summary? → A: Calculate it from successfully completed executions only; show the count and reason for excluded executions.
- Q: Which jobs does the finished-jobs filter show? → A: All jobs that have ended, including cancelled, interrupted and partly completed jobs; specific statuses remain separately filterable.
- Q: How is overall duration calculated for a multi-problem task set? → A: Use the median of all eligible completed problem executions, with a breakdown per problem.
- Q: How is job progress counted? → A: Count only successfully completed executions against the planned total; show failures and timeouts separately.
- Q: How is a requested cancellation shown? → A: The job remains active as cancelling until its active batch finishes; the finished filter includes it only after it ends.

## User Scenarios & Testing *(mandatory)*

A **job** is a benchmark run as defined in `002-benchmark-run-report`. It covers the whole selected task set: every problem is run for every selected Pi configuration and iteration. An **execution** is one problem, one configuration and one iteration within that job. This feature makes jobs and their results easy to find; it does not change how jobs are started or executed.

### User Story 1 - Find jobs that are running (Priority: P1)

A user opens the job overview to see active work, its progress and its current status without searching through finished jobs.

**Why this priority**: The user needs to know whether a requested benchmark is running, waiting or has encountered a problem.

**Independent Test**: With a running job and a waiting job, open the overview and observe the running job's progress update as an execution completes.

**Acceptance Scenarios**:

1. **Given** a running job and a waiting job, **When** the user opens the overview, **Then** both are identifiable by status and the running job shows completed and planned execution counts. A job with three problems, two configurations and five iterations has 30 planned executions.
2. **Given** a job is running, **When** another execution reaches a terminal status, **Then** the overview updates its progress without a manual reload.
3. **Given** there are no running or waiting jobs, **When** the user opens the overview, **Then** it clearly says there are no active jobs.
4. **Given** a job finishes or is interrupted, **When** its status changes, **Then** the overview shows the new status and it can be opened from the history.
5. **Given** a job planned for three executions with two successful and one failed, **When** the user views its progress, **Then** it shows two successfully completed of three planned and one failure; it does not count the failure as a success.

### User Story 2 - Find a finished job and inspect its results (Priority: P1)

A user finds a previous job in the history, opens it and sees its recorded results, including unsuccessful executions.

**Why this priority**: A job overview is useful only if the user can quickly reach and understand the results of a specific job.

**Independent Test**: With completed and partly completed jobs in history, filter by status, open one job and inspect an execution's output or failure information.

**Acceptance Scenarios**:

1. **Given** previous jobs, **When** the user opens history, **Then** they are listed newest first with time, task set, configuration count, iteration count, status and progress.
2. **Given** a completed job among jobs with other statuses, **When** the user filters for completed jobs, **Then** the completed job is listed and jobs with other statuses are excluded from that filtered list.
3. **Given** a job in the overview or history, **When** the user opens it, **Then** results are shown per problem and configuration, with each execution's status and output or failure information accessible.
4. **Given** a partly completed, cancelled or interrupted job, **When** the user opens it, **Then** its incomplete state and affected executions are clearly identified; they are not counted as successful.
5. **Given** no jobs match a filter, **When** the user views the results, **Then** the interface states that no jobs match and allows the filter to be cleared.
6. **Given** completed, partly completed, cancelled, cancelling, running and waiting jobs, **When** the user filters for finished jobs, **Then** the completed, partly completed and cancelled jobs are shown with their individual statuses, while cancelling, running and waiting jobs are excluded.

### User Story 3 - Find accumulated results under equivalent conditions (Priority: P2)

A user finds the accumulated observations for a Pi configuration and task data that meet the same conditions, then inspects the individual jobs and executions behind the figures.

**Why this priority**: Repeated comparable observations provide more evidence than a single job, but unrelated experiments must not be silently combined.

**Independent Test**: With two jobs using the same configuration and unchanged task set, open their combined results and verify the contributing executions, counts and source jobs. Add a third job with a changed model and verify its observations are not silently combined with the first two.

**Acceptance Scenarios**:

1. **Given** two jobs with the same configuration and unchanged task set, **When** the user opens their accumulated results, **Then** the contributing executions and source jobs are accessible.
2. **Given** observations with different recorded model, extension content or Pi runtime version, **When** the user inspects accumulated results, **Then** those differences are visible and their observations are not combined into the same figure.
3. **Given** an aggregate with completed and unsuccessful executions, **When** the user views a numeric summary, **Then** its sample count, status counts and any exclusions are visible.
4. **Given** fewer than two eligible iterations, **When** the user opens the summary, **Then** individual observations and their count are visible but a single iteration is not presented as a benchmark result.
5. **Given** jobs using different task sets, or the same set before and after its membership, order or task text changes, **When** the user views accumulated results, **Then** those jobs are not combined into the same figure.
6. **Given** a renamed task set with the same identity and unchanged recorded membership, order and task text, **When** the user views its accumulated results, **Then** the rename alone does not separate otherwise equivalent observations.
7. **Given** two successfully completed executions lasting 2 and 4 seconds and one timed-out execution lasting 60 seconds, **When** the user views the duration summary, **Then** the median is 3 seconds based on two executions and the one excluded timeout is shown.
8. **Given** two problems taking 2 and 6 seconds respectively in each of two iterations, **When** the user views their overall duration summary, **Then** it shows a median of 4 seconds per execution from four executions across two iterations, and the per-problem summaries remain accessible.

### Edge Cases

- No jobs have been run: the overview and history explain that there are no jobs yet.
- A job is waiting behind another: it is distinguished from an actively running job.
- A job or execution is interrupted, cancelled, fails or times out: its status remains visible and is not reported as success.
- A task set is edited, or a problem's content changes between jobs: the report must use recorded task inputs, not the current set name alone, to assess comparability.
- A configuration is renamed without changing its recorded settings: its label alone is not evidence of a new or equivalent experiment.
- Required comparison metadata is missing: affected executions are shown as incomplete and are not silently included in aggregates.
- Cost or token data is unavailable: the report shows it as unavailable, not zero.

## Requirements *(mandatory)*

### Functional Requirements

**Find and inspect jobs**

- **FR-001**: The system MUST show running, waiting and cancellation-pending jobs in the overview, distinguish their statuses and show successfully completed and planned execution counts. Only successfully completed executions count as completed; failures, timeouts, aborts, cancelled and interrupted executions MUST be shown separately by status. The planned count is the number of problems in the selected set multiplied by the number of configurations and iterations.
- **FR-002**: While a job is running, its displayed progress and status MUST update without manual reload. Waiting and terminal jobs MUST be displayed according to their recorded status.
- **FR-003**: The user MUST be able to open a history of all jobs, sorted newest first, and filter it by status, task set and configuration. A finished-jobs filter MUST include every job that has ended, including completed, partly completed, cancelled and interrupted jobs, and exclude running, waiting and cancellation-pending jobs; filtering by a specific status MUST remain available.
- **FR-004**: Each history entry MUST show its time, task set, configuration count, iteration count, status and progress, and link to that job's results.
- **FR-005**: A job's results MUST show its recorded configuration and per-problem, per-configuration executions, including each execution's status and accessible output or failure information.
- **FR-006**: The interface MUST distinguish failed, timed-out, aborted, cancelled and interrupted executions from successful executions and mark incomplete jobs or figures as incomplete.
- **FR-007**: Empty active-job lists, empty history and filters with no matches MUST be identified as distinct empty states; a user MUST be able to clear a filter.

**Find accumulated results**

- **FR-008**: Users MUST be able to find accumulated results for a configuration and its task data and inspect the jobs and executions contributing to each figure.
- **FR-009**: Accumulated results MUST combine only jobs using the same task-set identity and an unchanged recorded task-set snapshot: the same ordered problem identities and exact task text. Jobs from different sets or changed snapshots MUST NOT be combined into the same figure. A rename alone MUST NOT change eligibility. Jobs without the recorded set identity or snapshot MUST be shown as incomplete and MUST NOT enter aggregates.
- **FR-010**: A figure MUST NOT combine executions with different recorded models, extension content or Pi runtime versions. Differences MUST be visible rather than silently averaged together.
- **FR-011**: Equivalence MUST use recorded inputs and configuration rather than mutable set or preset names. Executions missing configuration, input hash or terminal status MUST appear only as incomplete and MUST NOT enter aggregate results.
- **FR-012**: Each aggregate MUST identify its metric and display the number of contributing iterations, the median and a stated measure of spread. A single iteration MUST NOT be presented as a benchmark result. For overall duration across a task set, the median and spread MUST be calculated over all eligible individual problem executions, labelled per execution, with the number of contributing executions and distinct job iterations shown separately. The report MUST also provide duration summaries per problem.
- **FR-013**: The report MUST show counts by execution status. Duration summaries MUST include only successfully completed executions with a recorded duration and MUST state the number and reasons for excluded executions, including failures, timeouts, cancellations, abortions and unavailable durations. Interrupted or otherwise incomplete executions MUST be shown separately. Successful completion means the agent finished without an execution error; it does not assert that its solution is correct. Other numeric figures MUST state any exclusions and the number excluded.
- **FR-014**: Token usage or cost that was not reported MUST be shown as unavailable, not zero. Every displayed figure MUST be traceable to its stored contributing executions.

### Key Entities

- **Job**: A benchmark run with a task-set snapshot, configuration snapshots, iteration count, progress and status.
- **Execution**: A recorded problem, configuration and iteration within a job, with its input, measurements, status and output or failure information.
- **Accumulated result**: A report over comparable recorded executions for the same unchanged task set and configuration, including the selected metric, sample count, spread, status counts, exclusions and links to source jobs and executions.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In a test containing one running and one waiting job, a user can identify both statuses and open the running job from the overview in at most two navigation actions.
- **SC-002**: In a history of at least 20 jobs, a user can filter for completed jobs and open a selected job's results in under 30 seconds.
- **SC-003**: In a test with two comparable jobs, 100% of displayed aggregate figures link to their contributing executions and identify the number of iterations used.
- **SC-004**: In tests where the model, extension content or runtime version changes, 100% of affected observations are kept out of figures for the original conditions.
- **SC-005**: In a job containing a forced failure, the failed execution is visibly identified in both job detail and aggregate status counts; any exclusion from a numeric figure states how many were excluded.
- **SC-006**: In tests with no active jobs, no history and no filter matches, each state is distinguishable and no empty state is presented as an error.
- **SC-007**: In tests with different sets and with changed membership, order or task text in the same set, none of the affected jobs is combined into a figure for the original set snapshot. A rename alone does not separate otherwise equivalent observations.
- **SC-008**: For successful durations of 2 and 4 seconds and a timeout of 60 seconds, the duration median is 3 seconds from two executions, and the one excluded timeout is reported.
- **SC-009**: In a test with completed, partly completed, cancelled, cancelling, running and waiting jobs, the finished-jobs filter shows every ended job and no cancelling, running or waiting job; each shown status remains visible.
- **SC-010**: For two problems taking 2 and 6 seconds in each of two iterations, the overall duration median is 4 seconds per execution, the report shows four contributing executions and two iterations, and results per problem are accessible.
- **SC-011**: For a job with three planned executions, two successful and one failed, progress shows two of three successfully completed and one failure.

## Assumptions

- A job is the same user-visible run described in `002-benchmark-run-report`, not an additional scheduling or execution entity.
- Existing rules apply: one execution at a time, a later job waits, reports use persisted data, and past runs are not deleted.
- Accumulation requires the same task-set identity and unchanged ordered problem identities and exact task text. It does not combine different sets, even if they contain some of the same problems.
- Recorded model, extension content, Pi runtime version and exact task input are minimum comparability checks; other recorded conditions that can affect an experiment must also be considered under the constitution. The plan must specify how to handle their equality and missing values.
- Durations, token use and reported cost are measurements; this feature does not judge whether a generated solution is correct.
- A job covers the whole selected task set, as clarified above. `001-task-sets` defines internal batches with one problem input and one agent configuration; the user-visible job can contain several batches.

## Out of Scope

- Starting, changing, cancelling or resuming jobs; these behaviors are defined by other specifications.
- Scoring or testing solutions, creating tasks, or importing other datasets.
- Deleting job history, exporting reports or sharing results across installations.
