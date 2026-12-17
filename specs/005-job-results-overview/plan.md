# Implementation Plan: Jobs and Results Overview

**Branch**: `005-job-results-overview` | **Date**: 2026-12-15 | **Spec**: [spec.md](spec.md)
**Input**: Feature specification and project constitution. **Status**: Design complete; implementation and release depend on features 001–004, which are not yet implemented.

## Summary

Show waiting, running and cancellation-pending jobs, searchable finished-job history, per-execution evidence and accumulated results. A job contains every problem in the selected set × every selected agent configuration × the chosen iteration count. Internally, a constitution-compliant batch groups one exact problem input and one configuration; this does not change the user's whole-set job. `001-task-sets` was aligned with the user's confirmed decision.

Build a small local application (Express API plus a React/Astryx client) backed by persisted SQLite records. Poll active results, calculate summaries from immutable snapshots and expose links to contributing executions. Use the existing Pi runtime through isolated worker subprocesses; all task management, starting/cancellation and replay capabilities are upstream dependencies, not new report-page behavior.

## Technical Context

**Language/Version**: TypeScript, Node.js 24 LTS
**Primary Dependencies**: Express 5, React 19, Vite, Astryx `@astryxdesign/core` 0.7.25 exact with `@astryxdesign/theme-neutral` 0.7.25 (CLI 0.7.25 for docs/codemods), Pi CLI 1.10.0, Docker Engine and Compose
**Storage**: SQLite via Node `node:sqlite`

