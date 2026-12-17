# Feature Specification: Task Sets Built From the LeetCode Problems Dataset

**Feature Branch**: `001-task-sets`
**Created**: 2026-12-15
**Status**: Draft
**Input**: User description: "I shall be able to pick tasks from [the leetcode-problems dataset], or generate a task set automatically that can be reused. Task sets shall be administrable." Corpus: the [neenza/leetcode-problems](https://github.com/neenza/leetcode-problems) dataset — 2,913 problems as JSON, one file per problem plus `merged_problems.json`.

## Context

A task is one LeetCode problem taken from the dataset. A task set is a named selection of X problems from that dataset. The user either picks problems into a set by hand, or has X problems drawn automatically under criteria, and then reuses the set for benchmark runs of X agents over X iterations.

The corpus is externally maintained, so a problem's text can change or disappear between dataset revisions. A benchmark still has to know exactly which text each agent received.

## Clarifications

### Session 2026-12-15

- Q: Does a benchmark run one problem or the entire selected set? → A: One job runs every problem in the set against every selected agent configuration for the chosen number of iterations. Internally, each batch contains one exact problem input and one configuration.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Pick problems into a reusable set and run it (Priority: P1)

A user searches the dataset for problems, adds the ones they want into a named set, then selects the set for a benchmark run. Every problem is run against every selected agent configuration for the chosen number of iterations. The set can be selected again later without searching for its problems again.

**Why this priority**: A benchmark is only comparable if the task is fixed and reusable. Search-and-select plus a named selection is the entire minimum value of this feature; everything else builds on it.

**Independent Test**: Create a set with three problems, select two agent configurations and five iterations, start a job, and confirm that 30 executions are planned and each problem's exact text reaches each configuration in every iteration without manual copying.

**Acceptance Scenarios**:

1. **Given** the dataset is available, **When** the user searches by title, problem number or topic, **Then** matching problems are listed with number, title, difficulty and topics.
2. **Given** a search result, **When** the user opens a problem, **Then** the user can read the statement, examples and constraints as they will be presented to an agent, before selecting it.
3. **Given** an open problem, **When** the user adds it to a set, **Then** it appears as an item in that set and no copy of the statement is stored by the user.
4. **Given** a set containing problems, **When** the user selects the set for a job, **Then** every problem is planned for every selected configuration and iteration.
5. **Given** a job that used a problem, **When** the user views the job later, **Then** the exact task text sent is retrievable, regardless of what the dataset or the set looks like at that time.
6. **Given** a set with several items, **When** the user starts a benchmark, **Then** all items are included and the user can inspect the set and planned execution count before starting.

---

### User Story 2 - Manage task sets (Priority: P2)

A user creates, names, edits, reorders, duplicates and deletes task sets, and adds or removes problems within them, as their benchmark interests change.

**Why this priority**: Without management the user accumulates one-off selections and reuse collapses. It is second because a single working selection already delivers the benchmark, while management makes it sustainable.

**Independent Test**: From the interface alone, create a set, add three problems, reorder them, remove one, duplicate the set, rename both, delete one — and confirm past runs still display the problem text they used.

**Acceptance Scenarios**:

1. **Given** no set exists, **When** the user creates one with a name, **Then** it is stored and available for selection.
2. **Given** an existing set, **When** the user reorders, removes or re-adds items, **Then** the set's order and membership reflect the change immediately and no recorded run changes.
3. **Given** two sets, **When** the user duplicates one, **Then** the copy has the same items in the same order and later edits to either set do not affect the other.
4. **Given** a set used by earlier runs, **When** the user deletes it, **Then** the user must confirm, and those runs still display the text they used.
5. **Given** a problem already in a set, **When** the user tries to add it again, **Then** the duplicate is either prevented or clearly flagged, and the set never silently contains two identical items that look the same.
6. **Given** a set, **When** the user renames it, **Then** the new name appears everywhere the set was referenced by name, while past runs keep their recorded identity.
7. **Given** a problem the user no longer wants in a set, **When** the user removes it, **Then** the item disappears from the set without affecting the dataset.

---

### User Story 3 - Generate a task set automatically, then reuse it (Priority: P3)

Instead of hand-picking, the user states how many problems they want and optionally narrows by difficulty or topic, and receives a set of X problems drawn from the dataset. The set is stored, editable and reusable like any other.

**Why this priority**: It turns a 2,913-problem corpus into usable batches in seconds, but the tool is already usable without it.

**Independent Test**: Ask for five problems of medium difficulty, receive a stored set of five, tweak one item, then reuse the set in a later benchmark configuration.

**Acceptance Scenarios**:

1. **Given** the dataset is available, **When** the user requests X problems with optional difficulty and topic filters, **Then** a set is created containing X distinct problems that all satisfy the filters.
2. **Given** a generation request, **When** the user reviews the result before saving, **Then** the user can swap, remove or add items, and only the reviewed set is stored.
3. **Given** a stored generated set, **When** the user configures a later benchmark, **Then** the set is selectable exactly like a hand-made one.
4. **Given** filters that match fewer than X problems, **When** the user requests generation, **Then** the user is told how many are available and chooses between a smaller set and adjusted filters; the system never pads the set with problems that violate the filters.
5. **Given** a generated set, **When** the user asks what it contains, **Then** the concrete problem numbers are listed, so the same set can be audited and reused deliberately.

---

### Edge Cases

- The dataset is absent, partially fetched or at an unexpected path: the application must say so plainly and must not present an empty corpus as if it were complete.
- A problem's text changes in a newer dataset revision after a run: the run must still show what was sent, and the change must be visible rather than silently retroactive.
- A problem referenced by a set disappears from the dataset: the set must mark the item as unavailable instead of failing to open or dropping it silently.
- A set contains one problem only: it must still be valid and usable.
- A set is empty: starting a run from it must be refused with a message naming the problem.
- The corpus includes problems that are not programming exercises in the usual sense (database and shell problems, and design-style problems whose answer is a class rather than a function): the user must be able to see the topic or category and filter them out if the benchmark targets code.
- Problem statements contain non-ASCII characters and non-breaking spaces: search, display and the text sent to agents must preserve them correctly.
- Two problems share a title but have different numbers: both must remain distinguishable.
- Two dataset fields disagree on identity (`problem_id` vs `frontend_id`): the set must bind to one stable identifier so it cannot resolve to the wrong problem.
- The same set item is used by concurrent runs: the runs must not interfere with each other.

## Requirements *(mandatory)*

Requirements are grouped by the three areas the feature covers: using the corpus, selecting a task set as a job input, and managing the collection over time. Compare `.specify/memory/constitution.md` principles I–V — particularly I and II, which make the exact text sent a recorded fact rather than something reconstructed later.

### Functional Requirements

**Corpus access**

- **FR-001**: The system MUST read problems from the leetcode-problems dataset (`problems/*.json`, schema: `frontend_id`, `problem_id`, `problem_slug`, `title`, `difficulty`, `topics`, `description`, `examples`, `constraints`, `hints`, `code_snippets`).
- **FR-002**: The system MUST let users find a problem by number, title or topic, and narrow results by difficulty.
- **FR-003**: The system MUST report the state of the corpus — available and how many problems — and MUST NOT present a missing or partial corpus as complete.
- **FR-004**: The system MUST bind every problem reference to one stable dataset identifier, so a reference cannot resolve to a different problem. The canonical binding is the dataset's `problem_id`; `frontend_id` and slug are corroborating checks, and a mismatch is refused rather than resolved to another problem.

**Selection and run input**

- **FR-005**: Users MUST be able to view a problem as it will be presented to an agent, including statement, examples and constraints, before selecting it.
- **FR-006**: Users MUST be able to select an entire task set for a job, with the same set selectable again for later jobs without re-entry. Every problem MUST be planned for every selected agent configuration and iteration.
- **FR-007**: Every execution MUST record which problem it used, which dataset revision it came from, the task-text formatter version that produced its text, its SHA-256 digest, and the exact task text sent.
- **FR-008**: Changing or deleting a set item after a job MUST NOT alter the task text recorded for its executions.
- **FR-009**: The system MUST refuse to start a job with an empty set, or with an item that is no longer available in the corpus, and say which condition failed.

**Task set management**

- **FR-010**: Users MUST be able to create a named task set that persists for reuse across benchmarks.
- **FR-011**: Users MUST be able to add problems to a set, reorder them and remove them.
- **FR-012**: Users MUST be able to rename, duplicate and delete sets, with confirmation before deletion.
- **FR-013**: A set MUST NOT silently hold two items that appear identical; a repeated problem is either refused or clearly marked.
- **FR-014**: The system MUST show which sets and items are used by past runs before the user deletes or edits them.
- **FR-015**: Removing an item from a set MUST NOT affect the corpus or any other set.

**Automatic generation**

- **FR-016**: Users MUST be able to request a set of X problems, with optional difficulty and topic filters, drawn automatically from the dataset.
- **FR-017**: A generated set MUST contain X distinct problems that satisfy every stated filter, or the user MUST be told how many qualify and choose to accept fewer.
- **FR-018**: A generated set MUST be reviewable before storage, supporting the same swap, remove and add operations as a hand-made set.
- **FR-019**: A generated set that is stored MUST be a concrete list of problem identifiers, so the same set can be inspected, reused and audited later.
- **FR-020**: A generation request that yields nothing usable, or fails, MUST report the outcome and MUST NOT store an empty set.

### Key Entities *(include if feature involves data)*

- **Problem**: One entry in the dataset. Attributes: frontend id, internal problem id, slug, title, difficulty, topics, statement, examples, constraints, hints, starter code per language. Read-only from the tool's perspective.
- **Task Set**: A named, reusable, ordered selection of problems. Attributes: name, optional description, items in order, creation and last-modified time.
- **Set Item**: A reference from a set to one problem, holding the dataset identifier and its position. Resolves to corpus content at selection time.
- **Generation Request**: A request to draw X problems under filters. Attributes: requested count, filters, resulting identifiers, outcome (satisfied, fewer available, nothing matched, failed), time.
- **Run Task Snapshot**: The problem identities, dataset revision and exact task texts recorded for a job. Each execution identifies the task text it actually received; the snapshot is immutable once the job starts.

## Success Criteria *(mandatory)*

Outcomes MUST be verifiable from stored run data, and any comparison figure MUST state the
iteration count it derives from (principle IV).

### Measurable Outcomes

- **SC-001**: A user can go from opening the application to a started run using a stored set in at most three interactions, with no copying of problem text.
- **SC-002**: A user can find a specific problem among the 2,913 in the corpus in under 15 seconds.
- **SC-003**: A user can produce a reusable set of five filtered problems in under 30 seconds and reuse it in a later run without editing.
- **SC-004**: For every run, the task text retrievable afterwards matches the text sent at run time in 100% of cases, including after the problem was edited, the set deleted, or the dataset updated.
- **SC-005**: 100% of attempted generations either yield exactly X qualifying distinct problems or tell the user how many qualify; zero generations store a set that violates a stated filter.
- **SC-006**: 100% of problems are retrievable by number, title and topic, verified on problems containing non-ASCII characters and non-breaking spaces.
- **SC-007**: An attempt to start a run from an empty set or an unavailable problem is blocked 100% of the time, with a message naming the condition.

## Assumptions

- The corpus is used from a local copy of the dataset; the tool records which revision was in use. How that copy is obtained and refreshed is a planning decision, not a user-facing one.
- A user-visible job covers the entire selected task set for every selected agent configuration and iteration. For the constitution's batch invariant, an internal batch contains executions for one exact problem input and one recorded agent configuration; a job can contain several such batches.
- Automatic generation is a filter-then-draw over the dataset: count X, optional difficulty and topic filters, distinct results. It does not invent new problems and does not call a model to author them.
- Deciding which problem is harder, or whether an agent solved one, is not part of this feature;
  only the task input side of a run record is.
- The application is single-user and local; sets are shared within one installation, with no per-user ownership, following the project constitution's no-account rule.
- Dataset content is displayed from its stored form; where the dataset carries HTML or editorial text, the tool's rendering may differ from a LeetCode page, and that is acceptable as long as what is sent to agents is stable and inspectable.
- Hand-written, free-form tasks are out of scope for now; the corpus is the only source of tasks.

## Out of Scope

- Evaluating, scoring or ranking an agent's solution to a problem.
- Running or verifying submitted code against the problems' test cases.
- Authoring new problems or editing dataset content.
- Updating, syncing or moderating the dataset; the tool only reads a revision.
- Importing other datasets or problem corpora.
- Scheduling, queueing and concurrency policy for runs (governed by the constitution's isolation principle).
- Sharing task sets between installations or users.
