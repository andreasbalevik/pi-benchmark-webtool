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

function groupPath(id: string, set?: string | null, config?: string) {
  const params = new URLSearchParams();
  if (set) params.set('set', set);
  if (config) params.set('config', config);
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

function Ranking({ report, link, navigate, preview = false }: {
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
            <tr key={row.id} className={path ? 'linked' : undefined}>
              <th scope="row">
                <HStack gap={3} vAlign="center">
                  {win ? <Trophy size={18} className="trophy" role="img" aria-label="Winner" />
                    : <small className="position">{comparable ? position : '–'}</small>}
                  {path ? <a href={path} onClick={follow(navigate, path)}>{title} {version}</a>
                    : <Revision row={row} />}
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

type EqualizeEntry = {
  versionId: string; version: number; setKey: string; setId: string | null; setName: string | null;
  missingCount: number; missing: { ordinal: number; iteration: number }[];
};

function EqualizePanel({ group, config, navigate }: { group: Group; config: Row; navigate: Navigate }) {
  const { data, error } = usePolling(() => apiGet<{ entries: EqualizeEntry[] }>(
    `/api/results/equalize?groupId=${encodeURIComponent(group.id)}&presetId=${encodeURIComponent(config.id)}`), 0);
  const [target, setTarget] = useState<EqualizeEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // Hidden until the backend serves the plan (e.g. before a restart).
  if (error && !data) return null;
  if (!data || config.versions.rows.length < 2) return null;
  const entries = data.entries ?? [];

  const create = async () => {
    if (!target || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const job = await apiSend<any>('/api/results/equalize', 'POST', {
        groupId: group.id, presetId: config.id, versionId: target.versionId, setKey: target.setKey,
      });
      setTarget(null);
      navigate('/jobs/' + job.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <VStack gap={3}>
      <Heading level={2}>Equalize versions</Heading>
      <Text type="supporting">Run only the tests a version is missing, with its exact frozen configuration. No new task set is created; the run joins the same task set results.</Text>
      <ErrorBanner error={actionError} onRetry={() => setActionError(null)} />
      {entries.length ? (
        <VStack className="panel">
          {entries.map(entry => (
            <HStack key={entry.versionId + entry.setKey} className="manage-row" wrap="wrap" gap={3} vAlign="center" hAlign="between">
              <VStack className="row-title">
                <Text weight="semibold">Version {entry.version} · {entry.setName}</Text>
                <Text type="supporting">
                  {count(entry.missingCount, 'missing test')} · {count(new Set(entry.missing.map(s => s.ordinal)).size, 'task')}
                </Text>
              </VStack>
              <Button label="Run missing tests" size="sm" onClick={() => setTarget(entry)} />
            </HStack>
          ))}
        </VStack>
      ) : (
        <Text type="supporting">All versions have an equal basis in every task set.</Text>
      )}
      {target && (
        <ConfirmDialog
          isOpen
          title={`Run ${count(target.missingCount, 'missing test')} for version ${target.version}?`}
          body={`Creates a custom run in ${target.setName} with only the tests version ${target.version} of ${config.name} is missing, using its exact frozen configuration and skill versions.`}
          confirmLabel="Create run"
          onCancel={() => setTarget(null)}
          onConfirm={() => void create()}
        />
      )}
    </VStack>
  );
}

type GroupEqualizeEntry = EqualizeEntry & { presetId: string; presetName: string };

function GroupEqualizePanel({ group, navigate }: { group: Group; navigate: Navigate }) {
  const { data, error } = usePolling(() => apiGet<{ entries: GroupEqualizeEntry[] }>(
    `/api/results/equalize-group?groupId=${encodeURIComponent(group.id)}`), 0);
  const [target, setTarget] = useState<{ setKey: string; setName: string | null; entries: GroupEqualizeEntry[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  if (error && !data) return null;
  if (!data) return null;
  const entries = data.entries ?? [];
  if (!entries.length) return null;
  const bySet = new Map<string, GroupEqualizeEntry[]>();
  for (const entry of entries) {
    const list = bySet.get(entry.setKey) ?? [];
    list.push(entry);
    bySet.set(entry.setKey, list);
  }

  const create = async () => {
    if (!target || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const job = await apiSend<any>('/api/results/equalize-group-all', 'POST', {
        groupId: group.id, setKey: target.setKey,
      });
      setTarget(null);
      navigate('/jobs/' + job.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <VStack gap={3}>
      <Heading level={2}>Equalize configurations</Heading>
      <Text type="supporting">Checks every configuration's newest version against the shared basis. One run per task set fills all gaps at once — 1 iteration per missing test, each configuration on its exact frozen version. No new task set is created.</Text>
      <ErrorBanner error={actionError} onRetry={() => setActionError(null)} />
      <VStack className="panel">
        {[...bySet.values()].map(setEntries => {
          const first = setEntries[0];
          return (
            <HStack key={first.setKey} className="manage-row" wrap="wrap" gap={3} vAlign="center" hAlign="between">
              <VStack className="row-title">
                <Text weight="semibold">{first.setName}</Text>
                <Text type="supporting">
                  {setEntries.map(e => `${e.presetName} v${e.version}: ${count(new Set(e.missing.map(s => s.ordinal)).size, 'missing test')}`).join(' · ')} · 1 iteration each
                </Text>
              </VStack>
              <Button label="Run missing tests" size="sm"
                onClick={() => setTarget({ setKey: first.setKey, setName: first.setName, entries: setEntries })} />
            </HStack>
          );
        })}
      </VStack>
      {target && (
        <ConfirmDialog
          isOpen
          title={`Run missing tests in ${target.setName}?`}
          body={`Creates one custom run with the newest version of ${count(target.entries.length, 'configuration')} (${target.entries.map(e => e.presetName + ' v' + e.version).join(', ')}) and only their missing tests — 1 iteration per missing test — each on its exact frozen configuration. No new task set is created.`}
          confirmLabel="Create run"
          onCancel={() => setTarget(null)}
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

export function GroupResultsPage({ groupKey, setKey, presetId, navigate }: {
  groupKey: string; setKey: string | null; presetId: string | null; navigate: Navigate;
}) {
  const { data, loading, error, reload } = usePolling(() =>
    apiGet<{ items: Group[] }>('/api/results/dashboard?groupId=' + encodeURIComponent(groupKey)), 0);
  const group = data?.items[0];
  if (loading) return <Loading />;
  if (!group) return <ErrorBanner error={error ?? 'Group not found.'} onRetry={reload} />;
  const set = group.taskSets.find(s => s.key === setKey);
  const scope = set?.report ?? group.overall;
  const config = scope.rows.find(row => row.id === presetId);
  if ((setKey && !set) || (presetId && !config)) {
    return <EmptyNotice title="This result is no longer available" actionLabel="Go to group"
      onAction={() => navigate(groupPath(group.id))} />;
  }
  const report = config?.versions ?? scope;
  const runs = group.runs.filter(run => (!set || run.setKey === set.key)
    && (!config || config.versions.rows.some(row => run.versions.includes(row.id))));
  const items = [
    { label: 'Results', path: '/results' },
    { label: group.name, path: set || config ? groupPath(group.id) : undefined },
    ...(set ? [{ label: set.name, path: config ? groupPath(group.id, set.key) : undefined }] : []),
    ...(config ? [{ label: config.name }] : []),
  ];
  const params = new URLSearchParams({ groupId: group.id });
  if (set) params.set('taskSetId', set.id);
  if (config) params.set('presetId', config.id);
  const selected = leader(report);

  return (
    <VStack gap={5} key={groupPath(group.id, setKey, presetId ?? undefined)}>
      <Breadcrumb items={items} navigate={navigate} />
      <HStack gap={3} hAlign="between" vAlign="center" wrap="wrap">
        <PageHeader title={config?.name ?? set?.name ?? group.name}
          description={config ? count(report.rows.length, 'version') + ' · ' + count(runs.length, 'run')
            : set ? count(runs.length, 'run') + ' · ' + group.modelId : summary(group)} />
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
              <Heading level={2}>{config ? 'Version comparison' : set ? 'Configurations' : 'All task sets'}</Heading>
              <MethodButton />
            </HStack>
            <VStack className="panel">
              <HStack className="result-intro" gap={2} wrap="wrap" vAlign="center">
                {selected ? <><Trophy className="trophy" size={19} />
                  <Text weight="semibold">{config ? 'Version ' + selected.version : selected.name + ' v' + selected.version} won.</Text>
                  <Text type="body">{margin(report, Boolean(config))}</Text></>
                  : <Text weight="semibold">{report.rows.length === 1 ? 'One ' + (config ? 'version' : 'configuration') + ' recorded' : verdict(report)}</Text>}
              </HStack>
              <Ranking report={report} link={config ? undefined : row => groupPath(group.id, setKey, row.id)} navigate={navigate} />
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
          {config && !set && <EqualizePanel group={group} config={config} navigate={navigate} />}
          {!config && !set && <GroupEqualizePanel group={group} navigate={navigate} />}
          {!config && !set && <ScopeRows group={group} navigate={navigate} />}
          {config && !set && group.taskSets.length > 1 && <VersionSets group={group} config={config} navigate={navigate} />}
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
