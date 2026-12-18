import { winningMargin } from '../winningMargin';
import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Link } from '@astryxdesign/core/Link';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Table } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { apiGet, apiSend } from '../api';
import {
  Breadcrumb, EmptyNotice, ErrorBanner, JobStatusBadge, Loading, NativeSelect, PageHeader, TableScroll,
  usePolling, fmtDate, fmtDuration,
} from '../components';
import { Ranking } from './Dashboard';

function winnerOf(comparison: any, configurations: any[]) {
  return configurations.find((c) => c.snapshotId === comparison?.winnerSnapshotId) ?? null;
}

// Completed counts carry no weight in ranking. Configurations sort by
// the server-computed rank sum across median duration, consistency
// and token usage; median duration breaks score ties, and
// configurations without a duration figure sort last.
function byMedianDuration(a: any, b: any) {
  return (a.duration.median ?? Infinity) - (b.duration.median ?? Infinity);
}

function byScore(comparison: any) {
  return (a: any, b: any) => {
    const sa = comparison?.scores?.[a.snapshotId] ?? Number.POSITIVE_INFINITY;
    const sb = comparison?.scores?.[b.snapshotId] ?? Number.POSITIVE_INFINITY;
    if (sa !== sb) return sa - sb;
    return byMedianDuration(a, b);
  };
}

function versionTag(v: any) {
  return v.version ? `${v.folder} v${v.version}` : `${v.folder}@${String(v.sha256).slice(0, 8)}`;
}

function configLabel(c: any) {
  const versions = (c?.skillVersions ?? []) as any[];
  if (!c?.name || !versions.length) return c?.name ?? '';
  const tags = versions.map(versionTag).join(', ');
  return `${c.name} (${tags})`;
}

function fmtTokens(n: number) {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}

function fmtCost(n: number) {
  return `$${n >= 1 ? n.toFixed(2) : n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '.0')}`;
}

function conclusion(comparison: any, configurations: any[]) {
  const [first, second] = [...configurations].sort(byScore(comparison));
  if (!second) return {
    headline: first ? first.name + ' completed ' + first.successful + '/' + first.planned + ' tasks.' : 'No configurations.',
    supporting: '',
  };
  if (!comparison.winnerSnapshotId) {
    const tied = configurations.filter(c => comparison.scores[c.snapshotId] === comparison.scores[first.snapshotId]
      && c.duration.median === first.duration.median);
    return { headline: 'Tied for first', supporting: tied.map(c => c.name).join(' · ') };
  }
  const result = (c: any) => ({ score: comparison.scores[c.snapshotId], duration: c.duration });
  const label = first.name === second.name ? configLabel : (c: any) => c.name;
  return {
    headline: label(first) + ' won.',
    supporting: winningMargin(result(first), result(second), label(second)),
  };
}

export function ArchivedResults({ navigate }: { navigate: (p: string) => void }) {
  const { data, error, loading, reload } = usePolling<any>(() => apiGet('/api/results/archived'), 0, true);
  const items = (data?.items ?? []).map((j: any) => ({
    ...j,
    _key: j.jobId,
    _configs: (j.configurations ?? []).map((c: any) => c.name).join(' + '),
    _done: (j.configurations ?? []).map((c: any) => `${c.successful}/${c.planned}`).join(' · '),
  }));
  const columns = [
    { key: 'createdAt', header: 'Run', renderCell: (r: any) => fmtDate(r.createdAt) },
    { key: 'taskSetName', header: 'Task set' },
    { key: '_configs', header: 'Configurations' },
    { key: '_done', header: 'Completed per configuration' },
    { key: 'archivedAt', header: 'Archived', renderCell: (r: any) => fmtDate(r.archivedAt) },
    {
      key: '_open', header: 'Action', renderCell: (r: any) => (
        <Button label="Open" size="sm" variant="secondary" onClick={() => navigate(`/results/job/${r.jobId}`)} />
      ),
    },
  ];
  return (
    <VStack gap={4}>
      <ErrorBanner error={error} onRetry={reload} />
      {loading && !data ? <Loading /> : items.length === 0 ? (
        <Card padding={0}>
          <EmptyNotice
            title="Nothing archived yet"
            description="When you delete a group, its runs are archived here instead of being deleted. Run the same setup again and the results return to Results."
          />
        </Card>
      ) : (
        <Card padding={0}><TableScroll><Table data={items} columns={columns as any} idKey="_key" /></TableScroll></Card>
      )}
    </VStack>
  );
}

