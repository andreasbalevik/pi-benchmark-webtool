import { ObservationSummary, type Observations } from '../ObservationSummary';
import { winningMargin, referenceSummary, type Pair } from '../winningMargin';
import { useState, type ReactNode } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import {
  ArrowRight, Check, ChevronRight, CircleHelp, Layers3, Play, X,
  Plus, ShieldCheck, Trophy,
} from 'lucide-react';
import { apiGet, apiSend } from '../api';
import {
  Breadcrumb, ConfirmDialog, EmptyNotice, ErrorBanner, fmtDate, fmtDuration, JobStatus, Loading,
  PageHeader, usePolling, commitUrl, follow,
} from '../components';
import { ArchivedResults, RerunSameTestButton, SkillVersionsPanel } from './ResultsPage';

type Navigate = (path: string) => void;
type Row = {
  observations?: Observations;
  id: string; name: string; version: number; versionId: string; score?: number;
  record?: { wins: number; draws: number; losses: number };
  versionCount?: number;
  evidence: { medianTime: number | null; medianTokens: number | null; runFailures: number; totalTasks: number; missing: number; incorrect: number; unverified: number; singles: number; verifiedTasks?: number; passRate: number | null; usableRate: number | null; trials: number; usable: number; passed: number; tasks: number; spread: number | null };
  decision?: Pair; reference?: Pair; isReference?: boolean;
  place?: number; provisional?: boolean; pending?: boolean; preset?: string;
  selection: 'only' | 'best' | 'tie' | 'coverage';
  duration: { executionCount: number; median: number | null; min: number | null; max: number | null; distinctIterationCount: number };
  usage: { meanPerExecution: number } | null;
  cost: { meanPerExecution: number } | null;
  loc: { median: number | null; executions: number } | null;
  process: { toolErrors: number | null; testRuns: number | null; reworkEdits: number | null; executions: number } | null;
  successful: number; available: number; exclusions: Record<string, number>; excluded: number; executionIds: string[];
  versions: Report; firstSeen: string; modelId: string; piVersion: string;
  models?: { provider: string | null; modelId: string | null }[];
  revisions: { source: string; commit: string; committedAt?: string; path?: string; recency?: string }[];
  skills: { folder: string; version: number; sha256: string }[];
  packages: { slug: string; version: string; commit: string }[];
  newest?: {
    version: number; versionId: string; modelId?: string | null;
    skills?: { folder: string; version: number | null }[];
    provisional?: boolean;
    duration: { median: number | null };
    sharedExecutions: number; deltaPct: number | null;
  } | null;
};
type Report = {
  award?: { repeats: number; minRepeats: number; effect: number; minEffect: number; p: number; alpha: number; points: boolean; consistent: boolean };
  partial?: boolean; rows: Row[]; winnerId: string | null; iterations: number; matched: number; comparable: boolean; mixedModels?: boolean; observationsOnly?: boolean;
};
type Run = {
  sleepRetries?: {id: string; preset: string}[];
  id: string; setKey: string; name: string; createdAt: string; status: string;
  successful: number; planned: number; versions: string[];
};
type TaskResult = {
  setId: string | null; setName: string | null; taskOrdinal: number;
  problemId: string; title: string; report: Report;
};
type Group = {
  name: string; id: string; groupId: string | null; modelId: string; createdAt: string;
  memberCount: number; setCount: number; runCount: number; overall: Report; runs: Run[];
  byModel?: { modelId: string; report: Report }[];
  taskSets: { scopes?: {id: string; model: string}[]; name: string; key: string; id: string; modelIds?: string[]; report: Report }[];
  difficulties?: { difficulty: string; taskCount: number; report: Report }[];
};

function rowModelLabel(row: Row) {
  const models = [...new Set((row.models ?? []).map(m => m.modelId).filter(Boolean))];
  return models.join(' · ') || row.modelId;
}

function count(n: number, label: string) {
  return n.toLocaleString('en-US') + ' ' + label + (n === 1 ? '' : 's');
}

