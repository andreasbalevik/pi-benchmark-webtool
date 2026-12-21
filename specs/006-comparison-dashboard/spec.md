# Comparison dashboard

Developers need to see which configuration wins in each group and why, then inspect the evidence without losing their place.

- AC-1. Results lists every configuration group, including groups awaiting a run. Search, archived jobs and runs without a current group stay accessible.
- AC-2. Each group compares one version per configuration on the same recorded inputs. A task set opens its own comparison. A configuration opens its versions, their source runs and saved file differences. URLs preserve the chosen scope.
- AC-3. Rank using the existing median time, duration range and mean token ranks. Show ties, counts, missing data and exclusions. Never award a benchmark win for a single iteration or for disjoint evidence.
- AC-4. Choose a task set, a group and either all its members or one configuration. Show the execution count and cost warning before starting. Preserve drafts, job controls, help, replay and history.
- AC-5. Use the existing dark Astryx client and English UI. Keep keyboard operation, visible focus and small-screen navigation.
- AC-6. Create reusable configurations independently of models. Link them to multiple groups via a dropdown. Editing a definition affects future runs in linked groups. Removing a link preserves the definition and prior results.
- AC-7. Accept GitHub extension repositories and skill links. Show saved commit SHA and date alongside the best measured version. Distinguish recency among tested commits from rank and from unknown historical metadata.

## Paired comparison amendment (supersedes AC-3)

- AC-3a. Use the same paired verdict in job, version, group and live reports. Require repeated shared measurements on the same task. Never pool different models into one ranking. Mark a live leader as provisional.
- AC-3b. Compare example passes, usable outcomes including failures in the denominator, then relative task time, complete token usage and within-task spread. Treat small performance differences as ties. A winner must beat every opponent.
- AC-3c. Show the deciding difference, evidence size and differences from Plain Pi when available. Preserve raw observations and label unknown verification.
- AC-3d. In group and version views, distinguish the lowest column values from the deciding head-to-head results. Explain missing evidence and coverage-only selection without inferring why a run failed.
- AC-3e. Replace verdict prose in configuration and version tables with numeric head-to-head evidence. Show task-weighted rates, symmetric time and token differences, within-task spread and wins/draws/losses. Mark only the deciding criterion. Always use Plain Pi as the fixed comparison in groups and versions. Keep overall placement and records independent. Leave unavailable differences blank. Keep raw observations available separately.
- AC-3f. Preview report uses the same numeric table, Plain Pi baseline and ordering as the task-set comparison. Outline running rows with dashes. Show provisional places when shared evidence suffices and leave pending entries unplaced.
- AC-3g. Show the group ranking first and task sets next. List individual runs only after opening a task set, filtered to that set and any selected configuration.
- AC-3h. When the live sample has no repeated task, show provisional ordering only after at least two distinct shared tasks. Count shared trials including failures. Label the iteration count and observation status. Never report spread, a trophy or a benchmark winner for this sample. Finished ranking requirements stay unchanged.

### Equal budgets and whole-run usage

- Give every member the same per-execution deadline. Rotate the starting member by task and iteration. For two members with two iterations both start once per task.
- Count every completed assistant response once, including cache traffic. Include retries once. Never count streaming updates or final message lists again.
- Apply this rule to existing transcripts without modifying raw measurements. Expose corrections and withhold incomplete totals. A control job comparing identical Plain Pi presets must remain separate from skill results.

### Winner evidence
Keep observed order. Award a trophy only after five observations per shared task, a 10% deciding advantage and statistical support against each opponent. Apply on read, including historical and preview reports. Equalization plans count measurements across jobs.