function ComparisonReport({ data, headerDescription, navigate, error, onReload, children, embedded = false, verbosity = 'full' }: {
  data: any; headerDescription: string; navigate: (p: string) => void;
  error?: string | null; onReload?: () => void; children?: ReactNode;
  embedded?: boolean; verbosity?: 'summary' | 'dataset' | 'full';
}) {
  const { configurations, perProblem, headToHead } = data;
  const eligible = data.comparison.level === 'benchmark' && !['running', 'waiting', 'cancelling'].includes(data.status);
  const comparison = eligible ? data.comparison : { ...data.comparison, winnerSnapshotId: null };
  const isSummary = verbosity === 'summary';
  const isFull = verbosity === 'full';
  const verdict = eligible ? conclusion(comparison, configurations) : {
    headline: 'Observations only',
    supporting: 'A ranking requires a finished run and at least two shared iterations.',
  };
  const winner = winnerOf(comparison, configurations);
  const ranked = [...configurations].sort(byScore(comparison));
  const maxMedian = Math.max(...configurations.map((c: any) => c.duration.median ?? 0), 0);
  const winCounts = configurations.map((c: any) => headToHead.wins[c.snapshotId] ?? 0);
  const maxWins = Math.max(...winCounts, 0);
  const perTaskLeaderId = eligible && headToHead.problemsCompared > 0 && winCounts.filter((n: number) => n === maxWins).length === 1
    ? configurations[winCounts.indexOf(maxWins)]?.snapshotId ?? null
    : null;
  const cfgName = (snapshotId: string) => {
    const found = configurations.find((c: any) => c.snapshotId === snapshotId);
    return found ? configLabel(found) : snapshotId;
  };
  const perProblemColumns = [
    {
      key: 'title', header: 'Task',
      renderCell: (r: any) => `${r.title} (#${r.problemId})`,
    },
    ...configurations.map((c: any) => ({
      key: `median-${c.snapshotId}`,
      header: `Median ${configLabel(c)}`,
      renderCell: (r: any) => {
        const median = r.medians[c.snapshotId];
        const fastest = eligible && r.winnerSnapshotId === c.snapshotId;
        const rowMax = Math.max(...configurations.map((x: any) => r.medians[x.snapshotId] ?? 0));
        return (
          <VStack gap={1}>
            <Text type="body" weight={fastest ? 'semibold' : undefined}>{fmtDuration(median)}</Text>
            {median ? <ProgressBar label={`Median ${configLabel(c)}`} value={Math.round((median / (rowMax || 1)) * 100)} variant={fastest ? 'success' : 'neutral'} isLabelHidden /> : null}
            {fastest ? <Badge variant="success" label="Fastest" /> : null}
          </VStack>
        );
      },
    })),
  ];

  const summaryRows = (() => {
    const byName = new Map<string, any[]>();
    for (const c of ranked) {
      const list = byName.get(c.name) ?? [];
      list.push(c);
      byName.set(c.name, list);
    }
    return [...byName.values()].flat();
  })();
  const matrixConfigs = isSummary ? summaryRows : ranked;
  const completionRate = (c: any) => (c.planned > 0 ? c.successful / c.planned : 0);
  const medianValues = matrixConfigs.map((c: any) => c.duration.median).filter((v: any) => v !== null);
  const bestMedian = medianValues.length ? Math.min(...medianValues) : null;
  const slowestMedian = medianValues.length ? Math.max(...medianValues) : null;
  const winsOf = (c: any) => headToHead?.wins?.[c.snapshotId] ?? 0;
  const bestWins = headToHead?.problemsCompared > 0 && matrixConfigs.length ? Math.max(...matrixConfigs.map(winsOf)) : null;
  const rangeOf = (c: any) => (c.duration.median === null ? null : c.duration.max - c.duration.min);
  const rangeValues = matrixConfigs.map(rangeOf).filter((v: any) => v !== null);
  const tightestRange = rangeValues.length ? Math.min(...rangeValues) : null;
  const tokenOf = (c: any) => c.usage?.meanPerExecution ?? null;
  const tokenValues = matrixConfigs.map(tokenOf).filter((v: any) => v !== null);
  const bestTokens = tokenValues.length ? Math.min(...tokenValues) : null;
  const slowestTokens = tokenValues.length ? Math.max(...tokenValues) : null;
  const costOf = (c: any) => c.cost?.meanPerExecution ?? null;
  const costValues = matrixConfigs.map(costOf).filter((v: any) => v !== null);
  const bestCost = costValues.length ? Math.min(...costValues) : null;
  const slowestCost = costValues.length ? Math.max(...costValues) : null;
  const locOf = (c: any) => c.loc?.median ?? null;
  const locValues = matrixConfigs.map(locOf).filter((v: any) => v !== null);
  const bestLoc = locValues.length ? Math.min(...locValues) : null;
  const slowestLoc = locValues.length ? Math.max(...locValues) : null;
  const processOf = (c: any, key: string) => c.process?.[key] ?? null;
  const processValues = (key: string) => matrixConfigs.map((c: any) => processOf(c, key)).filter((v: any) => v !== null);
  const toolErrorValues = processValues('toolErrors');
  const bestToolErrors = toolErrorValues.length ? Math.min(...toolErrorValues) : null;
  const slowestToolErrors = toolErrorValues.length ? Math.max(...toolErrorValues) : null;
  const testRunValues = processValues('testRuns');
  const reworkValues = processValues('reworkEdits');
  const bestRework = reworkValues.length ? Math.min(...reworkValues) : null;
  const slowestRework = reworkValues.length ? Math.max(...reworkValues) : null;

  const matrixCell = (area: string, c: any) => {
    const isWinner = winner?.snapshotId === c.snapshotId;
    const cell = (value: string, best: boolean, badge: string | null, delta: string | null, bar?: any) => (
      <VStack gap={1} className={isWinner ? 'bench-winner-cell' : undefined}>
        <Text type="body" weight={best || isWinner ? 'semibold' : undefined}>{value}</Text>
        {bar}
        {badge ? <Badge variant="success" label={badge} /> : delta ? <Text type="supporting">{delta}</Text> : null}
      </VStack>
    );
    if (area === 'iterations') return String(c.duration.distinctIterationCount);
    if (area === 'completed') {
      return cell(`${c.successful}/${c.planned}`, false, null, null,
        <ProgressBar label={`${configLabel(c)} completion`} value={c.planned ? Math.round(completionRate(c) * 100) : 0} variant="neutral" isLabelHidden />);
    }
    if (area === 'median') {
      const best = eligible && bestMedian !== null && c.duration.median === bestMedian;
      const delta = !best && c.duration.median !== null && bestMedian ? `+${Math.round(((c.duration.median / bestMedian) - 1) * 100)}% slower` : null;
      return cell(c.duration.median === null ? 'no figure yet' : fmtDuration(c.duration.median), best, best ? 'Best' : null, delta,
        c.duration.median !== null && slowestMedian ? <ProgressBar label={`${configLabel(c)} median duration`} value={Math.round((c.duration.median / slowestMedian) * 100)} variant={best ? 'success' : 'neutral'} isLabelHidden /> : null);
    }
    if (area === 'fastest') {
      const wins = winsOf(c);
      const best = eligible && wins === bestWins;
      return cell(String(wins), best, best ? 'Best' : null, !best && bestWins !== null && wins < bestWins ? `−${bestWins - wins}` : null);
    }
    if (area === 'range') {
      const range = rangeOf(c);
      const best = eligible && range !== null && range === tightestRange;
      return cell(c.duration.median === null ? '—' : `${fmtDuration(c.duration.min)}–${fmtDuration(c.duration.max)}`, best, best ? 'Most consistent' : null, null);
    }
    if (area === 'tokens') {
      const mean = tokenOf(c);
      const best = eligible && mean !== null && mean === bestTokens;
      const delta = !best && mean !== null && bestTokens ? `+${Math.round(((mean / bestTokens) - 1) * 100)}% more` : null;
      return cell(mean === null ? 'no data' : fmtTokens(mean), best, best ? 'Lowest' : null, delta,
        mean !== null && slowestTokens ? <ProgressBar label={`${configLabel(c)} token usage`} value={Math.round((mean / slowestTokens) * 100)} variant={best ? 'success' : 'neutral'} isLabelHidden /> : null);
    }
    if (area === 'cost') {
      const mean = costOf(c);
      const best = eligible && mean !== null && mean === bestCost;
      const delta = !best && mean !== null && bestCost ? `+${Math.round(((mean / bestCost) - 1) * 100)}% more` : null;
      return cell(mean === null ? 'no data' : fmtCost(mean), best, best ? 'Lowest' : null, delta,
        mean !== null && slowestCost ? <ProgressBar label={`${configLabel(c)} cost`} value={Math.round((mean / slowestCost) * 100)} variant={best ? 'success' : 'neutral'} isLabelHidden /> : null);
    }
    if (area === 'loc') {
      const medianLoc = locOf(c);
      const best = eligible && medianLoc !== null && medianLoc === bestLoc;
      const delta = !best && medianLoc !== null && bestLoc ? `+${Math.round(((medianLoc / bestLoc) - 1) * 100)}% more` : null;
      return cell(medianLoc === null ? 'no data' : Math.round(medianLoc).toLocaleString('en-US'), best, best ? 'Fewest' : null, delta,
        medianLoc !== null && slowestLoc ? <ProgressBar label={`${configLabel(c)} lines of code`} value={Math.round((medianLoc / slowestLoc) * 100)} variant={best ? 'success' : 'neutral'} isLabelHidden /> : null);
    }
    if (area === 'toolErrors') {
      const medianErrors = processOf(c, 'toolErrors');
      const best = eligible && medianErrors !== null && medianErrors === bestToolErrors;
      const delta = !best && medianErrors !== null && bestToolErrors ? `+${Math.round(((medianErrors / bestToolErrors) - 1) * 100)}% more` : null;
      return cell(medianErrors === null ? 'no data' : String(Math.round(medianErrors)), best, best ? 'Fewest' : null, delta,
        medianErrors !== null && slowestToolErrors ? <ProgressBar label={`${configLabel(c)} tool errors`} value={Math.round((medianErrors / slowestToolErrors) * 100)} variant={best ? 'success' : 'neutral'} isLabelHidden /> : null);
    }
    if (area === 'testRuns') {
      const medianTests = processOf(c, 'testRuns');
      return cell(medianTests === null ? 'no data' : String(Math.round(medianTests)));
    }
    if (area === 'rework') {
      const medianRework = processOf(c, 'reworkEdits');
      const best = eligible && medianRework !== null && medianRework === bestRework;
      const delta = !best && medianRework !== null && bestRework ? `+${Math.round(((medianRework / bestRework) - 1) * 100)}% more` : null;
      return cell(medianRework === null ? 'no data' : String(Math.round(medianRework)), best, best ? 'Fewest' : null, delta,
        medianRework !== null && slowestRework ? <ProgressBar label={`${configLabel(c)} rework edits`} value={Math.round((medianRework / slowestRework) * 100)} variant={best ? 'success' : 'neutral'} isLabelHidden /> : null);
    }
    return cell('—', false, null, null);
  };

  const matrixAreas = [
    { key: 'iterations', label: 'Iterations' },
    { key: 'completed', label: 'Completed' },
    { key: 'median', label: 'Median duration' },
    ...(bestWins !== null ? [{ key: 'fastest', label: 'Fastest tasks' }] : []),
    ...(bestMedian !== null ? [{ key: 'range', label: 'Duration range' }] : []),
    ...(tokenValues.length ? [{ key: 'tokens', label: 'Token usage / execution' }] : []),
    ...(costValues.length && costValues.some((v: number) => v > 0) ? [{ key: 'cost', label: 'Cost / execution' }] : []),
    ...(locValues.length ? [{ key: 'loc', label: 'Lines of code (median)' }] : []),
    ...(toolErrorValues.length ? [{ key: 'toolErrors', label: 'Tool errors (median)' }] : []),
    ...(testRunValues.length ? [{ key: 'testRuns', label: 'Test runs (median)' }] : []),
    ...(reworkValues.length ? [{ key: 'rework', label: 'Rework edits (median)' }] : []),
  ];
  const matrixColumns = [
    {
      key: '_area', header: 'Area',
      renderCell: (r: any) => <Text type="body" weight="semibold">{r.label}</Text>,
    },
    ...matrixConfigs.map((c: any) => ({
      key: `m-${c.snapshotId}`,
      header: configLabel(c),
      renderCell: (r: any) => matrixCell(r.key, c),
    })),
  ];

  return (
    <VStack gap={5}>
      {embedded ? null : (
        <PageHeader
          title={`Result: ${data.taskSetName}`}
          description={headerDescription}
        />
      )}
      <ErrorBanner error={error ?? null} onRetry={onReload} />
      <VStack gap={2}>
        <Heading level={2}>Conclusion</Heading>
        <HStack gap={2} wrap="wrap" vAlign="center">
          <Text type="large" weight="semibold">{verdict.headline}</Text>
          {verdict.supporting && <Text type="body">{verdict.supporting}</Text>}
        </HStack>
      </VStack>

      {matrixConfigs.length >= 2 ? (
        <VStack gap={2}>
          <Heading level={2}>Side-by-side comparison</Heading>
          <Card padding={0}>
            <TableScroll><Table data={matrixAreas} columns={matrixColumns as any} idKey="key" /></TableScroll>
          </Card>
          <Text type="supporting">Lowest rank sum wins. Median time breaks ties.</Text>
        </VStack>
      ) : null}

      {!isSummary ? (
      <Collapsible
        defaultIsOpen={false}
        trigger={(
          <VStack gap={1}>
            <Text type="large" weight="semibold">Supporting points</Text>
            <Text type="supporting">Completion, speed and per-task wins behind the matrix.</Text>
          </VStack>
        )}
      >
        <VStack gap={3}>
          <Card>
            <VStack gap={3}>
              <Heading level={3}>Completion</Heading>
              {configurations.map((c: any) => {
                const isWinner = winner?.snapshotId === c.snapshotId;
                return (
                  <VStack key={c.snapshotId} gap={1}>
                    <HStack gap={2} hAlign="between" vAlign="center">
                      <Text type="body" weight={isWinner ? 'semibold' : undefined}>{configLabel(c)}</Text>
                      <Text type="body" weight="semibold">{c.successful}/{c.planned} succeeded</Text>
                    </HStack>
                    <ProgressBar
                      label={`${configLabel(c)} completion`}
                      value={c.planned ? Math.round((c.successful / c.planned) * 100) : 0}
                      variant={isWinner ? 'success' : 'neutral'}
                      isLabelHidden
                    />
                  </VStack>
                );
              })}
            </VStack>
          </Card>
          <Card>
            <VStack gap={3}>
              <Heading level={3}>Speed (median per execution)</Heading>
              {configurations.map((c: any) => {
                const isWinner = winner?.snapshotId === c.snapshotId;
                return (
                  <VStack key={c.snapshotId} gap={1}>
                    <HStack gap={2} hAlign="between" vAlign="center">
                      <Text type="body" weight={isWinner ? 'semibold' : undefined}>{configLabel(c)}</Text>
                      <Text type="body" weight="semibold">
                        {c.duration.median === null ? 'no figure yet' : fmtDuration(c.duration.median)}
                      </Text>
                    </HStack>
                    <ProgressBar
                      label={`${configLabel(c)} median duration`}
                      value={c.duration.median !== null && maxMedian > 0 ? Math.round((c.duration.median / maxMedian) * 100) : 0}
                      variant={isWinner ? 'success' : 'neutral'}
                      isLabelHidden
                    />
                    {c.duration.median !== null ? (
                      <Text type="supporting">
                        {fmtDuration(c.duration.min)}–{fmtDuration(c.duration.max)} · {c.duration.executionCount} executions
                      </Text>
                    ) : null}
                  </VStack>
                );
              })}
              <Text type="supporting">A shorter bar is faster. The longest median sets the scale.</Text>
            </VStack>
          </Card>
          {embedded && headToHead.problemsCompared === 0 ? null : (
          <Card>
            <VStack gap={3}>
              <Heading level={3}>Per task</Heading>
              {headToHead.problemsCompared === 0 ? (
                <Text type="body">No tasks can be compared directly (duration missing for at least one model).</Text>
              ) : configurations.map((c: any) => {
                const wins = headToHead.wins[c.snapshotId] ?? 0;
                const isLeader = perTaskLeaderId === c.snapshotId;
                return (
                  <VStack key={c.snapshotId} gap={1}>
                    <HStack gap={2} hAlign="between" vAlign="center">
                      <Text type="body" weight={isLeader ? 'semibold' : undefined}>{configLabel(c)}</Text>
                      <Text type="body" weight="semibold">{wins} of {headToHead.problemsCompared} fastest</Text>
                    </HStack>
                    <ProgressBar
                      label={`${configLabel(c)} tasks fastest`}
                      value={Math.round((wins / headToHead.problemsCompared) * 100)}
                      variant={isLeader ? 'success' : 'neutral'}
                      isLabelHidden
                    />
                  </VStack>
                );
              })}
            </VStack>
          </Card>
          )}
        </VStack>
      </Collapsible>
      ) : null}

      {verbosity !== 'summary' ? (
        <VStack gap={2}>
          <Heading level={2}>Details per task</Heading>
          <Card padding={0}>
            <TableScroll minWidth={640}><Table data={perProblem} columns={perProblemColumns as any} idKey="problemId" emptyState="No tasks in this job." /></TableScroll>
          </Card>
        </VStack>
      ) : null}

      {isFull ? (
      <VStack gap={2}>
        <Heading level={2}>Contributors</Heading>
        <VStack gap={2}>
          {configurations.map((c: any) => (
            <Text key={c.snapshotId} type="body">
              {configLabel(c)}:{' '}
              {c.eligibleExecutionIds.length === 0 ? (
                <Text type="supporting">no eligible durations</Text>
              ) : c.eligibleExecutionIds.map((id: string, i: number) => (
                <span key={id}>
                  {i > 0 ? ', ' : ''}
                  <Link href={`/executions/${id}`} onClick={(e) => { e.preventDefault(); navigate(`/executions/${id}`); }}>
                    execution {id.slice(0, 8)}…
                  </Link>
                </span>
              ))}
            </Text>
          ))}
        </VStack>
      </VStack>
      ) : null}

      {isFull ? (
      <VStack gap={2}>
        <Heading level={2}>Conditions and exclusions</Heading>
        <VStack gap={3}>
          {configurations.map((c: any) => (
            <Card key={c.snapshotId}>
              <VStack gap={1}>
                <HStack gap={2} vAlign="center">
                  <Text type="large" weight={winner?.snapshotId === c.snapshotId ? 'semibold' : undefined}>{configLabel(c)}</Text>
                  {winner?.snapshotId === c.snapshotId ? <Badge variant="success" label="Winner" /> : null}
                </HStack>
                <Text type="supporting">{c.provider}/{c.modelId} · Pi {c.piVersion ?? '?'} · {c.runner ?? '?'}</Text>
                <Text type="supporting">
                  {(c.packagesResolved ?? []).length
                    ? `Packages: ${(c.packagesResolved ?? []).map((p: any) => `${p.slug} ${p.version} (${String(p.commit).slice(0, 7)})`).join(', ')} · `
                    : ''}
                  {c.extensionCount} extension file(s)
                  {c.limits ? ` · limits ${c.limits.timeLimitS}s / ${c.limits.cpus} CPU / ${c.limits.memoryMb} MB` : ''}
                </Text>
                <Text type="supporting">
                  Excluded from the duration figure:{' '}
                  {Object.entries(c.exclusions ?? {}).filter(([reason, n]: any) => reason !== 'normalized' && n > 0).length
                    ? Object.entries(c.exclusions).filter(([reason, n]: any) => reason !== 'normalized' && n > 0).map(([s, n]: any) => `${s} × ${n}`).join(' · ')
                    : 'none'}
                </Text>
              </VStack>
            </Card>
          ))}
        </VStack>
      </VStack>
      ) : null}

      {children}
    </VStack>
  );
}

