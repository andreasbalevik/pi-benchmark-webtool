# Tasks: Task Sets Built From the LeetCode Problems Dataset

**Input**: `spec.md` and `plan.md` in this directory; shared contracts in `specs/005-job-results-overview/data-model.md` and `contracts/producer.md`.

**Prerequisites**: Shared project setup exists (feature 005 tasks T002–T004). Corpus is pinned and validated with `data/corpus-manifest.json` and `scripts/corpus.py` (see `data/README.md`). Tests are written before implementation for each story.

## Phase 1: Corpus access

- [ ] T001 [P] Write unit/integration tests for manifest v1 validation: exact file set, per-file SHA-256, unique `problem_id`/`frontend_id`/slug, malformed record reported as incomplete corpus in `tests/unit/corpus-manifest.test.ts`.
- [ ] T002 Implement corpus loading and manifest validation over the read-only corpus mount in `src/tasks/corpus.ts`; report corpus state (available, problem count, revision) and never present a missing or partial corpus as complete (FR-001, FR-003).
- [ ] T003 [P] Write tests for identity binding: `problem_id` canonical, `frontend_id`/slug corroborating, mismatch or duplicate refused without resolving another problem in `tests/unit/corpus-identity.test.ts`.
- [ ] T004 Implement problem index and search by number, title and topic with difficulty filter in `src/tasks/search.ts` (FR-002, FR-004); preserve non-ASCII and non-breaking spaces in search and display (SC-006).

## Phase 2: Task text and preview

- [ ] T005 [P] Write formatter tests for `leetcode-task-text/v1` against corpus fixtures: description preservation, example/constraint sections, empty lists omitted, byte equality with `scripts/corpus.py` output in `tests/unit/task-text.test.ts`.
- [ ] T006 Implement the `leetcode-task-text/v1` formatter and exact-byte preview in `src/tasks/task-text.ts`; the preview shows the exact UTF-8 bytes the launcher snapshots (FR-005, FR-007).
- [ ] T007 Write snapshot-preparation tests: ordered identities, manifest revision, formatter version, bytes and hashes returned; empty, unresolved, malformed or mismatched items refused in `tests/integration/snapshot-preparation.test.ts`.
- [ ] T008 Implement job-preparation resolution of a whole set against the pinned revision in `src/tasks/snapshot.ts`, returning the ordered snapshot input to feature 002's launcher (FR-006, FR-009).

## Phase 3: Task set management (US2)

- [ ] T009 [P] Write tests for create, rename, reorder, add, remove, duplicate and confirmed delete, including duplicate-item prevention and history surviving set deletion in `tests/integration/task-sets.test.ts`.
- [ ] T010 Implement task set persistence (stable set ID, ordered items, no silent duplicates) in `src/tasks/task-sets.ts` (FR-010–FR-015).
- [ ] T011 Implement the set management and problem preview UI in `src/ui/pages/TaskSets.tsx` (with feature 004), showing past-run usage before edit or delete.

## Phase 4: Automatic generation (US3)

- [ ] T012 [P] Write generation tests: X distinct problems matching difficulty/topic filters, fewer-available reporting, no filter-violating padding, reviewable draft, nothing stored on empty result in `tests/integration/generation.test.ts`.
- [ ] T013 Implement filter-then-draw generation with a reviewable draft (swap, remove, add) that stores only the reviewed concrete ID list in `src/tasks/generation.ts` (FR-016–FR-020).

**Checkpoint**: FR-001–FR-020 covered by tests; snapshot output is consumed by feature 002 without regeneration.