Pin Node to 24.24.0 LTS because `node:sqlite` is a release candidate (minimal deployment defaults are recorded in feature 003's plan). Pin the Pi CLI distribution initially to `@earendil-works/pi-coding-agent` 1.10.0; record the actual version and image digest for every execution. The single local SQLite store keeps append-only events, chunked retained artifacts and transactional read projections. Back up through SQLite's consistent backup API to a single file; never automatically prune records or outputs. No frontend framework, telemetry service or hosted benchmark service.
**Testing**: Node test runner for unit, persistence and protocol/API tests; browser tests for UI behavior and accessibility; Docker integration tests for runtime, recovery and isolation. Provider-backed Pi tests require an explicitly configured provider and authorization for any costs.
**Platform**: One local Docker host, loopback-only web access. Local models work without a cloud benchmark service; a selected external model provider may require network and credentials.
**Project Type**: One local web app (Express API, React/Astryx client with polling) and a trusted Docker controller.
**Performance goals**: Poll visible active jobs every 2 seconds as a design target; meet feature 005's navigation/time criteria and feature 002's report target through indexed pagination. These are unmeasured goals, not claims of achieved performance.
**Constraints**: English UI, dark mode only, Astryx as the sole component/styling system (no Tailwind), Astryx pinned exactly while in beta, no accounts/telemetry; exact task text as submitted; all jobs and outputs retained; workers sequential across jobs; configurable global upper bound; no scoring or correctness claims. Default configuration is one selected agent when an available preset can be selected without guessing, and two iterations; users can change both and must explicitly select a model when no unambiguous preset exists.
**Scale/Scope**: Single local user; initial corpus approximately 2,913 problems. Long-term history and artifacts grow without automatic deletion. Pagination, chunking, disk-capacity errors and consistent backups are required.

## Constitution Check

**Pre-research**: Passed after the user confirmed the whole-set job and authorized alignment of feature 001. That feature now defines internal batches per exact task input and configuration rather than mixing different agent configurations inside a batch. User-visible jobs remain whole-set jobs. The plan defines how to satisfy each gate; none is verified in running code.

| Principle | Design check | Verification and dependency |
|---|---|---|
| I. Benchmark Integrity | Each batch fixes exact input, configuration and initial workspace; all variations recorded. Store bytes and input proof, retain append-only evidence; unknown or transformed inputs never enter numeric aggregates. | Test Unicode, exact text, same initial workspace, snapshot changes and missing metadata. The producer in features 001–003 must enforce the contract. |
| II. Reproducible Runs | Stable execution ID is derived from job ID, job-scoped configuration snapshot ID, task ordinal and one-based iteration (data-model derivation). Persist input, output, transcript, status and times. The upstream launcher must offer one UI action replaying a recorded job and its batch configurations from snapshots, without requiring interactive reconstruction. | Test replay after set/extension changes; fail explicitly when recorded dependencies are unavailable. This replay capability is a release prerequisite and is not provided by feature 005 alone. |
| III. Isolated Execution | Separate Docker worker, workspace, process tree and temp directory per execution; per-execution time/resource limits and globally configurable positive ceiling. Scheduler also imposes a stricter ceiling of one across jobs. | Test concurrent isolation primitives even though production scheduling is sequential; test crash, timeout, cancellation, surviving worker and restart recovery. Independent review required. |
| IV. Measure What You Claim | Per-configuration duration summaries use eligible individual executions, median and min–max, explicit status/exclusion counts, contributing execution count and distinct job-iteration count. Fewer than two contributing iterations is not a benchmark figure. | Unit-test the specified examples and edge cases; verify every displayed metric traces to stored records. Runtime success does not imply solution correctness. |
| V. Simple Dark-Mode Web UI | One local app, Astryx only (user-named requirement), dark mode, no account or telemetry. Reports are computed from stored evidence; the React client polls the API. Added client complexity is accepted by the user decision and controlled by exact pins and browser tests. | UI/accessibility/traceability tests and dependency review; no real behavior has been measured. |

**Post-design**: The accepted contract distinguishes individual execution abort, after which the batch continues, from whole-job cancellation at the active batch boundary. Feature 002's specification records that decision, and the proposed upstream plans and producer contracts were fully reconciled on 2026-12-15 (T001, evidence in [dependency-status.md](dependency-status.md)); the remaining items there are validation and implementation prerequisites, not open contract questions. The constitution gate is satisfied at design level only. Execution, security, durability and usability remain unverified. If upstream cannot meet one of the above contracts, stop implementation or release and resolve the conflict rather than claiming compliance. No constitution amendment is proposed.

## Project Structure

### Planning artifacts

```text
specs/005-job-results-overview/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
└── contracts/overview.md
```

### Proposed source layout (not yet created)

```text
src/
├── web/                  # Express API, security and static hosting of the built client
├── ui/                   # React 19 + Astryx client: theme, pages, polling
├── reports/              # eligibility, aggregation and traceable summaries
├── storage/              # SQLite event log, snapshots, projections and backup
├── execution/            # upstream scheduler, Docker worker and Pi RPC adapter
└── tasks/                # upstream dataset and task-set workflow
public/                   # Vite build output served by Express
tests/
├── unit/                 # records, statistics, condition identity
├── integration/          # API, RPC, Docker, backup and recovery
└── browser/              # workflow, keyboard and viewport checks
compose.yaml              # local application, persistent data volume
Dockerfile                # pinned app and worker images as needed
```

**Structure decision**: One application and one local store. The report code has an explicit read boundary over the upstream producer's snapshots/events; it must not invent a second source of truth. The controller may access Docker Engine, but no execution worker receives the Docker socket, controller database or another worker's files.

## Delivery and Dependencies

1. Define the shared immutable producer/read model and fixtures in [data-model.md](data-model.md). The proposed plans for features 001–004 and the [producer contract](contracts/producer.md) were reconciled with it on 2026-12-15 (T001, evidence in [dependency-status.md](dependency-status.md)); fixture-based report work may start, while upstream corpus/runtime validation remains gated as recorded there. Build report calculations and pages against explicit fixtures without pretending they are live runs.
2. Provide the upstream corpus, job matrix, sequential scheduler, Pi RPC producer and retained evidence, including one-action replay. Implement and test the controller's isolation, limits, recovery, secure credential handling and consistent backup before connecting reports to real jobs. All four upstream plan wordings were aligned in T001; no application behavior has been implemented.
3. Implement [the read contract](contracts/overview.md): active polling with confirmed terminal transitions, history/filtering, detail/drill-down and condition-partitioned duration summaries. Register the fixed history route before the job-ID route. Handle missing/invalid metadata, unsuccessful executions, empty states and renamed or deleted task sets explicitly.
4. Run the checks in [quickstart.md](quickstart.md), including constitution-required concurrent isolation and crash-continuation integration tests. Security, data retention and concurrency changes require targeted tests and independent review by a second agent or person. Review and all implementation tests are pending.
5. Run `/speckit-tasks` for a task breakdown; run `/speckit-analyze` only after the resulting complete `tasks.md` exists. Do not begin upstream implementation until its validation prerequisites in dependency-status are met; feature 005 fixture work is ungated by T001.

## Risk and Complexity Tracking

| Risk or added complexity | Why needed | Constraint or simpler alternative |
|---|---|---|
| Docker worker per execution and controller Engine access | Per-execution resource limits and workspace/process separation. | A shared directory/process is not a security boundary. Engine access grants the trusted controller broad host privileges; workers do not receive the socket. |
| Complete condition manifest and append-only evidence | Prevent silent mixing and preserve audit/replay. | Names or hashes alone cannot establish identical inputs and conditions. Uncaptured extension behavior is visibly incomplete, never assumed equivalent. |
| SQLite event store plus read projection | Crash-safe records, queryable history and a consistent file backup. | Uncoordinated JSON files complicate atomic writes, filtering and backup. The SQLite API's release-candidate status is a dependency risk. |
| Provider credentials/network in a worker | Required for providers that use them. | A malicious extension can access both; only trusted extensions are supported. No claim of secure sandboxing against such code is made. |
| React/Astryx client instead of server-rendered Tailwind pages | User-named requirement (2026-12-15); Astryx requires React 19. | Exact pins (Astryx 0.7.25, React in lockfile), no Tailwind alongside it, CLI codemods for deliberate upgrades, browser/accessibility tests. Beta API changes are a recorded dependency risk. |

No deliberate constitution violation is accepted. Remaining test results, independent review and upstream implementations are pending.