function shortDate(iso: string) {
  return new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function groupPath(id: string, set?: string | null, config?: string, difficulty?: string) {
  const params = new URLSearchParams();
  if (set) params.set('set', set);
  if (config) params.set('config', config);
  if (difficulty) params.set('difficulty', difficulty);
  return '/results/config-group/' + id + (params.size ? '?' + params : '');
}

function summary(group: Group) {
  return [group.modelId, count(group.setCount, 'task set'), count(group.runCount, 'run')].filter(Boolean).join(' · ');
}

function leader(report: Report) {
  return report.rows.find(row => row.id === report.winnerId);
}

// The row to highlight everywhere: the outright winner, or — when the
// basis is provisional or partial and no winner is awarded — the unique
// leader. Same visual treatment on every surface.
function leadingRow(report: Report) {
  const winner = leader(report);
  if (winner) return winner;
  if (!report.comparable || report.rows.length < 2) return null;
  const [first, second] = report.rows;
  return first && !first.pending && second?.score !== first.score ? first : null;
}

function margin(report: Report, versions = false) {
  const [first, second] = report.rows;
  if (!first.decision || !second) return '';
  return winningMargin(first.decision, resultLabel(second, versions));
}

function verdict(report: Report) {
  if (report.observationsOnly) return 'Provisional order';
  if (report.mixedModels) return 'Different models · no ranking';
  if (!report.matched) return 'No shared measurements';
  if (report.rows.length < 2) return 'Single entry';
  if (!report.comparable) return 'Repeat the same task to compare';
  return report.winnerId ? '' : 'No clear winner';
}

function resultLabel(row: Row, versions: boolean) {
  return versions ? 'Setup v' + row.version : row.name + ' setup v' + row.version;
}

function Method({ onClose }: { onClose: () => void }) {
  return (
    <Dialog isOpen onOpenChange={open => { if (!open) onClose(); }} purpose="form">
      <VStack gap={4} maxWidth={520} className="method">
        <Heading level={2}>How ranking works</Heading>
        <Text>A check marks the deciding win against Plain Pi. A cross marks a loss. W–D–L counts all wins, draws and losses. A draw counts as half a win for placement.</Text>
        <Text>A trophy requires 5 or more runs per shared task for each setup, a lead of at least 10% on the deciding metric (10 percentage points for rates), and p &lt; 0.05 against each opponent. Time and token comparisons require passed checks.</Text>
        <Text>The two-sided sign test counts distinct tasks favoring each setup, ignoring ties. At least six decisive tasks are needed. Repeating one task cannot add votes. The table shows the weakest result for each requirement. Live rankings remain provisional.</Text>
        <Text>A winner must beat every other setup head to head. We compare task pass rates on tasks assessed for everyone, then the share of usable results. Each task counts equally. Unverified solutions can be usable but have no confirmed pass.</Text>
        <Text>Next we compare median time, then average tokens when complete, then time variation within tasks. Time and token changes show the median of the differences divided by the larger value on each shared task. Negative means less than Plain Pi. Differences under 2% of the larger value count as ties. For variation we use 2% of typical task time.</Text>
        <Text>Each task uses all available repetitions within the same model and environment. A single measurement keeps its place with a warning. Retries add time and tokens.</Text>
        <Text>Spread is the median absolute deviation within each task, summarized by its median. The Measurements section keeps raw values and changes relative to Plain Pi. These are observed differences, not confidence estimates.</Text>
        <Text>Each configuration is ranked once, by its best version. Versions are independent and are never merged; open a configuration for individual versions. Uneven coverage uses the fraction of head-to-head points earned against comparable opponents. Passes and usable results need a 5-point margin to decide a pair; smaller gaps fall through to time, tokens and spread. High spread on the leader is flagged in the verdict. Only shared passes count for time and tokens on checked runs. Unknown results are excluded from pass rates.</Text>
        <Button label="Close" onClick={onClose} />
      </VStack>
    </Dialog>
  );
}

export function MethodButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" label="How ranking works" icon={<CircleHelp size={16} />} variant="ghost" onClick={() => setOpen(true)} />
      {open && <Method onClose={() => setOpen(false)} />}
    </>
  );
}

function percent(value: number | null, signed = false) {
  if (value == null) return '—';
  const magnitude = Math.abs(value);
  const sign = value < 0 ? '−' : signed && value > 0 ? '+' : '';
  const digits = magnitude > 0 && magnitude < 0.1 ? '<0.1' : Number(magnitude.toFixed(1));
  return sign + digits + '%';
}

const criteria = [
  { key: 'passes', label: 'Passed ↑', title: 'Pass rate per task' },
  { key: 'usable', label: 'Usable ↑', title: 'Usable results per task' },
  { key: 'time', label: 'Δ Time ↓', title: 'Median paired time difference' },
  { key: 'tokens', label: 'Δ Tokens ↓', title: 'Median paired token difference' },
  { key: 'spread', label: 'Spread ↓', title: 'Typical variation within a task' },
] as const;

function RecordBar({ record }: { record: NonNullable<Row['record']> }) {
  const { wins, draws, losses } = record;
  return (
    <VStack gap={1} className="record">
      <b>{wins}–{draws}–{losses}</b>
      <i className="record-bar" aria-hidden="true">
        <i style={{ flexGrow: wins }} /><i style={{ flexGrow: draws }} /><i style={{ flexGrow: losses }} />
      </i>
    </VStack>
  );
}

function Revision({ row }: { row: Row }) {
  return (
    <VStack gap={1}>
      <b>Setup version {row.version}</b>
      {row.revisions.map((revision, i) => {
        const repo = revision.source.replace(/\/$/, '').replace(/\.git$/, '');
        const url = commitUrl(revision.source, revision.commit);
        const pkg = row.packages.find(p => p.commit === revision.commit);
        const sha = revision.commit.slice(0, 8);
        return (
          <VStack gap={0} key={i}>
            <Text type="supporting">
              {revision.path?.split('/').at(-1) ?? pkg?.slug ?? repo.split('/').at(-1)}
              {pkg && !pkg.commit.startsWith(pkg.version) && ' ' + pkg.version} · {' '}
              {url ? <a href={url} target="_blank" rel="noreferrer" title={'Open GitHub commit ' + revision.commit}>{sha}</a> : sha}
            </Text>
            <Text type="supporting">
              {revision.committedAt ? shortDate(revision.committedAt) + (revision.recency ? ' · ' + revision.recency : '')
                : revision.recency ?? 'Commit date unavailable'}
            </Text>
          </VStack>
        );
      })}
      {row.skills.filter(skill => !row.revisions.some(r => r.path?.split('/').at(-1) === skill.folder)).map(skill =>
        <Text key={skill.folder} type="supporting">{skill.folder} · file SHA {skill.sha256.slice(0, 8)}</Text>)}
      {!row.revisions.length && <Text type="supporting">First run {shortDate(row.firstSeen)}</Text>}
    </VStack>
  );
}

