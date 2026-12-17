import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { HStack } from '@astryxdesign/core/HStack';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { Table } from '@astryxdesign/core/Table';
import { VStack } from '@astryxdesign/core/VStack';
import { apiGet, apiSend } from '../api';
import { ArchivedResults } from './ResultsPage';
import {
  ElapsedTime, EmptyNotice, ErrorBanner, JOB_STATUS_LABEL, JobStatusBadge, Loading,
  NativeSelect, PageHeader, TableScroll, usePolling, fmtDate,
} from '../components';

const JOB_STATUSES = ['waiting', 'running', 'cancelling', 'completed', 'partly_completed', 'cancelled', 'interrupted'];
const EXEC_LABEL: Record<string, string> = {
  planned: 'Planned', running: 'Running', succeeded: 'Succeeded', failed: 'Failed',
  timed_out: 'Timed out', aborted: 'Aborted', cancelled: 'Cancelled', interrupted: 'Interrupted',
};

export function jobRow(job: any, navigate: (p: string) => void) {
  const counts = Object.entries(job.counts ?? {})
    .filter(([, n]: any) => n > 0)
    .map(([s, n]: any) => `${EXEC_LABEL[s] ?? s}: ${n}`)
    .join(' · ');
  return {
    ...job,
    _created: job.createdAt,
    _set: job.taskSetName,
    _configs: [...new Set((job.configurations ?? []).map((c: any) => c.modelId))].join(', '),
    _progress: `${job.successful}/${job.planned} succeeded`,
    _counts: counts,
    _status: job.status,
    _open: job.id,
    __navigate: navigate,
  };
}

export function jobsTable(navigate: (p: string) => void, onRerunError?: (message: string) => void) {
  return [
    { key: '_created', header: 'Created', renderCell: (r: any) => fmtDate(r._created) },
    { key: '_set', header: 'Task set' },
    { key: '_configs', header: 'Models' },
    { key: 'iterations', header: 'Iterations' },
    { key: '_progress', header: 'Progress' },
    { key: '_counts', header: 'Execution status' },
    {
      key: '_status', header: 'Status',
      renderCell: (r: any) => (
        <HStack gap={2} vAlign="center" wrap="wrap">
          <JobStatusBadge status={r._status} />
          {(r._status === 'running' || r._status === 'cancelling') && r.startedAt ? <ElapsedTime startedAt={r.startedAt} /> : null}
        </HStack>
      ),
    },
    {
      key: '_open', header: 'Action', renderCell: (r: any) => (
        <HStack gap={2} wrap="wrap">
          <Button label="Open" size="sm" variant="secondary" onClick={() => navigate(`/jobs/${r._open}`)} />
          {['cancelled', 'partly_completed', 'interrupted'].includes(r._status) && !r.finalized && r.successful < r.planned ? (
            <Button label={r.unstarted > 0 ? 'Continue job' : 'Retry failed'} size="sm" variant="primary"
              onClick={async () => {
                try {
                  if (r.unstarted > 0) await apiSend(`/api/jobs/${r._open}/continue`, 'POST');
                  else await apiSend(`/api/jobs/${r._open}/retry-failed`, 'POST', { mode: 'failed' });
                } catch (err) {
                  const message = `Could not ${r.unstarted > 0 ? 'continue' : 'retry'} the job: ${err instanceof Error ? err.message : String(err)}`;
                  if (onRerunError) { onRerunError(message); return; }
                }
                navigate(`/jobs/${r._open}`);
              }} />
          ) : null}
        </HStack>
      ),
    },
  ];
}

