# Implementation Plan: Task Sets

**Status**: Proposed design; no implementation or test results. [Specification](spec.md). The shared producer boundary is [feature 005's data model](../005-job-results-overview/data-model.md), [producer contract](../005-job-results-overview/contracts/producer.md) and [dependency status](../005-job-results-overview/dependency-status.md). Producer contracts were reconciled with feature 005 on 2026-12-15 (T001); implementation remains gated on the validation items in dependency-status.

## Summary and technical context

Use the shared TypeScript/Node 24, Express 5, React 19/Astryx and SQLite architecture in [feature 005's plan](../005-job-results-overview/plan.md). Read a pinned local dataset revision through an explicit read-only controller mount. Store ordered, reusable sets in the shared local database; generation filters and draws distinct existing problems, presents a reviewable draft and saves only the reviewed set. No model authors problems.

## Design and producer boundary

- Index validated corpus records by `problem_id`; retain `frontend_id` and slug as corroborating identity, search by number/title/topic and filter by difficulty. Missing, duplicated or unexpectedly remapped identifiers are reported rather than resolved to another problem. One observed revision's uniqueness is not a guarantee across revisions.
- Validate the local revision against a version-1 corpus manifest before calling the corpus complete. The manifest is a deployment-supplied JSON file (path configured with the corpus mount, never stored in the corpus directory and never edited automatically) containing a format version, the operator-pinned revision identifier, the problem count and, for every `problems/*.json` file sorted by name, its SHA-256 over raw bytes plus `problem_id`, `frontend_id` and slug. Validation requires the directory to contain exactly the manifest files, every hash and identity to match, identities to be unique, and the formatter fields to have the expected types. A missing, unreadable or malformed record, or any mismatch, is reported as an incomplete corpus; pinning a new revision replaces the manifest only by an explicit operator action. No missing corpus is represented as an empty complete corpus.
- A stable set ID survives renames; duplication creates a new ID. Preserve item order, prevent silent duplicates, confirm deletion and show affected past runs before editing or deleting. Historical snapshots are not deleted or rewritten.
- Task text is produced by the versioned formatter `leetcode-task-text/v1` (UTF-8, LF newlines, no Unicode normalization): the `description` verbatim with trailing whitespace trimmed; then, for each example in order, a blank line, `Example {example_num}:` and its `example_text` verbatim with trailing whitespace trimmed; then, if constraints exist, a blank line, `Constraints:` and each constraint verbatim (trailing whitespace trimmed) on its own line. The examples and constraints sections are omitted when their lists are empty. Excluded from the sent text: title, difficulty, topics, hints, follow-ups, code snippets, solution and image data; these remain search/display or snapshot-provenance fields only. The description skeleton's own trailing example/constraint labels are retained verbatim, so labels can appear again at section heads; the output is deterministic for every problem regardless of skeleton variants, which corpus-wide validation must confirm before this feature's implementation is claimed complete. The preview displays the exact bytes the launcher will snapshot and send (markup escaped for browser display, not rewritten in the underlying text), preserving Unicode and whitespace inside the text; past inputs are never regenerated from the current corpus or a later formatter.
- Resolve all items against the pinned revision at job preparation. Return the ordered identities, manifest revision, formatter version, exact bytes and hashes to the launcher; refuse empty, unresolved, malformed or mismatched inputs. The launcher commits the snapshot and complete job matrix atomically as defined in the producer contract.

## Constitution check

| Principle | Design | Required proof |
|---|---|---|
| I | Exact ordered input snapshot and stable identities; execution producer must verify actual input. | Unicode/markup, revision change and byte-equality integration tests. |
| II | Retain job snapshot independently of set edits/deletion; replay consumes recorded snapshots. | Inspect and replay after set/corpus changes. |
| III | No execution here; worker isolation belongs to 003. | Upstream isolation checks. |
| IV | No result calculations here; preserve provenance for 005. | Producer-to-report traceability test. |
| V | Local dark-mode interface; shared stack and dependency review. | Keyboard, viewport and dependency review. |

These are design intentions, not verified passes. Producer contracts were reconciled on 2026-12-15 (T001); corpus-wide formatter/manifest validation and implementation tests remain as recorded in dependency-status.

## Structure and verification

Proposed files under `src/tasks/` cover corpus validation, set management and snapshot preparation; `src/web/` provides the forms. Unit/integration/browser tests cover all FR-001–FR-020, filtered generation including insufficient matches, identity remapping, corpus completeness, deletion confirmation and immutable snapshots. Test the specified search and generation timing targets rather than assuming them. Reuse the shared verification and release gates in [quickstart](../005-job-results-overview/quickstart.md). Task breakdown: [tasks.md](tasks.md). No implementation has been generated for this feature.