const ACTIVE_JOB_STATUSES = ['waiting', 'running', 'cancelling'];

function ProjectedPlacement({ projection, navigate }: { projection: any; navigate: (p: string) => void }) {
  const rows = projection?.rows ?? [];
  if (!projection || !rows.some((r: any) => r.duration?.median != null || r.score != null)) return null;
  return (
    <VStack gap={3}>
      <Heading level={2}>Projected placement</Heading>
      <Text type="supporting">
        Assumed final ranking in {projection.setName} if the current run continues like this.
        Dashed rows come from this running job ({projection.job.succeeded} of {projection.job.planned} executions finished so far);
        solid rows are finished results in the same group. Ranks use the same criteria as the final comparison.
      </Text>
      <Ranking
        report={projection}
        navigate={navigate}
        link={(row: any) => `/results/config-group/${projection.groupId}?config=${encodeURIComponent(row.preset ?? row.id)}`}
      />
    </VStack>
  );
}

export function JobResultsPage({ jobId, navigate }: { jobId: string; navigate: (p: string) => void }) {
  const [intervalMs, setIntervalMs] = useState(2000);
  const { data, error, loading, reload } = usePolling<any>(() => apiGet(`/api/jobs/${jobId}/comparison`), intervalMs, true);
  useEffect(() => {
    if (data) setIntervalMs(ACTIVE_JOB_STATUSES.includes(data.status) ? 2000 : 0);
  }, [data]);
  if (loading && !data) return <Loading />;
  if (!data) return <ErrorBanner error={error ?? 'Result not found.'} onRetry={reload} />;
  const isActive = ACTIVE_JOB_STATUSES.includes(data.status);
  const succeeded = data.configurations.reduce((n: number, c: any) => n + c.successful, 0);
  const planned = data.configurations.reduce((n: number, c: any) => n + c.planned, 0);
  return (
    <VStack gap={4}>
      <Breadcrumb items={[{ label: 'Results', path: '/results' }, { label: data.taskSetName ?? 'Job result' }]} navigate={navigate} />
      {isActive ? (
        <Banner
          status="info"
          title="Preview report"
          description={`Live figures from the data available so far: ${succeeded} of ${planned} executions succeeded and the job is ${data.status}. Numbers update as executions finish; the final report is fixed when the job ends.`}
        />
      ) : null}
    {isActive && data.projection ? <ProjectedPlacement projection={data.projection} navigate={navigate} /> : null}
    <ComparisonReport
      data={data}
      navigate={navigate}
      error={error}
      onReload={reload}
      headerDescription={`Job from ${fmtDate(data.createdAt)} · ${data.configurations.length} configurations compared`}
    >
      <HStack gap={2}>
        <Button label="All results" variant="secondary" onClick={() => navigate('/results')} />
        <Button label="Open the job" variant="ghost" onClick={() => navigate(`/jobs/${jobId}`)} />
      </HStack>
    </ComparisonReport>
    </VStack>
  );
}

