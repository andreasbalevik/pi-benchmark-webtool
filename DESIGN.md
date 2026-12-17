---
name: Pi-benchmark-webtool
description: A dark workspace for setting up Pi runs and comparing results at a glance.
colors:
  ink: "#101116"
  surface: "#101116"
  card: "#191b22"
  text: "#f1f2f7"
  text-muted: "#abaebf"
  accent: "#b2a3ff"
  on-accent: "#18152b"
  success: "#54d9ad"
  success-text: "#65e2b6"
  warning: "#f5c66a"
  accent-text: "#bcb1ff"
  accent-muted: "#302b4a"
  success-muted: "#16352e"
  muted: "#20222c"
  control: "#505363"
  popover: "#22242d"
  border: "#30323e"
  border-strong: "#666b81"
typography:
  display:
    fontFamily: "Figtree, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
    fontSize: "1.875rem"
    fontWeight: 700
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Figtree, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
  body:
    fontFamily: "Figtree, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
  supporting:
    fontFamily: "Figtree, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
  code:
    fontFamily: "ui-monospace, 'SF Mono', Monaco, Consolas, 'Liberation Mono', monospace"
    fontSize: "0.875rem"
    fontWeight: 400
rounded:
  none: "0px"
  inner: "0.375rem"
  element: "0.5rem"
  container: "0.75rem"
  page: "1.75rem"
  full: "9999px"
spacing:
  "0-5": "0.125rem"
  "1": "0.25rem"
  "1-5": "0.375rem"
  "2": "0.5rem"
  "3": "0.75rem"
  "4": "1rem"
  "5": "1.25rem"
  "6": "1.5rem"
  "8": "2rem"
  "10": "2.5rem"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.on-accent}"
    rounded: "{rounded.element}"
  button-secondary:
    backgroundColor: "{colors.muted}"
    textColor: "{colors.text}"
    rounded: "{rounded.element}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.text}"
    rounded: "{rounded.element}"
  nav-selected:
    backgroundColor: "{colors.accent-muted}"
    textColor: "{colors.accent-text}"
    rounded: "{rounded.element}"
  card:
    backgroundColor: "{colors.card}"
    rounded: "{rounded.container}"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.element}"
  version:
    backgroundColor: "{colors.muted}"
    textColor: "{colors.text-muted}"
    rounded: "{rounded.inner}"
  best:
    backgroundColor: "{colors.success-muted}"
    textColor: "{colors.success-text}"
    rounded: "{rounded.inner}"
---

# Design System: Pi Benchmark

## Overview

**Creative North Star: "Answer first, evidence below"**

Pi Benchmark is a dark, English-language workspace for repeated use. In Impeccable, use Operate mode. Start each view with the decision the user needs to make. Show the action or outcome first, the comparison next and the underlying records on demand.

**Key Characteristics:**

- One clear next action in each workflow.
- Stable navigation and direct links to the current scope.
- Compact rows with aligned numbers and visible units.
- Short conclusions backed by inspectable measurements.

## Colors

Use the Astryx neutral base extended by [benchmarkTheme](src/ui/theme.ts). Apply component props first, then semantic tokens. The palette above documents the theme for Impeccable. Keep palette changes in the shared theme.

- Ink forms the workspace. Card separates the sidebar and grouped rows. Use muted surfaces for hover and secondary controls.
- Lavender marks the primary action, active navigation, focus and ordinary measurement bars. Use accent text on the muted accent background for selected navigation.
- Mint marks a best value. Add a check or “Best” so the meaning survives without color. A trophy identifies the overall winner. Amber draws attention to limited coverage.
- Use Astryx error states for failures. Keep error messages legible and actionable.

**The Comparison Rule.** Highlight each metric independently. A configuration can win overall while another has the lowest median time.

## Typography

Use Figtree with a sans-serif fallback. Keep one page heading, compact section headings and supporting text for dates, counts and version references. Use sentence case, short verbs and the same nouns as navigation. Reserve monospace for technical strings such as paths, hashes and code.

Use tabular figures for metrics. Keep units next to values and align equivalent columns across rows. Long names wrap. Shorten commit hashes only when the full revision remains accessible.

