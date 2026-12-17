# Contract: Job Overview and Results

This contract describes the local read-only reporting boundary for feature 005. UI text is English; identifiers below remain technical. All responses use UTF-8. No reporting endpoint starts, changes or deletes a job. The launcher, task sets, cancellation and one-action replay are upstream features and must validate their own commands.

## Pages

| Method and path | Behavior |
|---|---|
| `GET /jobs` | Active waiting/running/cancelling jobs and distinct empty state; updates without a manual reload. |
| `GET /jobs/history` | All jobs newest first; filter by status, task-set identity and configuration snapshot. `finished` means any ended status, not only success. |
| `GET /jobs/:jobId` | Job metadata, all problem/configuration/iteration executions, statuses and links to retained output or failures. |
| `GET /executions/:executionId` | Exact input, recorded configuration and limits, transcript/output or failure, timestamps and available metrics. Display text safely, never as trusted HTML. |
| `GET /results` | Find configuration and task-set condition groups; show observations, comparisons, provenance, exclusion reasons and links to job/execution details. |

## JSON read API

Used by the page for polling and testable reads. All collection endpoints support bounded `limit` (default 50, maximum 200) and an opaque stable cursor; invalid filters/cursors return `400`. `GET /api/jobs?state=active` returns waiting/running/cancelling; `state=finished` returns all ended states; `status` accepts one explicit job status. `taskSetId` and `configurationId` filter by recorded identity, not mutable name. Combine filters with AND. Order by creation time descending with ID as deterministic tie-breaker.

When a previously displayed active job is absent from a refreshed page, the client reads its current status before treating it as ended: pagination changes can also make a job disappear. While the overview remains open, continue checking a previously displayed job that disappears from the current page but is confirmed active until it reaches a terminal status. If terminal, show the actual status and a history link even when the active list is empty. An unavailable status lookup is an error with a retry, not evidence of completion.

- `GET /api/jobs`: `{ items: JobSummary[], nextCursor: string | null }`. A summary includes `id`, `createdAt`, recorded `taskSetId` and name, configuration count, iteration count, status, planned count and counts for each execution status. Success count is only `succeeded`. Planned/not-run, failed, timed-out, aborted, cancelled and interrupted are not success.
- `GET /api/jobs/:jobId/status`: `{ id, status }` from a committed record, for confirming active-list transitions. An unknown ID returns `404`; storage failures remain errors.
- `GET /api/jobs/:jobId`: `{ job, taskSetSnapshot, configurations, executions }` (the job object includes nullable `replayedFromJobId` provenance), with paginated executions for a large matrix. Each execution identifies task ordinal/problem ID, configuration snapshot, iteration, status, nullable duration and artifact links. Return the recorded snapshot, not today's mutable set.
- `GET /api/executions/:executionId`: execution, task and condition snapshots, nullable metrics and artifact metadata. `GET /api/executions/:executionId/artifacts/:artifactId` streams ordered artifact bytes. Set a safe content type, `Content-Disposition: attachment` for downloads and `X-Content-Type-Options: nosniff`; absent or inaccessible IDs return `404`. Do not include secrets in URLs.
- `GET /api/results`: returns discoverable condition groups and incomplete observation counts; filters select task-set and configuration identity. Each group is identified by an opaque ID derived from the comparison key: task-set ID, ordered problem identities and exact task bytes, and canonical condition bytes. Job-specific snapshot IDs, display names and corpus revision alone do not change that key. Verify candidate matches against stored bytes to handle collisions.
- `GET /api/results/:groupId`: `{ conditions, duration, perProblem, statusCounts, exclusions, contributingExecutions }`. Duration has `unit: "ms"`, `basis: "individual_execution"`, nullable `median`, `min`, `max`, `executionCount`, `distinctIterationCount` and `benchmarkEligible`. If fewer than two distinct eligible iterations contribute, the values must not be presented as a benchmark result; expose observations and counts with `benchmarkEligible: false`. Metric samples must be finite, nonnegative and recorded; do not invent zero for unavailable data. Include each contributing execution ID and job ID and link to them, with cursor pagination if needed. Status and primary exclusion counts include the scope and reason so their totals are interpretable; a single execution is counted once in primary exclusions.

Return `404` for unknown identifiers, `400` for malformed input, and `500`/`503` for persistence or readiness failures; never turn errors into empty history or a success response. Error messages must not intentionally contain credentials. Preserve null as unavailable, not zero. Counts and values are calculated from a consistent committed database snapshot.

## Equivalence and edge cases

1. Same set ID, ordered problem identities and exact task bytes, plus identical complete canonical conditions: group together; a name change alone does not split the group.
2. Different set identity, order, task bytes, model, runtime, extension/dependency bytes, effective configuration, workspace or resource limits: separate groups, with differences visible.
3. Missing/unknown condition, input proof/hash or terminal status: show as incomplete, never in a numeric group. An execution's input must match its corresponding problem snapshot; tasks in a set need not match one another.
4. 2 s and 4 s successes plus one 60 s timeout: median 3 s from two eligible executions, one excluded timeout. Two problems of 2 s and 6 s across two iterations: median 4 s per execution, four executions and two iterations, with per-problem summaries.
5. Running, waiting and cancelling have separate active states. Every ended job, including cancelled, interrupted and partly completed, appears under finished while retaining its actual status. A failed or aborted execution never increments successful progress.
6. Distinct empty states exist for no active jobs, no job history and no filter matches; the filter can be cleared. Output and retained snapshot remain accessible after task set deletion or ordinary application restart.

## Security and compatibility

Register the fixed `/jobs/history` route before `/jobs/:jobId` so `history` cannot be consumed as a job ID. Listen on host loopback; validate `Host` and state-changing `Origin` upstream, reject untrusted cross-origin access, and use no broad CORS. The report is read-only but contains potentially sensitive agent output. Escape output and task content; do not load arbitrary links or HTML from dataset/output. Pagination and error behavior are part of the contract. The local data store and backup may contain secrets emitted by an extension or model; do not claim otherwise.