export function Ranking({ report, link, navigate, preview = false, live = false }: {
  report: Report; link?: (row: Row) => string | undefined; navigate: Navigate; preview?: boolean; live?: boolean;
}) {
  const { rows, winnerId, comparable } = report;
  const award = report.award;
  const visible = preview ? rows.slice(0, 3) : rows;
  const ranked = Boolean(rows[0]?.record);
  const showDeltas = rows.some(row => row.reference);
  const rawLabels = ['Passed ↑', 'Usable ↑', 'Median', 'Tokens', 'Spread'];
  const tokenBasis = rows.some(row => row.reference?.tokenDelta != null);

  return (
    <table className="ranking" aria-label={link ? 'Configuration comparison' : 'Version comparison'}>
      {comparable && !preview && <caption className="award-checks">
        <HStack gap={3} wrap="wrap" vAlign="center">
          <Text weight="semibold">{live ? 'Preview' : winnerId ? 'Winner' : 'Winner requirements'}</Text>
          {award ? <>
            <Text>{award.repeats >= award.minRepeats ? '✓' : '○'} Runs/task {award.repeats} · min {award.minRepeats}</Text>
            <Text>{award.effect >= award.minEffect ? '✓' : '○'} Lead {Number(award.effect.toFixed(2))}{award.points ? ' pp' : '%'} · min {award.minEffect}{award.points ? ' pp' : '%'}</Text>
            <Text>{award.consistent && award.p < award.alpha ? '✓' : '○'} p {Number(award.p.toPrecision(3))} · required &lt; {award.alpha}{!award.consistent ? ' · no task majority' : ''}</Text>
          </> : <Text>{report.partial ? 'Incomplete overlap' : 'Beat every opponent'} · ≥5 runs/task · ≥10% lead · p &lt; 0.05</Text>}
        </HStack>
      </caption>}
      <thead>
        <tr>
          <th scope="col">{link ? 'Configuration' : 'Version'}{showDeltas && ' · vs Plain Pi'}</th>
          {criteria.map(({ key, label, title }, i) => (
            <th scope="col" key={key} title={showDeltas ? title : undefined}>{showDeltas ? label : rawLabels[i]}</th>
          ))}
          <th scope="col" title={ranked ? 'Wins, draws and losses against all opponents' : 'Eligible timing measurements'}>{ranked ? 'W–D–L' : 'Samples'}</th>
        </tr>
      </thead>
      <tbody>
        {visible.map(row => {
          const path = link?.(row);
          const win = row.id === winnerId && !row.evidence.unverified;
          const position = 1 + rows.findIndex(r => r.score === row.score);
          const lead = !win && comparable && !row.pending && position === 1 && rows[1]?.score !== row.score;
          const title = row.name;
          const baseline = showDeltas && row.isReference && !row.reference && !row.pending;
          const pair = row.reference;
          const { passRate, usableRate, spread } = row.evidence;
          const values = {
            passes: percent(passRate == null ? null : 100 * passRate),
            usable: percent(usableRate == null ? null : 100 * usableRate),
            time: showDeltas ? percent(baseline && rows.some(r => r.reference?.timeDelta != null) ? 0 : pair?.timeDelta ?? null, true) : fmtDuration(ranked ? row.evidence.medianTime : row.duration.median),
            tokens: showDeltas ? percent(baseline && tokenBasis ? 0 : pair?.tokenDelta ?? null, true)
              : ranked ? row.evidence.medianTokens == null ? '—' : Math.round(row.evidence.medianTokens).toLocaleString('en-US')
              : row.usage ? Math.round(row.usage.meanPerExecution).toLocaleString('en-US') : '—',
            spread: fmtDuration(spread),
          };
          const version = !row.version ? null : link ? <small className="version" title={row.revisions.map(r => r.commit).join(', ')}>setup v{row.version}{!preview && row.revisions.length === 1 && ' · ' + row.revisions[0].commit.slice(0, 7)}</small> : null;
          return (
            <tr key={row.id} className={[baseline ? 'reference-row' : '', (win && !live) || lead ? 'winner-row' : '', path ? 'linked' : '', row.provisional ? 'provisional-row' : ''].filter(Boolean).join(' ') || undefined}>
              <th scope="row">
                <HStack gap={3} vAlign="center">
                  {(win && !live) || lead ? <Trophy size={18} className="trophy" role="img" aria-label={win && !live ? 'Winner' : 'Provisional leader'} />
                    : <small className="position">{row.place ?? (comparable && !row.pending ? position : '–')}</small>}
                  <VStack gap={0}>
                    {path ? <a href={path} onClick={follow(navigate, path)}>{title} {version}</a>
                      : link ? <b>{title} {version}</b> : <Revision row={row} />}
                    {report.mixedModels && <Text type="supporting">{rowModelLabel(row)}</Text>}
                  </VStack>
                  {(row.evidence.singles > 0 || row.evidence.unverified > 0) && (
                    <small className="run-status-warning" role="img"
                      aria-label="Limited evidence"
                      title={row.evidence.singles + ' single measurements · ' + row.evidence.unverified + ' unverified'}>⚠</small>
                  )}
                </HStack>
              </th>
              {criteria.map(({ key, label }, index) => {
                const decides = pair?.metric === key;
                const won = decides && pair.advantage > 0;
                const Icon = won ? Check : X;
                return (
                  <td key={key} className={decides ? won ? 'deciding-win' : 'deciding-loss' : undefined}>
                    <small className="mobile-label">{showDeltas ? label + (key === 'time' || key === 'tokens' ? ' vs Plain Pi' : '') : rawLabels[index]}</small>
                    <strong>
                      {row.pending && ranked ? '—' : values[key]}
                      {decides && <Icon size={15} role="img" aria-label={won ? 'Deciding win' : 'Deciding loss'} />}
                    </strong>
                  </td>
                );
              })}
              <td className="score">
                <small className="mobile-label">{ranked ? 'W–D–L' : 'Samples'}</small>
                {row.record ? <RecordBar record={row.record} /> : <b>{ranked ? '—' : row.duration.executionCount}</b>}
                {path && <ChevronRight size={16} aria-hidden="true" />}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function Basis({ report }: { report: Report }) {
  const first = report.rows[0]?.evidence;
  const excluded = report.rows.reduce((n, row) => n + (row.observations?.excluded ?? 0), 0);
  const compacted = report.rows.reduce((n, row) => n + (row.observations?.completed ?? 0), 0);
  const measured = report.rows.some(row => row.observations?.measured);
  return (
    <HStack gap={2} wrap="wrap" vAlign="center" className="basis">
      <ShieldCheck size={16} />
      {report.partial ? 'Partial coverage' : first && <>
        {count(report.iterations, 'iteration')} · {first.verifiedTasks ?? 0}/{first.totalTasks} shared passes
      </>}
      {excluded > 0 && ' · ' + excluded + ' excluded for sleep'}
      {measured && ' · ' + count(compacted, 'compaction')}
    </HStack>
  );
}

function Verdict({ report, versions = false, note }: { report: Report; versions?: boolean; note?: string }) {
  const text = verdict(report);
  if (report.comparable) {
    const [first, second] = report.rows;
    const tie = first.score === second?.score;
    const status = report.observationsOnly || first.evidence.unverified ? 'Provisional' : tie ? '' : report.winnerId ? 'Winner' : 'Leader';
    const { spread, medianTime } = first.evidence;
    const highSpread = !tie && spread != null && medianTime != null && medianTime > 0 && spread / medianTime >= 0.1;
    return <HStack className="result-intro verdict" gap={3} vAlign="center">
      <Text weight="semibold">{tie ? 'Shared lead' : resultLabel(first, versions)}</Text>
      <Text type="supporting">{[status, highSpread ? 'high spread' : ''].filter(Boolean).join(' · ')}</Text>
    </HStack>;
  }
  if (!text) return null;
  return (
    <HStack className="result-intro verdict" gap={3} wrap="wrap" vAlign="center">
      <Text weight="semibold">{text}</Text>
      {report.matched > 0 && <Text type="supporting">{count(report.iterations, 'iteration')} · {report.matched} shared</Text>}
      {note && <Text type="supporting">{note}</Text>}
    </HStack>
  );
}

export function ResultsList({ tab, navigate }: { tab: 'groups' | 'tasks' | 'archive'; navigate: Navigate }) {
  const [query, setQuery] = useState('');
  const { data, loading, error, reload } = usePolling(() => apiGet<{ items: Group[] }>('/api/results/dashboard'), 0);
  const groups = data?.items ?? [];
  const matches = groups.filter(group =>
    [group.name, group.modelId, ...group.overall.rows.map(row => row.name)].join(' ').toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <VStack gap={5}>
      <HStack vAlign="center" hAlign="between" wrap="wrap" gap={2}>
        <PageHeader title="Results" />
        <MethodButton />
      </HStack>
      <HStack gap={3} vAlign="center" hAlign="between" wrap="wrap" className="result-tabs">
        <TabList edge="outsetStart" value={tab}
          onChange={next => navigate(next === 'archive' ? '/results?archived' : next === 'tasks' ? '/results/tasks' : '/results')}>
          <Tab label="Configuration groups" value="groups" endContent={data && <Badge label={String(groups.length)} />} />
          <Tab label="Tasks" value="tasks" />
          <Tab label="Archived" value="archive" />
        </TabList>
        {tab !== 'archive' && <TextInput label={tab === 'tasks' ? 'Search tasks' : 'Search groups'} type="search" isLabelHidden placeholder={tab === 'tasks' ? 'Search tasks' : 'Search groups'}
          startIcon="search" hasClear width="15rem" value={query} onChange={setQuery} />}
      </HStack>
      {tab === 'archive' ? <ArchivedResults navigate={navigate} /> : tab === 'tasks' ? (
        <TaskResults navigate={navigate} query={query} />
      ) : (
        <VStack gap={5}>
          <ErrorBanner error={error} onRetry={reload} />
          {loading && <Loading />}
          {data && !groups.length && (
            <VStack gap={4} className="panel onboarding" padding={6}>
              <Heading level={2}>Set up your first comparison</Heading>
              <Text>Start with a task set and a configuration group. Each new group includes plain Pi as a reference.</Text>
              <HStack gap={3} wrap="wrap">
                <Button icon={<Plus size={16} />} label="New task set" onClick={() => navigate('/task-sets/new')} />
                <Button icon={<Layers3 size={16} />} label="New group" onClick={() => navigate('/configurations/groups/new')} />
              </HStack>
            </VStack>
          )}
          {groups.length > 0 && !matches.length && (
            <EmptyNotice title="No matching groups" actionLabel="Clear search" onAction={() => setQuery('')} />
          )}
          {matches.map(group => {
            const path = groupPath(group.id);
            return (
              <VStack key={group.id} as="section" className="panel">
                <a className="group-heading" href={path} onClick={follow(navigate, path)}>
                  <Layers3 className="group-icon" />
                  <VStack gap={1}>
                    <Heading level={2}>{group.groupId ? group.name : 'Ungrouped · ' + group.name}</Heading>
                    <Text type="supporting">{summary(group)}</Text>
                  </VStack>
                  <HStack gap={2} vAlign="center" className="open-group">
                    <Text color="inherit">View group</Text><ArrowRight size={17} />
                  </HStack>
                </a>
                {group.overall.rows.length ? (
                  <>
                    <Verdict report={group.overall} />
                    <Ranking report={group.overall} preview navigate={navigate} link={row => groupPath(group.id, null, row.id)} />
                    <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2} className="group-foot">
                      <Basis report={group.overall} />
                      <HStack gap={2} vAlign="center">
                        <time dateTime={group.createdAt}>Last run {shortDate(group.createdAt)}</time>
                        {group.overall.rows.length > 3 && <a href={path} onClick={follow(navigate, path)}>All {group.overall.rows.length} configurations</a>}
                      </HStack>
                    </HStack>
                  </>
                ) : (
                  <HStack gap={3} vAlign="center" wrap="wrap" className="group-foot" hAlign="between">
                    <Text type="supporting">{count(group.memberCount, 'configuration')} · No finished runs yet</Text>
                    <Button label="Set up run" size="sm" onClick={() => navigate('/run?groupId=' + group.id)} />
                  </HStack>
                )}
              </VStack>
            );
          })}
        </VStack>
      )}
    </VStack>
  );
}

function TaskResults({ navigate, query }: { navigate: Navigate; query: string }) {
  const { data, loading, error, reload } = usePolling(() => apiGet<{ items: TaskResult[] }>('/api/results/tasks'), 0);
  const tasks = data?.items ?? [];
  const needle = query.trim().toLowerCase();
  const matches = needle ? tasks.filter(task =>
    [task.setName, task.title, task.problemId, '#' + task.taskOrdinal, ...task.report.rows.map(row => row.name)]
      .join(' ').toLowerCase().includes(needle)) : tasks;

  return (
    <VStack gap={5}>
      <Text type="supporting">Top 3 per task · pooled across all groups</Text>
      <ErrorBanner error={error} onRetry={reload} />
      {loading && <Loading />}
      {data && !tasks.length && (
        <EmptyNotice title="No tasks measured yet" description="Finished runs appear here per task, with the three best configurations for each task." />
      )}
      {data && tasks.length > 0 && !matches.length && (
        <EmptyNotice title="No matching tasks" description="No task, task set or configuration matches the search." />
      )}
      {matches.map(task => (
        <VStack key={(task.setId ?? task.setName ?? '') + '/' + task.taskOrdinal + '/' + task.problemId} as="section" className="panel">
          <VStack gap={1}>
            <Heading level={2}>#{task.taskOrdinal} {task.title}</Heading>
            <Text type="supporting">{[task.setName, 'Problem ' + task.problemId].filter(Boolean).join(' · ')}</Text>
          </VStack>
          <Verdict report={task.report} />
          <Ranking report={task.report} navigate={navigate} link={row => '/executions/' + row.executionIds[0]} />
          <Basis report={task.report} />
        </VStack>
      ))}
    </VStack>
  );
}

function Disclosure({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="panel disclosure" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>{label}<ChevronRight size={18} /></summary>
      {open && <VStack padding={4} gap={4}>{children}</VStack>}
    </details>
  );
}

function Evidence({ report, navigate, versions }: { report: Report; navigate: Navigate; versions: boolean }) {
  return (
    <Disclosure label="Measurements">
      {report.rows.map(row => (
        <VStack key={row.id} gap={1}>
          <Text weight="semibold">{resultLabel(row, versions)}</Text>
          <ObservationSummary data={row.observations} />
          {row.id === report.winnerId && row.decision && <Text>{margin(report, versions)}</Text>}
          <Text>{row.evidence.passed} passed · {row.evidence.incorrect} incorrect · {row.evidence.missing} missing · {row.evidence.unverified} unverified · {row.evidence.runFailures} run failures</Text>
          <Text type="supporting">{row.evidence.singles} measured once · {row.evidence.verifiedTasks ?? 0}/{row.evidence.totalTasks} shared passes</Text>
          {row.newest && <Text type="supporting">Newest setup v{row.newest.version} · {row.newest.provisional ? 'Running' : fmtDuration(row.newest.duration.median)}</Text>}
          <Text>{rowModelLabel(row)} · Pi {row.piVersion ?? 'unknown'}
            {row.skills.map(s => ' · skill ' + s.folder + ' v' + s.version)}
            {row.packages.map(p => ' · ' + p.slug + ' ' + p.version + ' (' + p.commit?.slice(0, 7) + ')')}
          </Text>
          <Text type="supporting">
            {count(row.duration.distinctIterationCount, 'iteration')} · {count(row.executionIds.length, 'execution')}
            {Object.entries(row.exclusions).filter(([key]) => key !== 'normalized' && key !== 'unmatched' && key !== 'system_sleep').map(([reason, n]) => ' · ' + n + ' ' + reason.replaceAll('_', ' '))}
          </Text>
          {row.executionIds.length > 0 && (
            <Text type="supporting">Median {fmtDuration(row.duration.median)} · {fmtDuration(row.duration.min)} – {fmtDuration(row.duration.max)}
              {row.usage && ' · ' + Math.round(row.usage.meanPerExecution).toLocaleString('en-US') + ' tokens'}
              {row.cost && ' · $' + row.cost.meanPerExecution.toFixed(4) + ' per execution'}
            </Text>
          )}
          {row.newest && <Text type="supporting">
            Newest setup v{row.newest.version}
            {row.newest.skills?.map(s => ' · skill ' + s.folder + ' v' + s.version)}
            {row.newest.provisional ? ' · Running' : row.newest.deltaPct == null ? ' · No shared timings'
              : ' · ' + percent(row.newest.deltaPct, true) + ' median time on shared runs'}
          </Text>}
          {row.reference && <Text type="supporting">vs Plain Pi · {referenceSummary(row.reference)}</Text>}
          {(row.loc || row.process) && <Text type="supporting">
            Lines {row.loc?.median ?? '—'} · Errors {row.process?.toolErrors ?? '—'} · Tests {row.process?.testRuns ?? '—'} · Rework {row.process?.reworkEdits ?? '—'}
          </Text>}
          {row.executionIds.length > 0 && (
            <details>
              <summary>Source executions</summary>
              <HStack gap={2} wrap="wrap" paddingBlock={2}>
                {row.executionIds.map(id => <a key={id} href={'/executions/' + id}
                  onClick={follow(navigate, '/executions/' + id)}>{id.slice(0, 8)}</a>)}
              </HStack>
            </details>
          )}
        </VStack>
      ))}
    </Disclosure>
  );
}

function ScopeRows({ group, navigate }: { group: Group; navigate: Navigate }) {
  return (
    <VStack gap={3}>
      <Heading level={2}>By task set</Heading>
      <VStack className="panel">
        {group.taskSets.map(set => {
          const winner = leadingRow(set.report);
          const path = groupPath(group.id, set.key);
          const runs = group.runs.filter(run => run.setKey === set.key);
          return (
            <a key={set.key} className="scope-row" href={path} onClick={follow(navigate, path)}>
              <VStack gap={1}>
                <b>{set.name}</b>
                <Text type="supporting">{count(runs.length, 'run')} · {shortDate(runs[0].createdAt)}</Text>
              </VStack>
              <VStack gap={1}>
                <HStack gap={2} vAlign="center">
                  {winner ? <>{set.report.winnerId ? <Trophy size={16} className="trophy" /> : '1 · '}{winner.name} · setup v{winner.version}</> : verdict(set.report)}
                </HStack>
                <Text type="supporting">{margin(set.report) || count(set.report.iterations, 'iteration')}</Text>
              </VStack>
              <ChevronRight size={18} />
            </a>
          );
        })}
      </VStack>
    </VStack>
  );
}

function DifficultyRows({ group, navigate }: { group: Group; navigate: Navigate }) {
  const difficulties = group.difficulties ?? [];
  if (!difficulties.length) return null;
  return (
    <VStack gap={3}>
      <Heading level={2}>By task difficulty</Heading>
      <VStack className="panel">
        {difficulties.map(d => {
          const winner = leadingRow(d.report);
          const path = groupPath(group.id, null, undefined, d.difficulty);
          return (
            <a key={d.difficulty} className="scope-row" href={path} onClick={follow(navigate, path)}>
              <VStack gap={1}>
                <b>{d.difficulty}</b>
                <Text type="supporting">{count(d.taskCount, 'task')}</Text>
              </VStack>
              <VStack gap={1}>
                <HStack gap={2} vAlign="center">
                  {winner ? <>{d.report.winnerId ? <Trophy size={16} className="trophy" /> : '1 · '}{winner.name} · setup v{winner.version}</> : verdict(d.report)}
                </HStack>
                <Text type="supporting">{margin(d.report) || count(d.report.iterations, 'iteration')}</Text>
              </VStack>
              <ChevronRight size={18} />
            </a>
          );
        })}
      </VStack>
    </VStack>
  );
}

type BasisRow = {
  versionId: string | null; version: number; isNewest?: boolean; isRepresentative: boolean;
  unmeasured?: boolean; upstreamNewer?: boolean; provider?: string | null; modelId?: string | null;
  coveragePct: number; missingCount: number; pendingCount: number; pendingJobIds: string[];
};

function modelLabel(p: { provider?: string | null; modelId?: string | null }) {
  return p.modelId ? `${p.provider ? p.provider + '/' : ''}${p.modelId}` : 'the group model';
}

function PendingJobs({ ids, navigate }: { ids: string[]; navigate: Navigate }) {
  return <>{ids.map((id, index) => (
    <span key={id}>{index ? ', ' : ''}<a href={'/jobs/' + id} onClick={follow(navigate, '/jobs/' + id)}>#{id.slice(0, 8)}</a></span>
  ))}</>;
}

type MinimumBasis = {
  primarySet: { equalBudgetsOnly?: boolean; setName: string | null; taskCount: number } | null;
} & ({ versions: BasisRow[] } | { presets: (BasisRow & { presetId: string; presetName: string })[] });

function EqualizePanel({ group, config, navigate, setKey, scope }: {
  scope: string; setKey: string; group: Group; config?: Row; navigate: Navigate;
}) {
  const endpoint = config ? '/api/results/equalize-minimum' : '/api/results/equalize-group-minimum';
  const params = { groupId: group.id, setKey, scope, ...(config && { presetId: config.id }) };
  const { data, error } = usePolling(() => apiGet<MinimumBasis>(endpoint + '?' + new URLSearchParams(params)), 0);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  if (error && !data) return <ErrorBanner error={error} />;
  if (!data?.primarySet) return null;
  const set = data.primarySet;
  const rows = 'versions' in data ? data.versions.map(v => ({
    ...v, key: v.versionId ?? (v.upstreamNewer ? 'upstream' : 'unmeasured'),
    title: v.upstreamNewer ? 'New version upstream' : v.unmeasured ? 'New configuration'
      : `Setup version ${v.version}${v.isNewest ? ' · newest' : v.isRepresentative ? ' · in use' : ''}`,
    name: config?.name,
  })) : data.presets.map(p => ({
    ...p, key: p.presetId, name: p.presetName,
    title: p.presetName + (p.unmeasured ? ' · new' : p.upstreamNewer ? ' · new version upstream' : ' setup v' + p.version)
      + (p.isRepresentative ? ' · in use' : ''),
  }));
  const missing = rows.filter(v => v.missingCount > 0);
  if (!missing.length) return null;
  const needing = missing.filter(v => v.missingCount > v.pendingCount);
  const totalExecutions = needing.reduce((sum, v) => sum + v.missingCount - v.pendingCount, 0);

  const create = async () => {
    if (busy || !needing.length) return;
    setBusy(true);
    setActionError(null);
    try {
      await apiSend(endpoint, 'POST', params);
      setConfirming(false);
      navigate('/jobs');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <VStack gap={3}>
      <Heading level={2}>Equalize {config ? 'versions' : 'configurations'}</Heading>
      <Text type="supporting">
        {set.setName} · {rows[0].modelId} · {config ? count(set.taskCount, 'task') : 'newest versions'} · ≥5 per task · {count(totalExecutions, 'missing execution')}{set.equalBudgetsOnly ? ' · excludes legacy time limits' : ''}
      </Text>
      <ErrorBanner error={actionError} onRetry={() => setActionError(null)} />
      <VStack className="panel">
        {(config ? rows : missing).map(v => (
          <HStack key={v.key} className="manage-row" wrap="wrap" gap={3} vAlign="center" hAlign="between">
            <VStack className="row-title">
              <Text weight="semibold">
                {v.title}
              </Text>
              <Text type="supporting">
                {v.upstreamNewer && !config ? 'New version at source' : `${v.coveragePct}% coverage in ${set.setName}`}
                {v.missingCount === 0
                  ? ' · complete'
                  : v.pendingCount >= v.missingCount
                    ? <> · queued in <PendingJobs ids={v.pendingJobIds} navigate={navigate} /></>
                    : ` · needs ${count(v.missingCount - v.pendingCount, 'execution')}${v.pendingCount ? ` · ${count(v.pendingCount, 'execution')} already queued` : ''}`}
              </Text>
            </VStack>
          </HStack>
        ))}
        {needing.length > 0 && (
          <HStack className="group-foot" hAlign="end">
            <Button label="Fix basis" variant="primary" isDisabled={busy} onClick={() => setConfirming(true)} />
          </HStack>
        )}
      </VStack>
      {confirming && (
        <ConfirmDialog
          isOpen
          title="Fix the comparison basis?"
          body={(
            <VStack gap={2}>
              <Text weight="semibold">{set.setName} · {count(totalExecutions, 'execution')} to run</Text>
              <Text type="supporting">{count(set.taskCount, 'task')} · ≥5 per task · {count(needing.length, 'custom run')}</Text>
              {needing.map(v => (
                <Text key={v.key}>{v.name} {v.upstreamNewer ? '(new upstream)' : v.unmeasured ? '(new)' : 'setup v' + v.version} — {modelLabel(v)} — {count(v.missingCount - v.pendingCount, 'execution')}</Text>
              ))}
              <Text type="supporting">Each run uses its exact frozen version.</Text>
            </VStack>
          )}
          confirmLabel="Fix basis"
          isBusy={busy}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void create()}
        />
      )}
    </VStack>
  );
}

function VersionSets({ group, config, navigate }: { group: Group; config: Row; navigate: Navigate }) {
  const sets = group.taskSets.flatMap(set => {
    const report = set.report.rows.find(r => r.id === config.id)?.versions;
    return report ? [{ set, report }] : [];
  }).sort((a, b) => b.report.rows.length - a.report.rows.length);
  return (
    <VStack gap={3}>
      <Heading level={2}>Versions by task set</Heading>
      <VStack className="panel">
        {sets.map(({ set, report }) => {
          const path = groupPath(group.id, set.key, config.id);
          const winner = leadingRow(report);
          return (
            <a className="scope-row" key={set.key} href={path} onClick={follow(navigate, path)}>
              <VStack gap={1}><b>{set.name}</b>
                <Text type="supporting">{report.rows.map(r => 'setup v' + r.version).join(' · ')}</Text>
              </VStack>
              <VStack gap={1}>
                <Text>{winner ? 'Setup version ' + winner.version + (report.winnerId === winner.id ? ' won.' : ' leads.') : report.rows.length === 1 ? 'One version' : verdict(report)}</Text>
                <Text type="supporting">{margin(report, true) || count(report.iterations, 'iteration')}</Text>
              </VStack>
              <ChevronRight size={18} />
            </a>
          );
        })}
      </VStack>
    </VStack>
  );
}

function SleepRecovery({ run, preset, navigate }: { run: Run; preset?: string; navigate: Navigate }) {
  const [selection, select] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = (run.sleepRetries ?? []).filter(e => !preset || e.preset === preset).map(e => e.id);
  if (!ids.length) return null;

  async function retry() {
    if (busy) return;
    setBusy(true);
    try {
      await apiSend('/api/jobs/' + run.id + '/equalize-sleep', 'POST', { executionIds: selection });
      navigate('/jobs/' + run.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      select([]);
      setBusy(false);
    }
  }

  return (
    <VStack gap={2}>
      <HStack wrap="wrap" vAlign="center" gap={2}>
        <Text weight="semibold">Equalise · {run.name} · {fmtDate(run.createdAt)}</Text>
        <Button label={'Retry ' + ids.length + ' affected by sleep'} onClick={() => select(ids)} />
      </HStack>
      <ErrorBanner error={error} />
      {selection.length > 0 && <ConfirmDialog isOpen title="Retry affected executions?"
        body={<Text>{run.name} · {selection.length} provider runs with the original configurations</Text>}
        confirmLabel="Retry" isBusy={busy} onCancel={() => select([])} onConfirm={() => void retry()} />}
    </VStack>
  );
}

function RunRows({ runs, config, navigate }: { runs: Run[]; config?: Row; navigate: Navigate }) {
  return (
    <VStack gap={3}>
      <Heading level={2}>Individual runs</Heading>
      <VStack className="panel">
        {runs.map(run => {
          const path = '/results/job/' + run.id;
          const version = config?.versions.rows.find(row => run.versions.includes(row.id));
          return (
            <a key={run.id} className="scope-row" href={path} onClick={follow(navigate, path)}>
              <VStack gap={1}>
                <b>{run.name}{version && ' · v' + version.version}</b>
                <Text type="supporting">{fmtDate(run.createdAt)}</Text>
              </VStack>
              <HStack gap={2} wrap="wrap" vAlign="center">
                <JobStatus status={run.status} />
                <Text type="supporting">{run.successful}/{run.planned} succeeded in job</Text>
                <RerunSameTestButton jobId={run.id} navigate={navigate} status={run.status} />
              </HStack>
              <ChevronRight size={18} />
            </a>
          );
        })}
      </VStack>
    </VStack>
  );
}

export function GroupResultsPage({ groupKey, setKey, presetId, difficulty: difficultyParam, navigate }: {
  groupKey: string; setKey: string | null; presetId: string | null; difficulty?: string | null; navigate: Navigate;
}) {
  const { data, loading, error, reload } = usePolling(() =>
    apiGet<{ items: Group[] }>('/api/results/dashboard?groupId=' + encodeURIComponent(groupKey)), 0);
  const group = data?.items[0];
  if (loading) return <Loading />;
  if (!group) return <ErrorBanner error={error ?? 'Group not found.'} onRetry={reload} />;
  const set = group.taskSets.find(s => s.key === setKey);
  const difficulty = group.difficulties?.find(d => d.difficulty === difficultyParam);
  const scope = set?.report ?? difficulty?.report ?? group.overall;
  const config = scope.rows.find(row => row.id === presetId);
  if ((setKey && !set) || (difficultyParam && !difficulty) || (presetId && !config)) {
    return <EmptyNotice title="This result is no longer available" actionLabel="Go to group"
      onAction={() => navigate(groupPath(group.id))} />;
  }
  const report = config?.versions ?? scope;
  const runs = group.runs.filter(run => (!set || run.setKey === set.key)
    && (!config || config.versions.rows.some(row => run.versions.includes(row.id))));
  const items = [
    { label: 'Results', path: '/results' },
    { label: group.name, path: set || difficulty || config ? groupPath(group.id) : undefined },
    ...(set ? [{ label: set.name, path: config ? groupPath(group.id, set.key) : undefined }] : []),
    ...(difficulty && !set ? [{ label: difficulty.difficulty, path: config ? groupPath(group.id, null, undefined, difficulty.difficulty) : undefined }] : []),
    ...(config ? [{ label: config.name }] : []),
  ];
  const params = new URLSearchParams({ groupId: group.id });
  if (set) params.set('taskSetId', set.id);
  if (config) params.set('presetId', config.id);

  return (
    <VStack gap={5} key={groupPath(group.id, setKey, presetId ?? undefined, difficultyParam ?? undefined)}>
      <Breadcrumb items={items} navigate={navigate} />
      <HStack gap={3} hAlign="between" vAlign="center" wrap="wrap">
        <PageHeader title={config?.name ?? set?.name ?? difficulty?.difficulty ?? group.name}
          description={config ? count(report.rows.length, 'version') + ' · ' + count(runs.length, 'run')
            : set ? count(runs.length, 'run') + ' · ' + (set.modelIds?.join(' · ') || group.modelId)
            : difficulty ? count(difficulty.taskCount, 'task') + ' · ' + ([...new Set(difficulty.report.rows.map(r => r.modelId).filter(Boolean))].join(' · ') || group.modelId) : summary(group)} />
        {group.groupId && <Button label="Set up run" icon={<Play size={16} />} onClick={() => navigate('/run?' + params)} />}
      </HStack>
      <ErrorBanner error={error} onRetry={reload} />
      {!report.rows.length ? (
        <EmptyNotice title="No finished runs yet" description="Run this group on a task set to see the comparison."
          actionLabel="Manage configurations" onAction={() => navigate('/configurations/groups/' + group.id + '/edit')} />
      ) : (
        <>
          <VStack gap={3}>
            <HStack gap={2} wrap="wrap" hAlign="between" vAlign="center">
              <Heading level={2}>{config ? 'Version comparison' : set || difficulty ? 'Configurations' : 'All task sets'}</Heading>
              <MethodButton />
            </HStack>
            <VStack className="panel">
              <Verdict report={report} versions={Boolean(config)} />
              <Ranking report={report} link={config ? undefined : row => groupPath(group.id, setKey, row.id, difficultyParam ?? undefined)} navigate={navigate} />
              {report.comparable && <HStack className="group-foot"><Basis report={report} /></HStack>}
            </VStack>
          </VStack>
          {!set && !difficulty && group.byModel?.map(({modelId, report}) => {
            const scoped = config ? report.rows.find(r => r.id === config.id)?.versions : report;
            return scoped && <VStack key={modelId} gap={2}>
              <Heading level={2}>{modelId}</Heading>
              <VStack className="panel"><Ranking report={scoped} navigate={navigate} link={config ? undefined : r => groupPath(group.id, null, r.id)} /></VStack>
            </VStack>;
          })}
          {!config && !set && !difficulty && <ScopeRows group={group} navigate={navigate} />}
          {!config && !set && !difficulty && <DifficultyRows group={group} navigate={navigate} />}
          {config && !set && !difficulty && group.taskSets.length > 0 && <VersionSets group={group} config={config} navigate={navigate} />}
          {!difficulty && runs.map(run => <SleepRecovery key={run.id} run={run} preset={config?.id} navigate={navigate} />)}
          {!difficulty && (set ? [set] : group.taskSets).flatMap(s =>
            (s.scopes ?? [{ id: '' }]).map(env => (
              <EqualizePanel key={JSON.stringify([s.key, env.id, config?.id])} scope={env.id}
                setKey={s.key} group={group} config={config} navigate={navigate} />
            )))}
          {set && <RunRows runs={runs} config={config} navigate={navigate} />}
          <Evidence report={report} versions={Boolean(config)} navigate={navigate} />
          {config && (
            <Disclosure label="Compare saved skills and extensions in this group">
              <SkillVersionsPanel groupId={group.id} navigate={navigate} />
            </Disclosure>
          )}
        </>
      )}
    </VStack>
  );
}
