import { winningMargin } from '../winningMargin';
import { useState, type MouseEvent, type ReactNode } from 'react';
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
  ArrowRight, Check, ChevronRight, CircleHelp, CircleX, Code, Coins, FlaskConical, Layers3, Play,
  Plus, RefreshCw, ShieldCheck, Timer, Trophy, UnfoldHorizontal,
} from 'lucide-react';
import { apiGet, apiSend } from '../api';
import {
  Breadcrumb, ConfirmDialog, EmptyNotice, ErrorBanner, fmtDate, fmtDuration, JobStatusBadge, Loading,
  PageHeader, usePolling,
} from '../components';
import { ArchivedResults, RerunSameTestButton, SkillVersionsPanel } from './ResultsPage';

type Navigate = (path: string) => void;
type Row = {
  id: string; name: string; version: number; versionId: string; score?: number;
  place?: number; provisional?: boolean; preset?: string;
  selection: 'only' | 'best' | 'tie' | 'coverage';
  duration: { median: number | null; min: number | null; max: number | null; distinctIterationCount: number };
  usage: { meanPerExecution: number } | null;
  cost: { meanPerExecution: number } | null;
  loc: { median: number | null; executions: number } | null;
  process: { toolErrors: number | null; testRuns: number | null; reworkEdits: number | null; executions: number } | null;
  available: number; exclusions: Record<string, number>; excluded: number; executionIds: string[];
  versions: Report; firstSeen: string; modelId: string; piVersion: string;
  revisions: { source: string; commit: string; committedAt?: string; path?: string; recency?: string }[];
  skills: { folder: string; version: number; sha256: string }[];
  packages: { slug: string; version: string; commit: string }[];
  newest?: {
    version: number; versionId: string;
    duration: { median: number | null };
    sharedExecutions: number; deltaPct: number | null;
  } | null;
};
type Report = {
  rows: Row[]; winnerId: string | null; iterations: number; matched: number; comparable: boolean;
};
type Run = {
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
  taskSets: { name: string; key: string; id: string; report: Report }[];
  difficulties?: { difficulty: string; taskCount: number; report: Report }[];
};

function follow(navigate: Navigate, path: string) {
  return (event: MouseEvent) => {
    if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    navigate(path);
  };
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

function margin(report: Report, versions = false) {
  const [first, second] = report.rows;
  return winningMargin(first, second, versions ? 'v' + second.version : second.name + ' v' + second.version);
}

function verdict(report: Report) {
  if (!report.matched) return 'No shared measurements';
  if (report.rows.length < 2) return 'Single entry';
  if (!report.comparable) return 'One iteration only';
  return report.winnerId ? '' : 'Tied for first';
}

function Method({ onClose }: { onClose: () => void }) {
  return (
    <Dialog isOpen onOpenChange={open => { if (!open) onClose(); }} purpose="form">
      <VStack gap={4} maxWidth={520} className="method">
        <Heading level={2}>How ranking works</Heading>
        <Text>Lower is better. Each bar shows the measured value relative to the largest in its column. A check marks the lowest value.</Text>
        <Text>We add the ranks for median time, time spread (slowest minus fastest) and average tokens per execution. The lowest sum wins. Median time breaks ties. If token data is incomplete, only the two time measures count.</Text>
        <Text>Each configuration enters once, with its best version on shared tests. Versions follow the order in which their settings and files first appeared. If versions tie we use the earlier one. If they lack two shared iterations, we show the version with the most measurements and flag it.</Text>
        <Button label="Close" onClick={onClose} />
      </VStack>
    </Dialog>
  );
}

function MethodButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" label="How ranking works" icon={<CircleHelp size={16} />} variant="ghost" onClick={() => setOpen(true)} />
      {open && <Method onClose={() => setOpen(false)} />}
    </>
  );
}

