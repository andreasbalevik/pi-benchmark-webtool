# Feature Specification: Docker Environment for Pi Benchmarks

**Feature Branch**: `003-docker-pi-execution`
**Created**: 2026-12-15
**Status**: Draft
**Input**: User description: "in the beginning we shall run this in a docker environment, and we run Pi agents with the sdk or the simplest way that requires the least."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Start a local benchmark environment (Priority: P1)

A user starts the benchmark application in a local Docker environment, supplies the required configuration without putting credentials in the repository, and opens the existing web interface.

**Why this priority**: The application needs a repeatable way to start before the user can run agents.

**Independent Test**: On a machine with Docker and the documented prerequisites, follow the startup instructions, open the application, stop and restart it, and verify that a previously stored run is still visible.

**Acceptance Scenarios**:

1. **Given** Docker and the documented prerequisites are available, **When** the user follows the startup instructions, **Then** the application becomes accessible locally and indicates when it is ready.
2. **Given** required credentials or configuration are missing, **When** the user attempts an operation that needs them, **Then** the operation is blocked with a message identifying the missing prerequisite without exposing a secret.
3. **Given** a completed benchmark record, **When** the user stops and starts the environment without deleting its persistent data, **Then** the record and its output are still available.
4. **Given** Docker is unavailable or the application cannot start, **When** the user follows the startup procedure, **Then** the failure is reported rather than presented as a ready application.

---

### User Story 2 - Execute Pi configurations in the environment (Priority: P1)

A user selects a task set, reusable Pi configurations and an iteration count as described in `002-benchmark-run-report`, then runs the benchmark in the Docker environment. The system uses the existing Pi runtime and records what actually happened.

**Why this priority**: Starting the application alone does not deliver a benchmark; the environment must execute the selected configurations and preserve the resulting evidence.

**Independent Test**: With two configurations, one available problem and two iterations, run a benchmark and verify four execution records, the selected models and extensions, identical task input for each execution, and retrievable outputs and statuses.

**Acceptance Scenarios**:

1. **Given** an available task set, Pi models and extension files, **When** the user starts a run, **Then** each problem is executed once per selected configuration and iteration, one execution at a time.
2. **Given** two executions of the same problem, **When** the user inspects their records, **Then** their task input is identical and each record identifies its configuration and Pi runtime version.
3. **Given** a configuration that disables default extensions and built-in tools and loads a specified extension, **When** it runs, **Then** the execution uses those settings and records the extension content used.
4. **Given** an extension or model is unavailable to the environment, **When** the user attempts to start a run, **Then** the system identifies the unavailable item and refuses to start rather than silently changing the configuration.
5. **Given** one execution fails or reaches its time limit, **When** the batch continues, **Then** the failed execution retains its status and the remaining executions can proceed.

---

### User Story 3 - Keep executions isolated and inspectable (Priority: P2)

The user can trust that one execution cannot modify the workspace or output of another, and can inspect the recorded input, output and status after the environment restarts.

**Why this priority**: Isolation and retained evidence prevent one agent's work from silently influencing another and make reported results auditable.

**Independent Test**: Run two executions in sequence; have the first write a marker to its workspace and verify the second starts from the same baseline without the marker. Restart the environment and inspect both records.

**Acceptance Scenarios**:

1. **Given** an execution that writes files in its workspace, **When** the next execution begins, **Then** it starts from the prescribed baseline and cannot read or change the prior execution's workspace or output.
2. **Given** an execution in progress, **When** that single execution is individually aborted (by the operator or as reported by the provider) or it exceeds its limit, **Then** its process tree is stopped, its terminal status (`aborted` or `timed_out`) is recorded, the batch continues with the next execution, and completed results are retained. Cancelling the whole run does not stop the active execution (`002-benchmark-run-report` FR-017).
3. **Given** an environment that stops during execution, **When** it starts again, **Then** the interrupted execution and partly completed or interrupted run are identifiable and no unfinished work is resumed automatically.
4. **Given** a recorded execution, **When** the user views it after restart, **Then** its task input, configuration, output or failure information, status and timestamps remain inspectable.

### Edge Cases

