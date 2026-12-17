import { useState, type MouseEvent } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { HStack } from '@astryxdesign/core/HStack';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Table } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { apiSend, apiGet } from '../api';
import {
  Breadcrumb, ConfirmDialog, ElapsedTime, ErrorBanner, ExecStatusBadge, IdleAge, JobStatusBadge, Loading,
  PageHeader, TableScroll, usePolling, fmtDate, fmtDuration, JOB_STATUS_LABEL,
} from '../components';

const ACTIVE = ['waiting', 'running', 'cancelling'];

export default function JobDetailPage({ jobId, navigate }: { jobId: string; navigate: (p: string) => void }) {
  const [confirmAction, setConfirmAction] = useState<'cancel' | 'continue' | 'retry' | 'complete' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copiedLogs, setCopiedLogs] = useState(false);

  const load = () => apiGet(`/api/jobs/${jobId}?limit=200`);
  const { data, error: loadError, loading, reload } = usePolling<any>(load, 2000, true);
  const error = actionError ?? loadError;

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const copyLogsPath = async () => {
    try {
      const prepared = await apiGet<any>(`/api/jobs/${jobId}/logs-path`);
      await navigator.clipboard.writeText(prepared.path);
      setCopiedLogs(true);
      setTimeout(() => setCopiedLogs(false), 2000);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not copy the logs path.');
    }
  };

  if (loading && !data) return <Loading />;
  if (!data) return <ErrorBanner error={error ?? 'Job not found.'} onRetry={reload} />;

  const { job, configurations, executions } = data;
  const isActive = ACTIVE.includes(job.status);
  const configName = (snapshotId: string) => {
    const c = configurations.find((x: any) => x.snapshotId === snapshotId);
    return c ? `${c.name} (${c.provider}/${c.modelId})` : snapshotId;
  };
  const configOrder = (snapshotId: string) => {
    const i = configurations.findIndex((x: any) => x.snapshotId === snapshotId);
    return i === -1 ? configurations.length : i;
  };
  const latestAttempt = new Map<string, number>();
  for (const e of executions) {
    const key = `${e.taskOrdinal}|${e.configSnapshotId}|${e.iteration}`;
    latestAttempt.set(key, Math.max(latestAttempt.get(key) ?? 0, e.attempt ?? 1));
  }
  const rows = executions
    .map((e: any) => ({
      ...e,
      _task: `#${e.taskOrdinal} ${e.problemId}`,
      _config: configName(e.configSnapshotId),
      _attempt: e.attempt && e.attempt > 1 ? `#${e.attempt}` : '1',
      _duration: fmtDuration(e.durationMs),
      _status: e.status,
      _open: e.id,
      _superseded: (e.attempt ?? 1) < (latestAttempt.get(`${e.taskOrdinal}|${e.configSnapshotId}|${e.iteration}`) ?? 1),
    }))
    .sort((a: any, b: any) => a.taskOrdinal - b.taskOrdinal
      || configOrder(a.configSnapshotId) - configOrder(b.configSnapshotId)
      || a.iteration - b.iteration
      || (a.attempt ?? 1) - (b.attempt ?? 1));
  const columns = [
    { key: '_task', header: 'Task' },
    { key: '_config', header: 'Configuration' },
    { key: 'iteration', header: 'Iteration' },
    { key: '_attempt', header: 'Attempt' },
    {
      key: '_status', header: 'Status',
      renderCell: (r: any) => (
        <HStack gap={2} vAlign="center" wrap="wrap">
          <ExecStatusBadge status={r._status} />
          {r._superseded ? <Badge variant="neutral" label="Superseded" /> : null}
        </HStack>
      ),
    },
    {
      key: '_duration', header: 'Duration',
      renderCell: (r: any) => (r._status === 'running' && r.startedAt ? (
        <VStack gap={0}>
          <ElapsedTime startedAt={r.startedAt} />
          <IdleAge lastActivityAt={r.lastActivityAt} />
        </VStack>
      ) : fmtDuration(r.durationMs)),
    },
    {
      key: '_open', header: 'Action', renderCell: (r: any) => (
        <HStack gap={2}>
          <Button label="Open" size="sm" variant="secondary" onClick={() => navigate(`/executions/${r._open}`)} />
          {r._status === 'running' ? (
            <Button label="Abort" size="sm" variant="destructive"
              onClick={() => act(() => apiSend(`/api/executions/${r._open}/abort`, 'POST'))} />
          ) : null}
        </HStack>
      ),
    },
  ];

  const followLink = (path: string) => (event: MouseEvent) => {
    if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    navigate(path);
  };
  const commitUrl = (source: string | undefined, commit: string | undefined) => {
    if (!source || !commit) return null;
    const repo = source.replace(/\/$/, '').replace(/\.git$/, '');
    return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(repo) ? repo + '/commit/' + commit : null;
  };
  const groupName = configurations[0]?.groupName as string | undefined;
  const title = groupName ? `${job.taskSetName} · ${groupName}` : job.taskSetName;
  return (
    <VStack gap={4}>
      <Breadcrumb items={[{ label: 'Jobs', path: '/jobs' }, { label: title }]} navigate={navigate} />
      <PageHeader title={title} description={`${fmtDate(job.createdAt)} · ${job.iterations} iterations · ${job.planned} planned executions`} />
      <ErrorBanner error={error} onRetry={reload} />
      <Card padding={4}>
        <VStack gap={2}>
          <Text weight="semibold">Configuration</Text>
          {configurations.map((c: any) => {
            const resultsPath = c.groupId
              ? '/results/config-group/' + c.groupId + (c.presetId ? '?config=' + c.presetId : '')
              : null;
            return (
              <HStack key={c.snapshotId} gap={2} vAlign="center" wrap="wrap">
                {resultsPath
                  ? <a href={resultsPath} onClick={followLink(resultsPath)}>{c.name}</a>
                  : <Text weight="semibold">{c.name}</Text>}
                <Text type="supporting">{c.provider}/{c.modelId}{c.groupName ? ' · ' + c.groupName : ''}</Text>
                {(c.skillVersions ?? []).map((s: any) => {
                  const rev = (c.revisions ?? []).find((r: any) => r.path?.split('/').at(-1) === s.folder);
                  const url = commitUrl(rev?.source, rev?.commit);
                  return (
                    <Text key={s.folder} type="supporting">
                      {s.folder} v{s.version ?? '?'} · {url
                        ? <a href={url} target="_blank" rel="noreferrer" title={'Open GitHub commit ' + rev.commit}>{rev.commit.slice(0, 8)}</a>
                        : (s.sha256 ?? '').slice(0, 8)}
                    </Text>
                  );
                })}
                {(c.packagesResolved ?? []).map((p: any) => {
                  const url = commitUrl(p.source, p.commit);
                  return (
                    <Text key={p.slug} type="supporting">
                      {p.slug} {p.version} · {url
                        ? <a href={url} target="_blank" rel="noreferrer" title={'Open GitHub commit ' + p.commit}>{p.commit.slice(0, 7)}</a>
                        : (p.commit ?? '').slice(0, 7)}
                    </Text>
                  );
                })}
                {c.skillVersions && !c.skillVersions.length && !(c.packagesResolved?.length) ? (
                  <Text type="supporting">Plain setup, no skills or extensions</Text>
                ) : null}
              </HStack>
            );
          })}
        </VStack>
      </Card>
      <HStack gap={2} wrap="wrap" vAlign="center">
        <JobStatusBadge status={job.status} />
        {job.archivedAt ? <Badge variant="neutral" label="Archived" /> : null}
        {job.finalized ? <Badge variant="neutral" label="Completed as-is" /> : null}
        <Text type="supporting">
          {job.successful}/{job.planned} succeeded
          {job.status === 'cancelling' ? ' · cancellation in progress: the running execution is aborted' : ''}
          {job.needsReconfirm ? ' · waiting for re-confirmation after restart' : ''}
        </Text>
        {isActive && job.startedAt ? (
          <>
            <Text type="supporting">· elapsed</Text>
            <ElapsedTime startedAt={job.startedAt} />
          </>
        ) : null}
        {job.replayedFromJobId ? <Badge variant="info" label="Exact rerun" /> : null}

      </HStack>
      <VStack maxWidth={640}>
        <ProgressBar
          label="Progress (only successes count)"
          value={job.planned ? Math.round((job.successful / job.planned) * 100) : 0}
          hasValueLabel
          formatValueLabel={() => `${job.successful}/${job.planned}`}
        />
      </VStack>
      <HStack gap={2} wrap="wrap">
        {job.needsReconfirm ? (
          <Button label="Continue job" variant="primary" isDisabled={busy}
            onClick={() => act(() => apiSend(`/api/jobs/${jobId}/continue`, 'POST'))} />
        ) : null}
        {isActive && !job.cancelRequested ? (
          <Button label="Cancel job" variant="destructive" isDisabled={busy} onClick={() => setConfirmAction('cancel')} />
        ) : null}
        {!isActive && !job.finalized && job.successful < job.planned ? <>
          {job.unstarted > 0 ? (
            <Button label="Continue job" variant="primary" isDisabled={busy} onClick={() => setConfirmAction('continue')} />
          ) : null}
          {job.failedAttempts > 0 ? (
            <Button label="Retry failed" variant={job.unstarted > 0 ? 'secondary' : 'primary'} isDisabled={busy} onClick={() => setConfirmAction('retry')} />
          ) : null}
          <Button label="Complete job" variant="ghost" isDisabled={busy} onClick={() => setConfirmAction('complete')} />
        </> : null}
        <Button label={isActive ? 'Preview report' : 'View result'} variant={isActive || (!job.needsReconfirm && job.successful >= job.planned) ? 'primary' : 'secondary'} isDisabled={busy}
          onClick={() => navigate(`/results/job/${jobId}`)} />
      </HStack>
      <HStack gap={2} wrap="wrap" vAlign="center">
        <Text type="supporting">Logs:</Text>
        <Button label="Download logs (.zip)" size="sm" variant="ghost" isDisabled={busy}
          onClick={() => window.open(`/api/jobs/${jobId}/logs.zip`)} />
        <Button label={copiedLogs ? 'Copied' : 'Copy logs path'} size="sm" variant="ghost" isDisabled={busy}
          onClick={() => void copyLogsPath()} />
      </HStack>
      {data.logsPath ? (
        <Text type="supporting">
          All run logs on disk: <code>{data.logsPath}</code> — the folder is prepared when you press “Copy logs path” (or download the zip).
        </Text>
      ) : null}
      <Card padding={0}>
        <TableScroll><Table data={rows} columns={columns as any} idKey="id" emptyState="No executions yet." /></TableScroll>
      </Card>
      <Text type="supporting">
        Status: {JOB_STATUS_LABEL[job.status] ?? job.status}
        {data.nextCursor ? ' · Showing the first 200 executions; open an execution for details.' : ''}
        {' · '}Unsuccessful executions get one automatic retry at the end. On a stopped job, Continue job runs what never started and Retry failed reruns failed attempts. Complete job stores the result as it is.
      </Text>
      {confirmAction && (() => {
        const dialogs = {
          cancel: {
            title: 'Cancel the job?',
            body: job.status === 'waiting'
              ? 'The job has not started. It will be marked as cancelled without anything running.'
              : 'The running execution is aborted immediately, later batches will not start, and the job ends as cancelled. Completed executions are kept. You can continue or retry failed executions afterwards.',
            confirmLabel: 'Cancel job',
            run: () => apiSend(`/api/jobs/${jobId}/cancel`, 'POST'),
          },
          continue: {
            title: 'Continue the job?',
            body: `Runs the ${job.unstarted} executions that never started, in this job. Succeeded and failed executions are kept as they are.`,
            confirmLabel: 'Continue job',
            run: () => apiSend(`/api/jobs/${jobId}/continue`, 'POST'),
          },
          retry: {
            title: 'Retry failed executions?',
            body: `Reruns the ${job.failedAttempts} executions whose latest attempt failed, timed out, was aborted, cancelled or interrupted. Earlier attempts are preserved in the history.`,
            confirmLabel: 'Retry failed',
            run: () => apiSend(`/api/jobs/${jobId}/retry-failed`, 'POST', { mode: 'failed' }),
          },
          complete: {
            title: 'Complete the job as-is?',
            body: `Stores the job as it is now, as ${job.successful >= job.planned ? 'Completed' : job.successful > 0 ? 'Partly completed' : 'Cancelled'} (${job.successful}/${job.planned} succeeded). Unstarted and failed executions will not run afterwards.`,
            confirmLabel: 'Complete job',
            run: () => apiSend(`/api/jobs/${jobId}/complete`, 'POST'),
          },
        } as const;
        const dialog = dialogs[confirmAction];
        return (
          <ConfirmDialog
            isOpen
            title={dialog.title}
            body={dialog.body}
            confirmLabel={dialog.confirmLabel}
            onCancel={() => setConfirmAction(null)}
            onConfirm={() => {
              setConfirmAction(null);
              void act(dialog.run);
            }}
          />
        );
      })()}
    </VStack>
  );
}
