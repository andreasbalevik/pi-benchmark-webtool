# Comparison dashboard

Developers need to see which configuration wins in each group and why, then inspect the evidence without losing their place.

- AC-1. Results lists every configuration group, including groups awaiting a run. Search, archived jobs and runs without a current group stay accessible.
- AC-2. Each group compares one version per configuration on the same recorded inputs. A task set opens its own comparison. A configuration opens its versions, their source runs and saved file differences. URLs preserve the chosen scope.
- AC-3. Rank using the existing median time, duration range and mean token ranks. Show ties, counts, missing data and exclusions. Never award a benchmark win for a single iteration or for disjoint evidence.
- AC-4. Choose a task set, a group and either all its members or one configuration. Show the execution count and cost warning before starting. Preserve drafts, job controls, help, replay and history.
- AC-5. Use the existing dark Astryx client and English UI. Keep keyboard operation, visible focus and small-screen navigation.
- AC-6. Create reusable configurations independently of models. Link them to multiple groups via a dropdown. Editing a definition affects future runs in linked groups. Removing a link preserves the definition and prior results.
- AC-7. Accept GitHub extension repositories and skill links. Show saved commit SHA and date alongside the best measured version. Distinguish recency among tested commits from rank and from unknown historical metadata.