export default function JobsPage({ mode, navigate }: { mode: 'active' | 'history' | 'archive'; navigate: (p: string) => void }) {
  // Filters live in the URL so they survive navigation and refresh.
  const initialParams = new URLSearchParams(window.location.search);
  const [statusFilter, setStatusFilter] = useState(initialParams.get('status') ?? '');
  const [taskSetFilter, setTaskSetFilter] = useState(initialParams.get('taskset') ?? '');

  useEffect(() => {
    const params = new URLSearchParams();
    if (statusFilter) params.set('status', statusFilter);
    if (taskSetFilter) params.set('taskset', taskSetFilter);
    const qs = params.toString();
    window.history.replaceState(null, '', qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
  }, [statusFilter, taskSetFilter]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [cursorStack, setCursorStack] = useState<(string | null)[]>([]);

  const buildPath = () => {
    const params = new URLSearchParams();
    if (mode === 'active') params.set('state', 'active');
    else params.set('state', 'finished');
    if (statusFilter === 'all') params.set('state', mode === 'active' ? 'active' : 'finished');
    else if (statusFilter === 'finished' && mode === 'history') params.set('state', 'finished');
    else if (statusFilter) params.set('status', statusFilter);
    if (taskSetFilter) params.set('taskSetId', taskSetFilter);
    if (cursor) params.set('cursor', cursor);
    params.set('limit', '50');
    return `/api/jobs?${params.toString()}`;
  };

  const { data, error, loading, reload } = usePolling<any>(
    () => (mode === 'archive' ? Promise.resolve({ items: [] }) : apiGet(buildPath())), mode === 'active' ? 2000 : 0, true,
  );
  const { data: setsData } = usePolling<any>(() => apiGet('/api/task-sets'), 0, true);
  const items = (data?.items ?? []).map((j: any) => jobRow(j, navigate));

  const title = 'Run';
  const description = mode === 'active'
    ? 'Waiting, running and cancelling jobs. The page refreshes automatically every two seconds.'
    : mode === 'archive'
      ? 'Runs from deleted groups. They are archived instead of deleted and return to Results when the same setup runs again.'
      : 'All finished jobs, newest first. "Finished" includes completed, partly completed, cancelled and interrupted jobs.';
  const tabPaths: Record<string, string> = { active: '/jobs', history: '/jobs/history', archive: '/jobs/archive' };

  const clearFilters = () => { setStatusFilter(''); setTaskSetFilter(''); setCursor(null); setCursorStack([]); };
  const goPrev = () => {
    const prev = cursorStack[cursorStack.length - 1];
    setCursorStack(cursorStack.slice(0, -1));
    setCursor(prev);
  };

  return (
    <VStack gap={4}>
      <PageHeader title={title} description={description} />
      <TabList edge="outsetStart" value={mode}
        onChange={tab => navigate(tabPaths[tab] ?? '/jobs')}>
        <Tab label="Active" value="active" />
        <Tab label="History" value="history" />
        <Tab label="Archive" value="archive" />
      </TabList>
      {mode === 'archive' ? (
        <ArchivedResults navigate={navigate} />
      ) : (
        <>
      <ErrorBanner error={error} onRetry={reload} />
      <ErrorBanner error={actionError} />
      {mode === 'history' ? (
        <HStack gap={3} wrap="wrap" vAlign="end">
          <NativeSelect label="Status" value={statusFilter} onChange={(v) => { setStatusFilter(v); setCursor(null); setCursorStack([]); }}>
            <option value="">All finished</option>
            <option value="finished">Finished (all completed)</option>
            {JOB_STATUSES.map((s) => <option key={s} value={s}>{JOB_STATUS_LABEL[s] ?? s}</option>)}
          </NativeSelect>
          <NativeSelect label="Task set" value={taskSetFilter} onChange={(v) => { setTaskSetFilter(v); setCursor(null); setCursorStack([]); }}>
            <option value="">All task sets</option>
            {(setsData?.items ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </NativeSelect>
          <Button label="Reset filters" variant="ghost" size="sm" onClick={clearFilters} />
        </HStack>
      ) : null}
      <Card padding={0}>
        {loading && !data ? <Loading /> : items.length === 0 ? (
          mode === 'active' ? (
            <EmptyNotice
              title="No active runs"
              description="There are no waiting or running jobs right now. Start a new run to see it here."
              actionLabel="New run"
              onAction={() => navigate('/run')}
            />
          ) : (statusFilter || taskSetFilter) ? (
            <EmptyNotice
              title="No matches for the filters"
              description="No jobs match the status and task set you selected. Reset the filters to see everything."
              actionLabel="Reset filters"
              onAction={clearFilters}
            />
          ) : (
            <EmptyNotice
              title="No jobs yet"
              description="The history is empty. Start your first run and it will appear here when it finishes."
              actionLabel="New run"
              onAction={() => navigate('/run')}
            />
          )
        ) : (
          <TableScroll><Table data={items} columns={jobsTable(navigate, setActionError) as any} idKey="_open" /></TableScroll>
        )}
      </Card>
      {data?.nextCursor || cursorStack.length > 0 ? (
        <HStack gap={2}>
          {cursorStack.length > 0 ? (
            <Button label="Previous page" variant="ghost" size="sm" onClick={goPrev} />
          ) : null}
          {data?.nextCursor ? (
            <Button label="Next page" variant="secondary" size="sm" onClick={() => {
              setCursorStack((stack) => [...stack, cursor]);
              setCursor(data.nextCursor);
            }} />
          ) : null}
        </HStack>
      ) : null}
        </>
      )}
    </VStack>
  );
}