export function RerunSameTestButton({ jobId, navigate, status }: { jobId: string; navigate: (p: string) => void; status?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (status === 'waiting' || status === 'running' || status === 'cancelling') return null;
  return (
    <HStack gap={2} vAlign="center">
      <Button label="Rerun same test" size="sm" variant="ghost" isDisabled={busy}
        onClick={async (e) => {
          e.preventDefault();
          e.stopPropagation();
          setBusy(true);
          setError(null);
          try {
            const created = await apiSend<any>(`/api/jobs/${jobId}/replay`, 'POST');
            navigate(`/jobs/${created.id}`);
          } catch {
            setError('Could not start rerun.');
            setBusy(false);
          }
        }} />
      {error ? <Text type="supporting">{error}</Text> : null}
    </HStack>
  );
}

function RunList({ runs, navigate }: { runs: any[]; navigate: (p: string) => void }) {
  return (
    <Card>
      <VStack gap={3}>
        {runs.map((run: any) => (
          <HStack key={run.jobId} gap={3} wrap="wrap" vAlign="center">
            <Text type="body">{fmtDate(run.createdAt)}</Text>
            <JobStatusBadge status={run.status} />
            <Text type="supporting">{run.successful}/{run.planned} succeeded</Text>
            {run.winnerName ? (
              <Text type="supporting">
                Winner: <Text type="supporting" weight="semibold">{run.winnerName}</Text>
              </Text>
            ) : null}
            <Button label="Open" size="sm" variant="secondary" onClick={() => navigate(`/results/job/${run.jobId}`)} />
            <RerunSameTestButton jobId={run.jobId} navigate={navigate} status={run.status} />
          </HStack>
        ))}
      </VStack>
    </Card>
  );
}

function diffLines(aText: string, bText: string) {
  const a = String(aText ?? '').split('\n');
  const b = String(bText ?? '').split('\n');
  if (a.length * b.length > 4000000) return null;
  const dp = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: { type: 'same' | 'add' | 'del'; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push({ type: 'same', text: a[i] }); i += 1; j += 1; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ type: 'del', text: a[i] }); i += 1; }
    else { out.push({ type: 'add', text: b[j] }); j += 1; }
  }
  while (i < a.length) { out.push({ type: 'del', text: a[i] }); i += 1; }
  while (j < b.length) { out.push({ type: 'add', text: b[j] }); j += 1; }
  return out;
}