const metrics = [
  { label: 'Median', title: 'Median time', icon: Timer, value: (r: Row) => r.duration.median, format: fmtDuration, isObservation: false },
  { label: 'Spread', title: 'Time spread', icon: UnfoldHorizontal, value: (r: Row) =>
    r.duration.max == null || r.duration.min == null ? null : r.duration.max - r.duration.min, format: fmtDuration, isObservation: false },
  { label: 'Tokens', title: 'Avg. tokens', icon: Coins, value: (r: Row) => r.usage?.meanPerExecution ?? null,
    format: (value: number) => Math.round(value).toLocaleString('en-US'), isObservation: false },
  // Observation only: solution size and process measures never enter the rank sum.
  { label: 'Lines', title: 'Lines of code (median)', icon: Code, value: (r: Row) => r.loc?.median ?? null,
    format: (value: number) => Math.round(value).toLocaleString('en-US'), isObservation: true },
  { label: 'Errors', title: 'Tool errors (median)', icon: CircleX, value: (r: Row) => r.process?.toolErrors ?? null,
    format: (value: number) => String(Math.round(value)), isObservation: true },
  { label: 'Tests', title: 'Test runs (median)', icon: FlaskConical, value: (r: Row) => r.process?.testRuns ?? null,
    format: (value: number) => String(Math.round(value)), isObservation: true },
  { label: 'Rework', title: 'Rework edits (median)', icon: RefreshCw, value: (r: Row) => r.process?.reworkEdits ?? null,
    format: (value: number) => String(Math.round(value)), isObservation: true },
];