## Layout

Start with [App.tsx](src/ui/App.tsx), [shared components](src/ui/components.tsx) and [workspace styles](src/ui/styles.css). Keep Benchmarks and Setup in the sidebar, New run prominent and help within reach. Put breadcrumbs above the title on detail pages. Preserve scope in the URL so Back and reload work.

### Choose the closest existing page

| User intent | Order on the page | Reference |
| --- | --- | --- |
| Find a winner | Groups and search → group comparison → task set or configuration → versions → runs | [Dashboard](src/ui/pages/Dashboard.tsx) |
| Inspect a run | Conclusion → comparison matrix → tasks → executions and conditions | [Results](src/ui/pages/ResultsPage.tsx) |
| Manage saved items | Title and create action → one row per item → secondary actions | [Configurations](src/ui/pages/ConfigurationsPage.tsx) |
| Create or link | Name and essential fields → optional settings → save and cancel | [Configuration forms](src/ui/pages/ConfigurationForms.tsx) |
| Generate tasks | Criteria → expected count → actual selection and gaps → save | [Task sets](src/ui/pages/TaskSetsPage.tsx) |
| Start a run | Task set → group and members → iterations → execution count and cost warning → start | [Run setup](src/ui/pages/RunSetupPage.tsx) |

Use Astryx stacks with spacing steps 1–2 for related values and 4–6 between sections. Keep forms narrow and allow comparisons to use the workspace width. Reuse the workspace padding from the shell.

### Responsive behavior

At 72rem and below, reduce workspace and column padding. At 56rem and below, replace the sidebar with the header menu and retain New run. At 44rem and below, stack labelled metrics under each configuration and let actions wrap. Confine horizontal scrolling to wide detail matrices with TableScroll.

## Elevation & Depth

Separate sections with space, subtle tone changes and thin dividers. Reserve floating layers for menus, popovers and dialogs. Keep hover feedback local to the interactive row and respect reduced motion.

## Shapes

Use the container radius for panels, element radius for controls, inner radius for version labels and full rounding for measurement bars. Group related rows inside one surface with shared dividers.

## Components

### Conclusions and comparisons

Lead with the winner, then the percentage, deciding metric and runner-up. For example, **Compact v2 won.** 16.7% lower rank sum than Plain Pi v1. Use [winningMargin](src/ui/winningMargin.ts) with second place as the baseline. When ranks tie, report the median time difference. Name a tie or insufficient evidence honestly. Keep iteration counts beside the comparison and leave normalization details out of the interface.

Use one row per configuration in rankings. Show its selected version beside its name. Distinguish best measured, newest tested and widest coverage. Use the outlined winner column only in the individual result matrix. Put methodology behind “How ranking works” and raw evidence behind a disclosure or link.

### Actions, forms and states

Reuse PageHeader, Breadcrumb, Button, NativeSelect and labelled Astryx inputs. Keep the main action visually distinct. Use compact ghost actions for editing and deleting, with accessible names and tooltips for icon-only controls. Confirm destructive actions. Use badges for counts.

Keep reusable configuration definitions separate from group membership. Link existing entries through a dropdown. Preserve the group draft when creating a missing entry. Clear a generated preview when its criteria change. Show missing coverage before saving and let users expand the affected topics.

Use Loading while waiting, EmptyNotice with a useful next action for empty data and ErrorBanner with recovery for failures. Keep entered values after validation errors. Disable unavailable actions and explain what is missing. Maintain visible keyboard focus and native link behavior.

## Do's and Don'ts

### Do

- **Do** check that the first screen answers the main question or exposes the next action.
- **Do** verify desktop and phone layouts with long names, empty data, partial results and errors.
- **Do** test keyboard navigation, focus, Back and reload across the changed workflow.
- **Do** build the client and run `npx astryx doctor --built public` after UI changes.

### Don't

- **Don't** add a separate card for each row, decorative charts or duplicate summary badges.
- **Don't** describe a rank difference as a speed improvement.
- **Don't** hide failed runs, missing measurements or uncertainty behind a winning label.
- **Don't** introduce page-specific palettes, typography or navigation conventions.
