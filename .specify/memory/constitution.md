<!--
SYNC IMPACT REPORT
==================
Version change: (unratified template) → 1.0.0
Bump rationale: Initial ratification. The file was the unmodified spec-kit template with all
placeholder tokens; every principle and section is newly authored, so this is the adoption
baseline 1.0.0 rather than an amendment.

Modified principles:
  - [PRINCIPLE_1_NAME] → I. Benchmark Integrity (NON-NEGOTIABLE)
  - [PRINCIPLE_2_NAME] → II. Reproducible Runs
  - [PRINCIPLE_3_NAME] → III. Isolated Execution
  - [PRINCIPLE_4_NAME] → IV. Measure What You Claim
  - [PRINCIPLE_5_NAME] → V. Simple, Dark-Mode Web UI

Added sections:
  - Technical Constraints (was [SECTION_2_NAME])
  - Development Workflow & Quality Gates (was [SECTION_3_NAME])
  - Governance (was the GOVERNANCE_RULES placeholder body)

Removed sections: none

Templates requiring updates:
  - ✅ .specify/templates/plan-template.md — Constitution Check gates enumerated
  - ✅ .specify/templates/spec-template.md — measurement-integrity requirements made mandatory
  - ✅ .specify/templates/tasks-template.md — integrity/isolation/reporting task categories added
  - ✅ AGENTS.md — constitution recorded as normative
  - N/A .specify/templates/commands/*.md — directory does not exist in this repository
  - N/A README.md, docs/ — neither exists yet

Deferred TODOs:
  - TODO(PI_AGENT_INVOCATION): resolved by amendment 1.0.1 (2026-12-15, maintainer-approved in
    session). The entrypoint is the pinned Pi CLI 1.10.0 in RPC mode inside the Docker worker,
    as selected in specs/003-docker-pi-execution/plan.md; flags and model selection are
    captured per run in the recorded configuration.

Amendment 1.0.1 (2026-12-15):
  Version change: 1.0.0 → 1.0.1 (PATCH: clarification that does not change meaning).
  Rationale: record the Pi invocation entrypoint that feature 003's plan already selected,
  closing the deferred TODO above. No principle, constraint or gate changes; no run-record
  format exists yet, so no migration note is required.
-->

# Pi Benchmark Webtool Constitution

## Core Principles

### I. Benchmark Integrity (NON-NEGOTIABLE)

Every run in a batch MUST receive identical task input, identical agent configuration and an
identical initial workspace state. Any variation — agent identity, model, temperature, seed, tool
permissions, time budget — MUST be recorded as run metadata before the run starts.

A run missing its configuration, input hash or terminal status MUST NOT appear in aggregate
results; it may appear only in a section explicitly labelled as incomplete. Run records are
append-only: correcting or excluding a run MUST append a superseding record, never mutate the
original, and the correction MUST be visible in the report.

Rationale: the comparison is the product. A benchmark whose inputs silently differed between
agents produces confident, wrong conclusions, which is worse than producing no result.

### II. Reproducible Runs

Every run MUST be addressable by a stable run ID derived from agent identity, task identity and
iteration index. The tool MUST persist what is needed to re-inspect a run without rerunning it:
input as sent, final output, transcript or tool log, terminal status, and start/end timestamps.

Replaying a stored batch configuration MUST be a single operation from the UI. Nothing about a
run may depend on interactive setup that is not captured in the stored configuration.

Rationale: a result that cannot be re-inspected cannot be defended, and a benchmark that cannot
be replayed cannot be extended to new agents.

### III. Isolated Execution

Each agent × iteration MUST execute in its own workspace, process tree and temporary directory.
No run may read or write another run's files, and concurrent runs MUST NOT contend for the same
port, lock file or output path.

A run that crashes, hangs or is aborted MUST fail alone: the batch continues and the failure is
recorded as that run's status. The tool MUST enforce a per-run time limit and a bounded, globally
configurable concurrency limit.

Rationale: without isolation, agents influence each other's results and one failure destroys the
whole batch, so neither the comparison nor the experiment survives contact with reality.

### IV. Measure What You Claim

Each run MUST record, at minimum: terminal status (success, failure, abort, timeout), wall-clock
duration, token usage, and cost when the runtime reports it.

Aggregates MUST be reported per agent across all iterations, showing run count, median and spread.
A single iteration MUST NOT be presented as the result. Failed, timed-out and aborted runs MUST
count in aggregates with their status visible, unless the report explicitly states an exclusion
and how many runs it removed. The UI MUST NOT show a comparison figure without the iteration count
it is derived from.

Rationale: runs vary. Reporting one number, or quietly dropping the failures, converts noise into
a ranking and makes the tool worthless for its one purpose.

### V. Simple, Dark-Mode Web UI

The UI is one small web application, dark mode only: no light theme, no account system, no user
data collection, no external telemetry.

It is a thin view over persisted run data — every displayed number MUST trace to stored records,
with no recomputation that cannot be reproduced. Choose the smallest stack that satisfies these
principles; add no dependency, service or abstraction without a named requirement it satisfies.
Presentation MUST follow the Presentation Guideline in DESIGN.md: minimal text, visual results
first, evidence on demand.

Rationale: the tool exists to compare agents, not to be a product. Surface area spent on the UI is
surface area not spent on measurement correctness.

## Technical Constraints

- Runs locally on one machine. Core benchmark execution MUST NOT depend on a cloud service.
- Agent count (X) and iteration count (X) are runtime configuration with a documented default,
  never hardcoded per experiment.
- Agent execution goes through the existing Pi agent runtime. The tool MUST NOT reimplement agent
  reasoning or tool dispatch. The recorded entrypoint is the pinned Pi CLI
  (`@earendil-works/pi-coding-agent` 1.10.0) in RPC mode inside the isolated Docker worker;
  available models are retrieved from Pi, never hardcoded (amendment 1.0.1).
- Persisted run data lives in a single local store that can be exported and backed up as a plain
  file.
- No credentials in the repository; secrets are read from the environment.

## Development Workflow & Quality Gates

- Specification first: work starts from a spec under `specs/<feature>/`, and the plan records its
  Constitution Check.
- Required tests before merge: unit tests for run-record persistence and aggregation/statistics;
  an integration test proving two concurrent runs do not interfere; a test proving a crashed run
  does not abort its batch.
- Definition of done includes: run-record schema unchanged or migrated, every reported number
  reproducible from stored data, and no unreviewed dependency added.
- Every change states which principles it touches and how compliance was verified. Deliberate
  deviations are recorded in the plan's Complexity Tracking table.
- Commit per logical increment. History MUST NOT obscure a change to the run-record format.

## Governance

This constitution supersedes other practices. Where it conflicts with a template, tool default or
convention, the constitution wins and the conflicting artifact MUST be amended.

Amendments are proposed as a change to this file that includes an updated Sync Impact Report, the
version bump with its rationale, and — for any change affecting run records — a migration note for
existing data. Approval by the repository maintainer is required before merge.

Versioning follows semantic versioning: MAJOR for removal or redefinition of a principle, MINOR for
a new principle or materially expanded guidance, PATCH for clarifications that do not change
meaning.

Compliance is reviewed at two points: when a plan passes its Constitution Check gate, and at
release. An unresolved violation blocks implementation until it is fixed or explicitly justified in
Complexity Tracking. Runtime development guidance lives in `AGENTS.md`.

**Version**: 1.0.1 | **Ratified**: 2026-12-15 | **Last Amended**: 2026-12-15