function Revision({ row }: { row: Row }) {
  return (
    <VStack gap={1}>
      <b>Version {row.version}</b>
      {row.revisions.map((revision, i) => {
        const repo = revision.source.replace(/\/$/, '').replace(/\.git$/, '');
        const url = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(repo)
          ? repo + '/commit/' + revision.commit : null;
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

export function Ranking({ report, link, navigate, preview = false }: {
  report: Report; link?: (row: Row) => string; navigate: Navigate; preview?: boolean;
}) {
  const { rows, winnerId, comparable } = report;
  const columns = metrics.map(metric => {
    const values = rows.map(metric.value).filter((v): v is number => v !== null);
    return { ...metric, min: Math.min(...values), max: Math.max(...values), complete: values.length === rows.length };
  });
  const visible = preview ? rows.slice(0, 3) : rows;

  return (
    <table className="ranking" aria-label={link ? 'Configuration comparison' : 'Version comparison'}>
      <thead>
        <tr>
          <th scope="col">{link ? 'Configuration' : 'Version'}</th>
          {columns.map(({ label, title, icon: Icon }) => (
            <th scope="col" key={label} title={title}><HStack gap={1.5} vAlign="center"><Icon size={15} />{label}</HStack></th>
          ))}
          <th scope="col" title="Sum of ranks, lower is better">Rank sum</th>
        </tr>
      </thead>
      <tbody>
        {visible.map((row, i) => {
          const path = link?.(row);
          const win = row.id === winnerId;
          const position = 1 + rows.findIndex(r => r.score === row.score && r.duration.median === row.duration.median);
          const title = row.name;
          const version = link ? <small className="version" title={row.revisions.map(r => r.commit).join(', ')}>v{row.version}{!preview && row.revisions.length === 1 && ' · ' + row.revisions[0].commit.slice(0, 7)}</small> : null;
          return (
            <tr key={row.id} className={[path ? 'linked' : '', row.provisional ? 'provisional-row' : ''].filter(Boolean).join(' ') || undefined}>
              <th scope="row">
                <HStack gap={3} vAlign="center">
                  {win ? <Trophy size={18} className="trophy" role="img" aria-label="Winner" />
                    : <small className="position">{row.place ?? (comparable ? position : '–')}</small>}
                  <VStack gap={0}>
                    {path ? <a href={path} onClick={follow(navigate, path)}>{title} {version}</a>
                      : <Revision row={row} />}
                    {row.provisional && <Text type="supporting">Provisional — from the running job</Text>}
                    {row.newest && (
                      <Text type="supporting">
                        Newest v{row.newest.version}: {fmtDuration(row.newest.duration.median)}
                        {row.newest.deltaPct != null
                          ? ` · ${row.newest.deltaPct > 0 ? '+' : ''}${row.newest.deltaPct}% ${row.newest.deltaPct >= 0 ? 'slower' : 'faster'} than v${row.version} on shared tests`
                          : ' · no shared tests yet'}
                      </Text>
                    )}
                  </VStack>
                </HStack>
              </th>
              {columns.map(column => {
                const value = column.value(row);
                const best = comparable && column.complete && !column.isObservation && value === column.min;
                const delta = value !== null && column.min > 0 ? Math.round((value / column.min - 1) * 100) : null;
                return (
                  <td key={column.label} className={best ? 'best' : undefined}>
                    <small className="mobile-label">{column.label}</small>
                    <HStack gap={2} vAlign="center">
                      <i className="meter" aria-hidden="true">
                        <i style={{ width: (value !== null && column.max > 0 ? value / column.max * 100 : 0) + '%' }} />
                      </i>
                      <strong title={value === null ? 'Unavailable' : column.format(value)}>
                        {value === null ? '—' : column.format(value)}
                        {best && <Check size={14} strokeWidth={2.8} role="img" aria-label="Best" />}
                      </strong>
                    </HStack>
                    {!preview && comparable && column.complete && !column.isObservation && (
                      <small className="difference">{best ? 'Best' : delta === null ? 'Above zero' : '+' + (delta || '<1') + '%'}</small>
                    )}
                  </td>
                );
              })}
              <td className="score">
                <small className="mobile-label">Rank sum</small>
                <b className={win ? 'winning' : undefined}>{row.score ?? '—'}</b>
                {path && <ChevronRight size={16} aria-hidden="true" />}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Basis({ report }: { report: Report }) {
  const provisional = report.rows.filter(r => r.selection === 'coverage');
  return (
    <HStack gap={2} wrap="wrap" vAlign="center" className="basis">
      <ShieldCheck size={16} />
      {count(report.iterations, 'iteration')} · {report.matched} executions each
      {verdict(report) && <strong>{verdict(report)}</strong>}
      {provisional.length > 0 && <strong title={provisional.map(r => r.name).join(', ')}>
        {count(provisional.length, 'version')} by coverage
      </strong>}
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
                    <Ranking report={group.overall} preview navigate={navigate} link={row => groupPath(group.id, null, row.id)} />
                    <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2} className="group-foot">
                      <Basis report={group.overall} />
                      {group.overall.rows.length > 3
                        ? <a href={path} onClick={follow(navigate, path)}>All {group.overall.rows.length} configurations</a>
                        : <time dateTime={group.createdAt}>Last run {shortDate(group.createdAt)}</time>}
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
      <Text type="supporting">The three best configurations for each task, pooled across all configuration groups. A row opens a measured execution.</Text>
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
          <Text weight="semibold">{versions ? 'Version ' + row.version : row.name + ' · v' + row.version}</Text>
          <Text>{row.modelId} · Pi {row.piVersion ?? 'unknown'}
            {row.skills.map(s => ' · ' + s.folder + ' v' + s.version)}
            {row.packages.map(p => ' · ' + p.slug + ' ' + p.version + ' (' + p.commit?.slice(0, 7) + ')')}
          </Text>
          <Text type="supporting">
            {count(row.duration.distinctIterationCount, 'iteration')} · {count(row.executionIds.length, 'execution')}
            {Object.entries(row.exclusions).filter(([key]) => key !== 'normalized' && key !== 'unmatched').map(([reason, n]) => ' · ' + n + ' ' + reason.replaceAll('_', ' '))}
          </Text>
          {row.executionIds.length > 0 && (
            <Text type="supporting">Time {fmtDuration(row.duration.min)} – {fmtDuration(row.duration.max)}
              {row.cost && ' · $' + row.cost.meanPerExecution.toFixed(4) + ' per execution'}
            </Text>
          )}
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
          const winner = leader(set.report);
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
                  {winner ? <><Trophy size={16} className="trophy" />{winner.name} · v{winner.version}</> : verdict(set.report)}
                </HStack>
                <Text type="supporting">{winner ? margin(set.report) : count(set.report.iterations, 'iteration')}</Text>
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
          const winner = leader(d.report);
          const path = groupPath(group.id, null, undefined, d.difficulty);
          return (
            <a key={d.difficulty} className="scope-row" href={path} onClick={follow(navigate, path)}>
              <VStack gap={1}>
                <b>{d.difficulty}</b>
                <Text type="supporting">{count(d.taskCount, 'task')}</Text>
              </VStack>
              <VStack gap={1}>
                <HStack gap={2} vAlign="center">
                  {winner ? <><Trophy size={16} className="trophy" />{winner.name} · v{winner.version}</> : verdict(d.report)}
                </HStack>
                <Text type="supporting">{winner ? margin(d.report) : count(d.report.iterations, 'iteration')}</Text>
              </VStack>
              <ChevronRight size={18} />
            </a>
          );
        })}
      </VStack>
    </VStack>
  );
}

type EqualizeEntry = {
  versionId: string; version: number; setKey: string; setId: string | null; setName: string | null;
  missingCount: number; missing: { ordinal: number; iteration: number }[];
  recommended?: boolean; reason?: string;
};

type MinimumVersion = {
  versionId: string | null; version: number; isNewest: boolean; isRepresentative: boolean; unmeasured?: boolean;
  coveragePct: number; coveredTasks: number; missingCount: number; missing: { ordinal: number; iteration: number }[];
  pendingCount: number; pendingJobIds: string[];
};

function PendingJobs({ ids, navigate }: { ids: string[]; navigate: Navigate }) {
  return <>{ids.map((id, index) => (
    <span key={id}>{index ? ', ' : ''}<a href={'/jobs/' + id} onClick={follow(navigate, '/jobs/' + id)}>#{id.slice(0, 8)}</a></span>
  ))}</>;
}
type MinimumBasis = {
  primarySet: { setKey: string; setId: string | null; setName: string | null; taskCount: number } | null;
  versions: MinimumVersion[];
  newestVersion: number | null;
};

function EqualizePanel({ group, config, navigate }: { group: Group; config: Row; navigate: Navigate }) {
  const { data, error } = usePolling(() => apiGet<MinimumBasis>(
    `/api/results/equalize-minimum?groupId=${encodeURIComponent(group.id)}&presetId=${encodeURIComponent(config.id)}`), 0);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // Hidden until the backend serves the plan (e.g. before a restart).
  if (error && !data) return null;
  if (!data?.primarySet) return null;
  if (config.versions.rows.length < 2 && !data.versions.some(v => v.unmeasured)) return null;
  const set = data.primarySet;
  const needing = data.versions.filter(v => v.missingCount - (v.pendingCount ?? 0) > 0);

  const create = async () => {
    if (busy || !needing.length) return;
    setBusy(true);
    setActionError(null);
    try {
      await apiSend('/api/results/equalize-minimum', 'POST', { groupId: group.id, presetId: config.id });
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
      <Heading level={2}>Equalize versions</Heading>
      <Text type="supporting">
        Smallest fix first: in {set.setName}, every version needs two iterations on the same {count(set.taskCount, 'core task')}{' to share measurements. Coverage shows how far each version is; one action fills only the gaps.'}
      </Text>
      <ErrorBanner error={actionError} onRetry={() => setActionError(null)} />
      <VStack className="panel">
        {data.versions.map(v => (
          <HStack key={v.versionId ?? 'unmeasured'} className="manage-row" wrap="wrap" gap={3} vAlign="center" hAlign="between">
            <VStack className="row-title">
              <Text weight="semibold">
                {v.unmeasured ? 'New configuration' : `Version ${v.version}${v.isNewest ? ' · newest' : ''}${v.isRepresentative && !v.isNewest ? ' · in use' : ''}`}
              </Text>
              <Text type="supporting">
                {v.coveragePct}% coverage in {set.setName}
                {v.missingCount === 0
                  ? ' · minimum basis complete'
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
          body={`Creates ${count(needing.length, 'custom run')} in ${set.setName} (${needing.map(v => v.unmeasured ? `new configuration: ${count(v.missingCount - v.pendingCount, 'execution')}` : `v${v.version}: ${count(v.missingCount - v.pendingCount, 'execution')}`).join(', ')}) — the smallest set that gives every version two iterations on the same ${count(set.taskCount, 'core task')}. Each run uses its exact frozen version.`}
          confirmLabel="Fix basis"
          isBusy={busy}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void create()}
        />
      )}
    </VStack>
  );
}

type GroupEqualizeEntry = EqualizeEntry & { presetId: string; presetName: string };

type GroupMinimumPreset = {
  presetId: string; presetName: string; versionId: string | null; version: number; isRepresentative: boolean; unmeasured?: boolean;
  upstreamNewer?: boolean; newerSources?: string[];
  coveragePct: number; coveredTasks: number; missingCount: number; missing: { ordinal: number; iteration: number }[];
  pendingCount: number; pendingJobIds: string[];
};
type GroupMinimumBasis = {
  primarySet: { setKey: string; setId: string | null; setName: string | null; taskCount: number } | null;
  presets: GroupMinimumPreset[];
};

function GroupEqualizePanel({ group, navigate }: { group: Group; navigate: Navigate }) {
  const { data, error } = usePolling(() => apiGet<GroupMinimumBasis>(
    `/api/results/equalize-group-minimum?groupId=${encodeURIComponent(group.id)}`), 0);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  if (error && !data) return null;
  if (!data?.primarySet) return null;
  const set = data.primarySet;
  const needing = data.presets.filter(p => p.missingCount > 0);
  if (!needing.length) return null;
  const uncovered = data.presets.filter(p => p.missingCount - (p.pendingCount ?? 0) > 0);

  const create = async () => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await apiSend('/api/results/equalize-group-minimum', 'POST', { groupId: group.id });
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
      <Heading level={2}>Equalize configurations</Heading>
      <Text type="supporting">
        Each configuration enters with its newest version; a configuration without measurements yet, or whose
        source has a newer version, runs its current setup. In {set.setName} every newest version needs two
        iterations on the same {count(set.taskCount, 'core task')} to share measurements with the rest. One action
        fills only those gaps, on each version's exact frozen configuration.
      </Text>
      <ErrorBanner error={actionError} onRetry={() => setActionError(null)} />
      <VStack className="panel">
        {data.presets.filter(p => p.missingCount > 0).map(p => (
          <HStack key={p.presetId} className="manage-row" wrap="wrap" gap={3} vAlign="center" hAlign="between">
            <VStack className="row-title">
              <Text weight="semibold">{p.unmeasured ? `${p.presetName} · new` : p.upstreamNewer ? `${p.presetName} · new version upstream` : `${p.presetName} v${p.version}`}{p.isRepresentative ? ' · in use' : ''}</Text>
              <Text type="supporting">
                {p.upstreamNewer
                  ? (p.pendingCount >= p.missingCount && p.missingCount > 0
                      ? <>new version at source · queued in <PendingJobs ids={p.pendingJobIds} navigate={navigate} /></>
                      : <>new version at source · needs {count(p.missingCount - p.pendingCount, 'execution')}{p.pendingCount ? ` · ${count(p.pendingCount, 'execution')} already queued` : ''}</>)
                  : <>{p.coveragePct}% coverage in {set.setName}
                {p.missingCount === 0
                  ? ' · minimum basis complete'
                  : p.pendingCount >= p.missingCount
                    ? <> · queued in <PendingJobs ids={p.pendingJobIds} navigate={navigate} /></>
                    : ` · needs ${count(p.missingCount - p.pendingCount, 'execution')}${p.pendingCount ? ` · ${count(p.pendingCount, 'execution')} already queued` : ''}`}</>}
              </Text>
            </VStack>
          </HStack>
        ))}
        {uncovered.length > 0 && (
          <HStack className="group-foot" hAlign="end">
            <Button label="Fix basis" variant="primary" isDisabled={busy} onClick={() => setConfirming(true)} />
          </HStack>
        )}
      </VStack>
      {confirming && (
        <ConfirmDialog
          isOpen
          title="Fix the comparison basis?"
          body={`Creates ${count(uncovered.length, 'custom run')} in ${set.setName} (${uncovered.map(p => (p.unmeasured || p.upstreamNewer) ? `${p.presetName} (new): ${count(p.missingCount - p.pendingCount, 'execution')}` : `${p.presetName} v${p.version}: ${count(p.missingCount - p.pendingCount, 'execution')}`).join(', ')}) — the smallest set that gives every newest version two iterations on the same ${count(set.taskCount, 'core task')}. Each run uses its exact frozen version.`}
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
          const winner = leader(report);
          return (
            <a className="scope-row" key={set.key} href={path} onClick={follow(navigate, path)}>
              <VStack gap={1}><b>{set.name}</b>
                <Text type="supporting">{report.rows.map(r => 'v' + r.version).join(' · ')}</Text>
              </VStack>
              <VStack gap={1}>
                <Text>{winner ? 'Version ' + winner.version + ' won.' : report.rows.length === 1 ? 'One version' : verdict(report)}</Text>
                <Text type="supporting">{winner ? margin(report, true) : count(report.iterations, 'iteration')}</Text>
              </VStack>
              <ChevronRight size={18} />
            </a>
          );
        })}
      </VStack>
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
                <JobStatusBadge status={run.status} />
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
  const primarySetId = set?.id
    ?? [...group.taskSets].sort((a, b) =>
      group.runs.filter(r => r.setKey === b.key).length - group.runs.filter(r => r.setKey === a.key).length)[0]?.id;
  const selected = leader(report);

  return (
    <VStack gap={5} key={groupPath(group.id, setKey, presetId ?? undefined, difficultyParam ?? undefined)}>
      <Breadcrumb items={items} navigate={navigate} />
      <HStack gap={3} hAlign="between" vAlign="center" wrap="wrap">
        <PageHeader title={config?.name ?? set?.name ?? difficulty?.difficulty ?? group.name}
          description={config ? count(report.rows.length, 'version') + ' · ' + count(runs.length, 'run')
            : set ? count(runs.length, 'run') + ' · ' + group.modelId
            : difficulty ? count(difficulty.taskCount, 'task') + ' · ' + group.modelId : summary(group)} />
        {group.groupId && <Button label="Set up run" icon={<Play size={16} />} onClick={() => navigate('/run?' + params)} />}
        {group.groupId && (
          <Button label="Re-run with different model" variant="secondary"
            onClick={() => navigate('/run?groupId=' + group.id + (primarySetId ? '&taskSetId=' + primarySetId : '') + '&iterations=2')} />
        )}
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
              <HStack className="result-intro" gap={2} wrap="wrap" vAlign="center">
                {selected ? <><Trophy className="trophy" size={19} />
                  <Text weight="semibold">{config ? 'Version ' + selected.version : selected.name + ' v' + selected.version} won.</Text>
                  <Text type="body">{margin(report, Boolean(config))}</Text></>
                  : <Text weight="semibold">{report.rows.length === 1 ? 'One ' + (config ? 'version' : 'configuration') + ' recorded' : verdict(report)}</Text>}
              </HStack>
              <Ranking report={report} link={config ? undefined : row => groupPath(group.id, setKey, row.id, difficultyParam ?? undefined)} navigate={navigate} />
              <HStack className="group-foot"><Basis report={report} /></HStack>
            </VStack>
            {config && !set && !report.matched && (
              <Text type="supporting">No shared measurements across all versions: each version ran its own task sets, so these numbers are per-version observations. Choose a task set below to compare the versions tested together.</Text>
            )}
            {report.rows.some(r => r.selection === 'coverage') &&
              <Text type="supporting">{report.rows.filter(r => r.selection === 'coverage').map(r => r.name + ' v' + r.version).join(', ')} enters by coverage: its versions could not be ranked against each other (they lack two shared iterations), so the version with at least two iterations and the most measurements represents it. Open the configuration for details, or bring its newest version up to speed below.</Text>}
            {config && <Text type="supporting">The {set ? 'task set' : 'group'} uses v{config.version}.
              {' '}{config.selection === 'coverage' ? 'It has the most measurements. There is too little overlap to name a best version.'
                : config.selection === 'tie' ? 'It shares first place.' : ''}</Text>}
            {config && report.rows.some(r => r.revisions.length) && <Text type="supporting">
              Version numbers follow first use of a full configuration. Git dates and package releases refer to the tested sources.
            </Text>}
          </VStack>
          {config && !set && !difficulty && <EqualizePanel group={group} config={config} navigate={navigate} />}
          {!config && !set && !difficulty && <GroupEqualizePanel group={group} navigate={navigate} />}
          {!config && !set && !difficulty && <DifficultyRows group={group} navigate={navigate} />}
          {!config && !set && !difficulty && <ScopeRows group={group} navigate={navigate} />}
          {config && !set && !difficulty && group.taskSets.length > 1 && <VersionSets group={group} config={config} navigate={navigate} />}
          <Evidence report={report} versions={Boolean(config)} navigate={navigate} />
          {config && (
            <Disclosure label="Compare saved skills and extensions in this group">
              <SkillVersionsPanel groupId={group.id} navigate={navigate} />
            </Disclosure>
          )}
          <RunRows runs={runs} config={config} navigate={navigate} />
        </>
      )}
    </VStack>
  );
}
