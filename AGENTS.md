## Spec-Kit

This repository uses the [spec-kit](https://github.com/github/spec-kit) workflow for AI-assisted feature development.
Spec-kit is a convention for structuring feature specs, plans, and tasks in a `.specify/` directory so that AI agents can read and act on them.
This project uses an opinionated local tooling layer to generate the artifacts that live there — the source of truth for the workflow itself is the spec-kit repo linked above.

The normative rules for this project are in `.specify/memory/constitution.md`. Read it before planning or implementing; it supersedes other conventions.

### `.specify/` directory

| Path | Purpose |
|------|---------|
| `.specify/templates/` | Markdown templates for specs, plans, tasks, and checklists |
| `.specify/memory/` | Long-lived context files (e.g. `constitution.md`) read by agents |
| `.specify/scripts/` | Helper shell scripts for common workflow steps |
| `.specify/hooks.yml` | CI/automation hook definitions |

### How to use it

- Start a new feature: `/speckit-specify` — creates a spec from a template and opens a clarification loop.
- Generate a plan: `/speckit-plan` — converts an approved spec into a structured plan.
- Break into tasks: `/speckit-tasks` — decomposes a plan into trackable tasks.
- Implement: `/speckit-implement` — works through tasks and updates checklists.

## UI design with Impeccable

For every new or changed screen, component, state or piece of UI copy, read [PRODUCT.md](PRODUCT.md) and [DESIGN.md](DESIGN.md) first. Use Impeccable in Operate mode when available. Follow the closest page pattern listed under Layout and the review checklist at the end of DESIGN.md. Keep shared styles in the Astryx benchmark theme. When the visual direction changes, update DESIGN.md and its Impeccable preview in `.impeccable/design.json` together.

## Active Technologies

The following stack is planned in `specs/005-job-results-overview/plan.md`; the application has not yet been implemented.

- TypeScript, Node.js 24 LTS + Express 5, React 19 + Vite with Astryx 0.7.25 (neutral theme, dark only), Pi CLI 1.10.0, Docker Engine and Compose
- SQLite via Node `node:sqlite`

## Recent Changes

- Planned the local stack and reporting architecture for feature 005; upstream features and verification remain pending.
- Reconciled producer contracts across features 001–005 (T001, 2026-12-15); implementation and real-Pi validation remain pending.
- Completed one-shot setup (2026-12-15): pinned and validated the full corpus with manifest, decided minimal deployment defaults, wrote task lists for 001–004, and closed the constitution Pi-invocation TODO (v1.0.1). Implementation remains pending.
- Adopted Astryx (2026-12-15, user decision): React 19 + Vite client with `@astryxdesign/core` 0.7.25 and neutral theme replaces Tailwind/server-rendered UI; Express API unchanged.
- Implemented the first working version (2026-12-15): Express/SQLite API, sequential Pi RPC scheduler (`host-pi-rpc` mode), React/Astryx client, Docker image. Docker-worker execution mode (003) and a chargeable real-provider run remain pending authorization/verification.

<!-- ASTRYX:START -->
Astryx v0.7.25 · 179 components
CLI: run every command as `npx astryx <cmd>` (shown below as `astryx ...`).

SETUP (once, in app entry e.g. main.tsx) — without these, components render unstyled:
  import "@astryxdesign/core/reset.css";
  import "@astryxdesign/core/astryx.css";

WORKFLOW — start every page from a template, never from scratch:
1. `astryx build "<idea>"` — names the template to scaffold from and the parts it lacks.
2. `astryx template <name> <path>` — scaffold it; keep its frame, gap and padding; replace the content.
3. `astryx component <Name>` to read props before using one; `astryx template <Block>` prints a block example to read for a part it lacks. Astryx names differ from other libraries: buttons, badges, tokens and tabs take their text in `label` (Text, Heading and Link take children), booleans start with `is` or `has` (`isOpen`, `isDisabled`), and every input takes `value` and `onChange`.
Changing an existing page? Keep it: skip step 2 and add components inside its sections; read a block example when it helps.
Before you deliver a build, run `astryx doctor --built <dir>`; don't deliver it if it fails.
When asked to share a page as one file, run `astryx experimental export <page.tsx>`: the file opens anywhere and its controls work; `--reverse` gets the source back.

RULES:
- No <div> — components handle all layout and spacing.
- Read `astryx docs layout` before changing a template's frame.
- Dense data = rows (Table, List/Item), not Card-wrapped lists. Badge = counts only.
- Style with component props first, then tokens (var(--color-*|--spacing-*|--radius-*)). No raw hex/px. No StyleX/Tailwind compiler here — don't use xstyle/utility classes directly. Some templates use StyleX and need a compiler plugin; see `astryx docs styling-overview`.
- Palettes and custom colors go through the theme, never :root overrides; so does a denser or roomier app, never gap and padding changes page by page. A change to one kind of part (the sidebar, its selected item, the gaps in a form) is a theme change too, not props on one page. Run `astryx theme add <slug>` to import; in code, extend an imported theme to customize it; `theme eject <slug>` only forks source. See `astryx docs theme`.
- SELF-CHECK: re-read the file; replace any raw <div>/<span>, imported .css/@apply, or hardcoded #hex/px with the component or a token.

`astryx help` lists every command. Key ones beyond the workflow:
  search "<query>"   find any component / hook / doc / template
  discover <words>   integrations you could add
  docs <topic>       getting-started, principles, tokens, theme … (`astryx docs` lists all)
  docs cli           commands and API reference
  docs authoring     build an integration package, and every field it holds
  upgrade --from <old version> --apply   run after a dependency bump
To remove this block, run `astryx init --remove-agents`, which removes it from the agent files at the project root and in the folder you run it in; from any other file it leaves, delete everything from ASTRYX:START to ASTRYX:END.
<!-- ASTRYX:END -->