function commitUrl(source: string | null | undefined, commit: string) {
  if (!source) return null;
  const repo = source.replace(/\/$/, '').replace(/\.git$/, '');
  return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(repo) ? `${repo}/commit/${commit}` : null;
}

function VersionDiff({ label, group, navigate }: { label: string; group: any; navigate: (p: string) => void }) {
  const versions = group.versions;
  const [fromIdx, setFromIdx] = useState(0);
  const [toIdx, setToIdx] = useState(versions.length - 1);
  const from = versions[fromIdx];
  const to = versions[toIdx];
  const lines = useMemo(
    () => (from && to && fromIdx !== toIdx ? diffLines(from.content, to.content) : null),
    [from, to, fromIdx, toIdx],
  );
  const versionLabel = (v: any) => `v${v.version} (${String(v.sha256).slice(0, 8)})`;
  return (
    <VStack gap={2}>
      <HStack gap={2} vAlign="center" wrap="wrap">
        <Text type="body" weight="semibold">{group.name}</Text>
        <Text type="supporting">
          {label}:{' '}
          {versions.map((v: any, i: number) => {
            const url = v.commit ? commitUrl(v.source, v.commit) : null;
            return (
              <span key={v.sha256}>
                {i > 0 ? ' · ' : ''}{versionLabel(v)}
                {url ? <> · <a href={url} target="_blank" rel="noreferrer" title={'Open GitHub commit ' + v.commit}>{String(v.commit).slice(0, 7)}</a></> : null}
              </span>
            );
          })}
        </Text>
      </HStack>
      <HStack gap={2} wrap="wrap">
        <NativeSelect label="From version" value={String(fromIdx)} onChange={(v: string) => setFromIdx(Number(v))}>
          {versions.map((v: any, i: number) => <option key={v.sha256} value={i}>{versionLabel(v)}</option>)}
        </NativeSelect>
        <NativeSelect label="To version" value={String(toIdx)} onChange={(v: string) => setToIdx(Number(v))}>
          {versions.map((v: any, i: number) => <option key={v.sha256} value={i}>{versionLabel(v)}</option>)}
        </NativeSelect>
        {to?.executionId ? (
          <Button label={`Open a ${versionLabel(to)} run`} size="sm" variant="secondary" onClick={() => navigate(`/executions/${to.executionId}`)} />
        ) : null}
      </HStack>
      {fromIdx === toIdx ? (
        <Text type="supporting">Pick two different versions to see the difference.</Text>
      ) : lines === null ? (
        <Text type="supporting">This version is too large for a line diff. Open a run of each version to read the stored files.</Text>
      ) : (
        <VStack className="bench-diff">
          {lines.map((line, i) => (
            <pre key={i} className={`bench-diff-line bench-diff-${line.type}`}>{line.type === 'add' ? '+ ' : line.type === 'del' ? '- ' : '  '}{line.text || ' '}</pre>
          ))}
        </VStack>
      )}
    </VStack>
  );
}

export function SkillVersionsPanel({ groupId, navigate }: { groupId: string; navigate: (p: string) => void }) {
  const { data, error, reload, loading } = usePolling<any>(() => apiGet(`/api/results/skill-versions?groupId=${encodeURIComponent(groupId)}`), 0, true);
  if (error) return <ErrorBanner error={error} onRetry={reload} />;
  if (loading) return <Loading />;
  if (!data || (!data.skills?.length && !data.extensions?.length)) return <Text type="supporting">No changes to saved skills or extensions in this group.</Text>;
  return (
    <VStack gap={3}>
      <Heading level={2}>Skill and extension versions</Heading>
      <Text type="supporting">
        When a skill or extension changes, each result keeps the version it ran with. These file versions follow first use. The configuration comparison shows Git commits when recorded.
      </Text>
      {(data.skills ?? []).map((group: any) => (
        <Card key={`skill-${group.name}`}>
          <VersionDiff label="Skill" group={group} navigate={navigate} />
        </Card>
      ))}
      {(data.extensions ?? []).map((group: any) => (
        <Card key={`extension-${group.name}`}>
          <VersionDiff label="Extension" group={group} navigate={navigate} />
        </Card>
      ))}
    </VStack>
  );
}
