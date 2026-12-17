# Implementation Plan: Simple Web Interface

**Status**: Proposed design; no implementation or test results. [Specification](spec.md). This interface consumes [feature 005's read contract](../005-job-results-overview/contracts/overview.md) and the [shared producer contract](../005-job-results-overview/contracts/producer.md); [dependency status](../005-job-results-overview/dependency-status.md) records the remaining validation gates. Producer contracts were reconciled on 2026-12-15 (T001).

## Summary and technical context

One local TypeScript application: Express 5 serves the JSON API and the built client; the client is React 19 built with Vite and uses Astryx (`@astryxdesign/core` 0.7.25 exact, `@astryxdesign/theme-neutral` 0.7.25, dark scheme only, `@astryxdesign/cli` 0.7.25 as dev tooling) as its sole component and styling system. Node 24 and SQLite are shared with the producer. No Tailwind, account system, light theme or telemetry. English is used for UI text, with technical identifiers preserved.

The user decision to use Astryx (2026-12-15) supersedes the earlier Tailwind-only and no-client-framework design: Astryx requires React 19. Express keeps routing, validation and error-handling on the server; the React client polls the same read API for progress instead of SSE. Astryx is in beta, so its packages are pinned exactly, upgrades run through the Astryx CLI codemods, and dependency choices remain subject to review and browser tests.

## Design and producer boundary

- Expose feature 001's corpus search, set editing/generation and exact-input preview; feature 002's setup shows selected set, configurations, model, iterations and matrix count before start. Reject invalid or unavailable inputs visibly.
- Show active, cancelling and ended job status and successful-only progress via the 005 read contract. Provide history, detail, retained output and condition-partitioned aggregate drill-down; never fabricate or silently replace stored data. Register fixed routes before parameterized routes.
- Expose whole-job cancellation with an explicit pending state and batch-boundary effect. Distinguish individual execution abort, which stops that worker but continues its batch, from cancelling the whole job. Provide one-action replay from recorded snapshots through the 002 producer; report unavailable dependencies instead of changing them.
- Bind the published host port to loopback, validate Host and state-changing Origin, avoid broad CORS and escape corpus/output text. Report storage and polling errors as errors. Support keyboard operation, visible focus and widths from 320 CSS pixels; tables may scroll horizontally.

## Constitution check

| Principle | Design | Required proof |
|---|---|---|
| I | Preview and reports use recorded input and conditions, not mutable names. | Exact-input and provenance UI tests. |
| II | One-action replay and retained evidence supplied by 002/003. | Replay after set/extension changes. |
| III | Execution and isolation remain in 003; UI distinguishes cancellation from abort. | Cancellation/abort integration tests. |
| IV | Counts, exclusions and traceability come from 005. | Figure drill-down and corrected eligibility/count tests. |
| V | One local dark-mode, no-account, no-telemetry UI; Astryx only (user-named requirement, beta pinned exactly). | Keyboard, viewport, security and dependency review. |

These are design intentions, not verified passes. Producer contracts were reconciled on 2026-12-15 (T001); browser, security and accessibility tests and independent review remain required proof.

## Structure and verification

Proposed `src/web/` holds the Express API, security and static hosting; `src/ui/` holds the React/Astryx client (theme setup, pages, polling). React escapes rendered text by default; task and output text is never rendered with raw-HTML injection. Reuse producer and reporting services instead of duplicating calculations. Test FR-001–FR-009, 320/1440px, keyboard navigation, errors, setup-to-snapshot consistency, replay and cancellation semantics. Record observed navigation timings rather than claiming targets are met. Task breakdown: [tasks.md](tasks.md). No implementation has been generated for this feature.
