# Plan and Constitution Check

Operate mode. Use a persistent navigation rail on desktop and a compact menu on mobile. Show a short ranking for each group. Open a group for all configurations and task sets, then a configuration for version comparisons. Keep provenance behind disclosures.

- I and IV (AC-1–3). Add a read-only dashboard projection. Match recorded task set snapshots, tasks and iterations with the same execution environment. For repeated slots prefer common jobs, then pair remaining observations in timestamp order. Use latest attempts and finished-job normalization. Compare versions within each preset first, then recompute ranks for representatives alone. With insufficient overlap display the broadest measured version as provisional and disclose the limitation. Never pool versions of a preset. Verify with Node tests for unmatched inputs, exclusions, competing versions, ties, insufficient evidence and retrieval.
- II and III (AC-4). Keep all snapshots, execution IDs, storage, replay and scheduling unchanged. Reuse the existing groupId and presetIds APIs. Run existing persistence and integration tests with fake Pi.
- V (AC-1–5). Extend Astryx neutral in dark mode. Use the Lucide icons already shipped by the theme. No new runtime packages, cloud services or telemetry. Build the client, run Astryx doctor and check real layouts on an isolated copy using fake Pi.

No changes to the run-record schema. The new cross-set summary is a projection over matched inputs only. Existing single-job and exact-setup API contracts stay available.

AC-6 and AC-7 extend I, II and V. Add library definitions and per-group membership links to SQLite. Existing non-reference presets seed the library without changing IDs. Keep inactive memberships for reports. New snapshots optionally record Git revisions and commit times. Old snapshots remain readable without backfilling unknown Git history. Verify linking, editing, unlinking and Git metadata with isolated local tests.