- A selected extension path exists on the host but is not readable from the execution environment: identify it and refuse the run; do not substitute another extension.
- The task dataset is unavailable or a selected problem cannot be resolved: refuse the run and identify the problem.
- The Pi runtime, model provider or required credentials are unavailable: report the failure; do not mark an execution as successful or silently switch models.
- An execution exhausts its permitted resources or the environment runs out of storage: surface the failure and preserve already recorded data; never prune past runs automatically.
- A user starts a second run while one is active: show it as waiting and do not overlap executions, as specified in `002-benchmark-run-report`.
- The environment is recreated or its persistent data is explicitly removed: ordinary restarts must preserve records; destructive removal is not a backup or recovery mechanism.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The application MUST be startable locally in a Docker environment using documented prerequisites and startup and shutdown steps.
- **FR-002**: The locally running environment MUST make the web interface available to the user and report startup or prerequisite failures without claiming readiness.
- **FR-003**: The environment MUST run the existing Pi agent runtime; it MUST NOT reimplement agent reasoning or tool dispatch. The choice of Pi integration method is a planning decision and MUST preserve the capabilities below.
- **FR-004**: The environment MUST support the task-set selection, Pi configurations, model selection and iteration count defined by `001-task-sets` and `002-benchmark-run-report`. Each selected problem, configuration and iteration MUST produce one planned execution.
- **FR-005**: An execution MUST honor the selected model, default-extension and built-in-tool settings, and specified extension files. Missing or unreadable inputs MUST be identified and MUST prevent the run from starting.
- **FR-006**: Each execution of a given problem in a run MUST receive identical task text and the same initial workspace state. Configuration differences MUST be recorded rather than hidden.
- **FR-007**: Each execution MUST have its own workspace, process tree and temporary directory and MUST NOT read or write another execution's files. Executions MUST run one at a time across runs.
- **FR-008**: The system MUST enforce a configured per-execution time limit and configured resource limits, stop an execution that exceeds a limit, and record its resulting status. The limits MUST be recorded with the execution. Limits and the concurrency ceiling are controller deployment settings, not per-configuration preset fields. A failed or timed-out execution MUST NOT prevent the remaining batch from continuing.
- **FR-009**: Every execution MUST have a stable deterministic identifier (run, job-scoped configuration snapshot, task ordinal and iteration; derivation in feature 005's data model) and record the input as sent, selected configuration, Pi runtime version, extension content used, output, transcript or tool log, start and end timestamps, monotonic duration in milliseconds where available (otherwise marked unavailable) and terminal status in the canonical execution statuses of feature 005's data model. Token usage and cost MUST be recorded when reported and otherwise marked unavailable.
- **FR-010**: Run records MUST be append-only. Data needed to inspect a completed execution MUST survive a normal environment stop and restart; prior records MUST NOT be automatically pruned. The local store MUST be exportable and backed up as a plain file in accordance with the constitution.
- **FR-011**: On restart after an interruption, the system MUST reconcile any surviving worker before finalizing outcomes (committed evidence stands; a still-running worker is stopped and its uncommitted work is not recorded as an outcome; no duplicate worker is launched), MUST identify in-flight work as interrupted, MUST leave executions that never started as planned (not run), and MUST mark the run partly completed — or interrupted if none of its executions had reached a terminal status. A pending cancellation does not survive interruption as `cancelled`. The system MUST NOT resume unfinished work automatically. A job waiting at the stop MUST be retained as waiting and claimed only after explicit user reconfirmation.
- **FR-012**: Credentials MUST be supplied through the environment, not committed to the repository. The application MUST NOT deliberately include credential values in its diagnostics or recorded run configuration.
- **FR-013**: The system MUST expose the model choices reported by Pi and identify a selected model or extension that is unavailable inside the environment before starting a run.
- **FR-014**: The runtime method chosen in planning MUST support individual abort, whole-run cancellation at the batch boundary, failure reporting and the recorded evidence specified here and in `002-benchmark-run-report`; simplicity MUST NOT override these requirements or the constitution.

### Key Entities

- **Benchmark environment**: The local Docker-based application environment, its available Pi runtime and the durable data needed across restarts.
- **Run**: A selected task set, configuration snapshots and iteration count, with progress and terminal state as defined in `002-benchmark-run-report`.
- **Execution**: One problem, configuration and iteration, with an isolated workspace, resource limits and an inspectable record.
- **Persistent run record**: The input, configuration, runtime and extension identities, output or failure information, measurements and status needed to inspect an execution later.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A user following the documented instructions can start the application and open its interface in under 10 minutes on a machine with the stated prerequisites and required resources already available.
- **SC-002**: For a run with one problem, two configurations and two iterations, all four planned executions have distinct records containing their configuration and terminal status.
- **SC-003**: In a two-execution isolation test, a marker written by the first execution is absent from the second execution's initial workspace, and neither execution can modify the other's files.
- **SC-004**: After a normal stop and restart, 100% of records and outputs from completed test executions are still inspectable.
- **SC-005**: In tests of missing credentials, model and extension, 100% of affected starts are blocked or reported as failures, with the cause identifiable and no silent substitution.
- **SC-006**: In a batch with one forced failure or timeout and at least one subsequent execution, the failure is visible and the subsequent execution reaches its own terminal status.
- **SC-007**: For 100% of completed test executions, the stored task input matches what was sent and the recorded configuration identifies the runtime and extension content used.

## Assumptions

- Initial deployment is local to one machine. Docker is the requested environment; the exact container layout and the choice between Pi SDK and another supported invocation are deferred to the technical plan; the plan has selected the pinned Pi CLI in RPC mode (plan below). Dataset and extension host directories are available only through configured read-only controller mounts; workers receive captured snapshots, never host mounts.
- The benchmark configuration and reporting workflows are defined by `001-task-sets` and `002-benchmark-run-report`; this feature supplies their execution environment rather than replacing them.
- Dataset and extension files must be made available to the environment. How the user supplies host paths and how they map into the environment is a planning decision; missing paths are errors, not permission to alter the configuration.
- Model providers may require configured credentials and network access. The application does not require an additional hosted benchmark service.
- A normal stop and restart preserves the configured persistent store; explicit deletion of that store is outside the ordinary lifecycle and must not be performed without approval.

## Out of Scope

- Choosing or implementing the integration method in this specification; the plan will select the least complex method that satisfies the required Pi configuration and evidence.
- Distributed deployment, multiple users or remote benchmark workers.
- Scoring solutions, executing solution test cases, or adding new task sources.
- Deleting stored run history or resuming an interrupted run.
