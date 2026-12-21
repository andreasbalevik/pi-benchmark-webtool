import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import { HStack } from '@astryxdesign/core/HStack';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { VStack } from '@astryxdesign/core/VStack';
import { apiGet, apiSend } from '../api';
import { ArchivedResults } from './ResultsPage';
import {
  ElapsedTime, EmptyNotice, ErrorBanner, EXEC_STATUS_LABEL, JOB_STATUS_LABEL, JobStatus, Loading,
  NativeSelect, PageHeader, follow, usePolling, fmtDate,
} from '../components';

const FINISHED_STATUSES = ['completed', 'partly_completed', 'cancelled', 'interrupted'];

function RunRow({ job, navigate, onError }: {
  job: any; navigate: (path: string) => void; onError: (message: string) => void;
}) {
  const path = '/jobs/' + job.id;
  const active = ['waiting', 'running', 'cancelling'].includes(job.status);
  const resumable = ['cancelled', 'partly_completed', 'interrupted'].includes(job.status)
    && !job.finalized && job.successful < job.planned;
  const models = [...new Set((job.configurations ?? []).map((c: any) => c.modelId))].join(', ');
  const counts = Object.entries(job.counts ?? {})
    .filter(([status, n]) => status !== 'succeeded' && Number(n) > 0)
    .map(([status, n]) => `${EXEC_STATUS_LABEL[status] ?? status}: ${n}`)
    .join(' · ');

  async function resume() {
    try {
      if (job.unstarted > 0) await apiSend('/api' + path + '/continue', 'POST');
      else await apiSend('/api' + path + '/retry-failed', 'POST', { mode: 'failed' });
      navigate(path);
    } catch (err) {
      onError(`Could not ${job.unstarted > 0 ? 'continue' : 'retry'} the job: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return (
    <HStack className="manage-row run-row" gap={3} wrap="wrap" vAlign="center">
      <VStack gap={1} className="row-title">
        <a href={path} onClick={follow(navigate, path)}>{job.taskSetName}</a>
        <Text type="supporting">{fmtDate(job.createdAt)} · {models} · {job.iterations} {job.iterations === 1 ? 'iteration' : 'iterations'}</Text>
      </VStack>
      <VStack gap={1} className="run-progress">
        <HStack gap={2} vAlign="center" wrap="wrap">
          <JobStatus status={job.status} />
          {active && job.status !== 'waiting' && job.startedAt && <ElapsedTime startedAt={job.startedAt} />}
          <Text>{job.successful}/{job.planned} succeeded</Text>
        </HStack>
        {counts && <Text type="supporting">{counts}</Text>}
      </VStack>
      <HStack gap={2} wrap="wrap" className="run-actions">
        {active && <Button label="Preview report" size="sm" variant="primary" onClick={() => navigate('/results/job/' + job.id)} />}
        <Button label="Open" size="sm" variant="secondary" onClick={() => navigate(path)} />
        {resumable && <Button label={job.unstarted > 0 ? 'Continue job' : 'Retry failed'} size="sm" variant="primary" onClick={resume} />}
      </HStack>
    </HStack>
  );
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

  const params = new URLSearchParams({ state: mode === 'active' ? 'active' : 'finished', limit: '50' });
  if (statusFilter && !['all', 'finished'].includes(statusFilter)) params.set('status', statusFilter);
  if (taskSetFilter) params.set('taskSetId', taskSetFilter);
  if (cursor) params.set('cursor', cursor);
  const url = '/api/jobs?' + params;
  const { data, error, loading, reload } = usePolling<any>(
    () => mode === 'archive' ? Promise.resolve({ items: [] }) : apiGet(url), mode === 'active' ? 2000 : 0, true, url,
  );
  const { data: setsData } = usePolling<any>(() => mode === 'history' ? apiGet('/api/task-sets') : Promise.resolve(null), 0);
  const items = data?.items ?? [];

  const description = mode === 'archive'
    ? 'Runs from deleted groups return to Results when the same setup runs again.'
    : undefined;
  const tabPaths: Record<string, string> = { active: '/jobs', history: '/jobs/history', archive: '/jobs/archive' };

  const clearFilters = () => { setStatusFilter(''); setTaskSetFilter(''); setCursor(null); setCursorStack([]); };
  const goPrev = () => {
    const prev = cursorStack[cursorStack.length - 1];
    setCursorStack(cursorStack.slice(0, -1));
    setCursor(prev);
  };

  return (
    <VStack gap={5}>
      <PageHeader title="Run" description={description} />
      <TabList edge="outsetStart" hasDivider value={mode}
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
                {FINISHED_STATUSES.map((s) => <option key={s} value={s}>{JOB_STATUS_LABEL[s] ?? s}</option>)}
              </NativeSelect>
              <NativeSelect label="Task set" value={taskSetFilter} onChange={(v) => { setTaskSetFilter(v); setCursor(null); setCursorStack([]); }}>
                <option value="">All task sets</option>
                {(setsData?.items ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </NativeSelect>
              <Button label="Reset filters" variant="ghost" size="sm" onClick={clearFilters} />
            </HStack>
          ) : null}
          <VStack className={items.length ? "panel tabular" : undefined}>
            {loading && !data ? <Loading /> : error && !data ? null : items.length === 0 ? (
              mode === 'history' && (statusFilter || taskSetFilter) ? (
                <EmptyNotice title="No matching runs" actionLabel="Reset filters" onAction={clearFilters} />
              ) : (
                <EmptyNotice title={mode === 'active' ? 'No active runs' : 'No runs yet'}
                  actionLabel="New run" onAction={() => navigate('/run')} />
              )
            ) : (
              items.map((job: any) => <RunRow key={job.id} job={job} navigate={navigate} onError={setActionError} />)
            )}
          </VStack>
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
