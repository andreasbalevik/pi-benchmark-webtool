import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Link } from '@astryxdesign/core/Link';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { apiGet, artifactUrl, fetchText } from '../api';
import { Breadcrumb, StatusText, CodeBlock, ElapsedTime, ErrorBanner, ExecStatus, IdleAge, Loading, PageHeader, fmtDate, fmtDuration } from '../components';

function skillVersionTags(skills: any[], versions?: any[]) {
  if (versions?.length) {
    return versions.map((v: any) => (v.version ? `${v.folder} skill v${v.version}` : `${v.folder}@${String(v.sha256).slice(0, 8)}`)).join(', ');
  }
  const byFolder = new Map<string, string>();
  for (const f of skills) {
    const folder = String(f.path).split('/')[0];
    if (!byFolder.has(folder) || String(f.path).endsWith('/SKILL.md')) byFolder.set(folder, String(f.sha256).slice(0, 8));
  }
  return [...byFolder.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([folder, sha]) => `${folder}@${sha}`).join(', ');
}

export default function ExecutionDetailPage({ executionId, navigate }: { executionId: string; navigate?: (p: string) => void }) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [output, setOutput] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [openContent, setOpenContent] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);

  const copyPath = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(value);
      setCopyError(null);
      setTimeout(() => setCopied((c) => (c === value ? null : c)), 2000);
    } catch {
      setCopyError('Copy failed. Select the path text and copy it manually.');
    }
  };

  useEffect(() => {
    let cancelled = false;
    setError(null);
    apiGet(`/api/executions/${executionId}`)
      .then(async (loaded) => {
        if (cancelled) return;
        setData(loaded);
        const outputArtifact = (loaded.artifacts ?? []).find((a: any) => a.kind === 'output');
        if (outputArtifact) {
          try {
            const text = await fetchText(artifactUrl(executionId, outputArtifact.id));
            if (!cancelled) setOutput(text);
          } catch { /* output is still shown via the download link */ }
        }
      })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)); });
    return () => { cancelled = true; };
  }, [executionId, reloadKey]);

  if (error) {
    return (
      <VStack gap={3}>
        <ErrorBanner error={error} onRetry={() => setReloadKey((k) => k + 1)} />
        {navigate ? <HStack gap={2}><Button label="Back to jobs" variant="secondary" size="sm" onClick={() => navigate('/jobs')} /></HStack> : null}
      </VStack>
    );
  }
  if (!data) return <Loading />;
  const { execution, task, configuration, artifacts } = data;
  const usageInfo = execution.usageCorrection ?? execution.activityStats;
  const attempts: any[] = data.attempts ?? [];
  const latestAttempt = attempts.length ? Math.max(...attempts.map((a) => a.attempt)) : (execution.attempt ?? 1);
  const superseded = (execution.attempt ?? 1) < latestAttempt;
  const transcriptArtifact = artifacts.find((a: any) => a.kind === 'transcript');

  return (
    <VStack gap={5}>
      {navigate ? (
        <Breadcrumb
          items={[
            { label: 'Run', path: '/jobs' },
            ...(execution.jobId ? [{ label: 'Job', path: `/jobs/${execution.jobId}` }] : []),
            { label: `Execution #${execution.taskOrdinal}` },
          ]}
          navigate={navigate}
        />
      ) : null}
      <PageHeader
        title={`Execution #${execution.taskOrdinal} · iteration ${execution.iteration}${execution.attempt > 1 ? ` · attempt ${execution.attempt}` : ''}`}
        description={`${task?.title ?? execution.problemId} · ${fmtDate(execution.startedAt)} – ${fmtDate(execution.endedAt)}`}
      />
      <HStack gap={2} wrap="wrap" vAlign="center">
        <ExecStatus status={execution.status} />
        {superseded ? <StatusText>{`Superseded by attempt #${latestAttempt}`}</StatusText> : null}
        {!superseded && attempts.length > 1 ? <StatusText color="accent">{`Attempt #${execution.attempt} of ${latestAttempt}`}</StatusText> : null}
        {execution.status === 'running' && execution.startedAt ? (
          <HStack gap={1} vAlign="center">
            <Text type="supporting">Elapsed:</Text>
            <ElapsedTime startedAt={execution.startedAt} />
            <IdleAge lastActivityAt={data.lastActivityAt} />
          </HStack>
        ) : (
          <Text type="supporting">Duration: {fmtDuration(execution.durationMs)}</Text>
        )}
        <Text type="supporting">Input proof: {execution.inputProof === null ? 'unknown' : execution.inputProof ? 'matches snapshot' : 'differs from snapshot'}</Text>
        {execution.stopReason ? <Text type="supporting">Stop reason: {execution.stopReason}</Text> : null}
        {execution.reason ? <Text type="supporting">Reason: {execution.reason}</Text> : null}
      </HStack>
      {attempts.length > 1 ? (
        <HStack gap={2} wrap="wrap" vAlign="center">
          <Text type="supporting">Attempts:</Text>
          {attempts.map((a) => (
            <Button
              key={a.id}
              label={`#${a.attempt} · ${String(a.status).replace('_', ' ')}`}
              size="sm"
              variant={a.id === execution.id ? 'primary' : 'secondary'}
              isDisabled={a.id === execution.id || !navigate}
              onClick={() => navigate?.(`/executions/${a.id}`)}
            />
          ))}
        </HStack>
      ) : null}
      {execution.error ? <ErrorBanner error={execution.error} /> : null}

      <VStack gap={2}>
        <Heading level={2}>Result</Heading>
        {output !== null && output !== '' ? <CodeBlock text={output} /> : <Text type="supporting">No text output recorded.</Text>}
      </VStack>

      <VStack gap={2}>
        <Heading level={2}>Session log</Heading>
        {data.logPath ? (
          <HStack gap={2} vAlign="center" wrap="wrap">
            <Text type="body"><code>{data.logPath}</code></Text>
            <Button label={copied === data.logPath ? 'Copied' : 'Copy log path'} size="sm" variant="secondary"
              onClick={() => void copyPath(data.logPath)} />
          </HStack>
        ) : null}
        <Text type="supporting">
          Pi RPC transcript (JSONL) · final output · produced files.
          {transcriptArtifact ? <> Download: <Link href={artifactUrl(execution.id, transcriptArtifact.id)}>transcript.jsonl</Link>.</> : null}
        </Text>
        {data.workspacePath ? (
          <HStack gap={2} vAlign="center" wrap="wrap">
            <Text type="supporting">Workspace (produced files live here): <code>{data.workspacePath}</code></Text>
            <Button label={copied === data.workspacePath ? 'Copied' : 'Copy workspace path'} size="sm" variant="secondary"
              onClick={() => void copyPath(data.workspacePath)} />
          </HStack>
        ) : null}
        {copyError ? <ErrorBanner error={copyError} /> : null}
        {!data.logPath ? (
          <Text type="supporting">No log file on disk for this execution (workspace unavailable); use the transcript download in Artifacts below.</Text>
        ) : null}
      </VStack>
      <VStack gap={2}>
        <Heading level={2}>Configuration</Heading>
        <Card>
          <VStack gap={1}>
            <Text type="body">
              {configuration
                ? `${configuration.name} · ${configuration.provider}/${configuration.modelId} · Pi ${configuration.piVersion ?? '?'} · no extensions: ${configuration.noExtensions ? 'yes' : 'no'} · no builtin tools: ${configuration.noBuiltinTools ? 'yes' : 'no'}`
                : 'Unknown configuration.'}
            </Text>
            {configuration?.extensions?.length ? (
              <VStack gap={1}>
                <Text type="supporting" weight="semibold">Extension files</Text>
                {configuration.extensions.map((f: any) => (
                  <VStack key={f.path} gap={1}>
                    <HStack gap={2} vAlign="center">
                      <Text type="supporting">{f.path} @{String(f.sha256).slice(0, 8)}</Text>
                      <Button label={openContent[f.path] ? 'Hide content' : 'View content'} size="sm" variant="ghost" onClick={() => setOpenContent((c) => ({ ...c, [f.path]: !c[f.path] }))} />
                    </HStack>
                    {openContent[f.path] ? <CodeBlock text={f.content ?? '(no stored content)'} /> : null}
                  </VStack>
                ))}
              </VStack>
            ) : null}
            {configuration?.skills?.length ? (
              <VStack gap={1}>
                <Text type="supporting" weight="semibold">Skills</Text>
                {(data.skillVersions ?? []).map((v: any) => {
                  const file = configuration.skills.find((f: any) => String(f.path).split('/')[0] === v.folder && String(f.path).endsWith('/SKILL.md'))
                    ?? configuration.skills.find((f: any) => String(f.path).split('/')[0] === v.folder);
                  const key = `skill:${v.folder}`;
                  return (
                    <VStack key={v.folder} gap={1}>
                      <HStack gap={2} vAlign="center">
                        <Text type="supporting">{v.folder} {v.version ? `skill v${v.version}` : `@${String(v.sha256).slice(0, 8)}`} ({String(v.sha256).slice(0, 8)})</Text>
                        <Button label={openContent[key] ? 'Hide SKILL.md' : 'View SKILL.md'} size="sm" variant="ghost" onClick={() => setOpenContent((c) => ({ ...c, [key]: !c[key] }))} />
                      </HStack>
                      {openContent[key] ? <CodeBlock text={file?.content ?? '(no stored content)'} /> : null}
                    </VStack>
                  );
                })}
                {!data.skillVersions?.length ? (
                  <Text type="supporting">Skills: {skillVersionTags(configuration.skills, [])}</Text>
                ) : null}
              </VStack>
            ) : null}
            {configuration?.globalInstructions ? (
              <Text type="supporting">
                Global instructions: {configuration.globalInstructions.path}
                {configuration.globalInstructionsVersion ? ` · instructions v${configuration.globalInstructionsVersion}` : ''}
                {' '}· commit {(configuration.globalInstructions.commit ?? '').slice(0, 12)} (frozen)
              </Text>
            ) : configuration?.includeContextFiles ? (
              <Text type="supporting">Global instruction: on (host context files loaded)</Text>
            ) : null}
            <Text type="supporting">
              Tokens {execution.usage?.totalTokens ?? 'unavailable'} · cost{' '}
              {execution.cost?.total ?? 'unavailable'}
              {execution.usage ? ` (input ${execution.usage.input ?? '?'}, output ${execution.usage.output ?? '?'}, cache read ${execution.usage.cacheRead ?? '?'}, cache write ${execution.usage.cacheWrite ?? '?'})` : ''}
            </Text>
            {usageInfo?.usageComplete === false ? (
              <Text type="supporting">Incomplete usage · {usageInfo.error ?? `${usageInfo.observedTokens} tokens recorded`}</Text>
            ) : execution.usageCorrection ? (
              <Text type="supporting">Recalculated from {usageInfo.usageMessages} replies · previously {usageInfo.originalTotalTokens ?? 'unavailable'}</Text>
            ) : null}
            {execution.environmentExclusion && (
              <Text weight="semibold">Excluded from ranking · System sleep {execution.environmentExclusion.sleptAt} – {execution.environmentExclusion.wokeAt}</Text>
            )}
            <Text type="supporting">Completed compactions {execution.compaction?.events.filter((event: any) => event.status === 'completed').length ?? '—'}</Text>
            {execution.compaction?.events.map((event: any, i: number) => (
              <Text type="supporting" key={i}>
                {event.at && event.at + ' · '}{event.turn > 0 && 'Turn ' + event.turn + ' · '}{event.status} · {event.reason ?? 'unknown trigger'} · {event.tokensBefore ?? '—'} → ~{event.estimatedTokensAfter ?? '—'} tokens
              </Text>
            ))}
            {execution.activityStats ? (
              <Text type="supporting">
                Activity: {execution.activityStats.toolCalls} tool calls · median tool time {fmtDuration(execution.activityStats.medianToolMs)} · longest tool {fmtDuration(execution.activityStats.maxToolMs)} · longest silence during tools {fmtDuration(execution.activityStats.maxIdleToolMs)} · longest silence while streaming {fmtDuration(execution.activityStats.maxIdleStreamingMs)} · tool errors {execution.activityStats.toolErrors ?? '?'} · test runs {execution.activityStats.testRuns ?? '?'} · rework edits {execution.activityStats.reworkEdits ?? '?'}
              </Text>
            ) : null}
            {execution.qualityStats ? (
              <Text type="supporting">
                Solution size: {execution.qualityStats.solutionLoc == null ? '—' : execution.qualityStats.solutionLoc + ' lines'}{execution.qualityStats.files?.length ? ` (${execution.qualityStats.files.map((f: any) => f.path).join(', ')})` : ''}
                {execution.qualityStats.skillRootsExpected?.length
                  ? ` · Skills loaded: ${(execution.qualityStats.skillRootsLoaded ?? []).join(', ') || 'none'} of ${execution.qualityStats.skillRootsExpected.join(', ')}`
                  : ''}
                {execution.qualityStats.verification
                  ? ` · Verification: ${execution.qualityStats.verification.status} (${execution.qualityStats.verification.passed}/${execution.qualityStats.verification.total} checks) ${execution.qualityStats.verification.detail ?? ""}`
                  : ''}
              </Text>
            ) : null}
          </VStack>
        </Card>
      </VStack>

      <VStack gap={2}>
        <Heading level={2}>{task?.followUps?.length ? 'Task sequence' : 'Task text that was sent'}</Heading>
        {task?.followUps?.length ? [task.text, ...task.followUps].map((prompt, i) => (
          <details key={i}>
            <summary>Prompt {i+1} of {task.followUps.length+1}</summary>
            <CodeBlock text={prompt} />
          </details>
        )) : task ? <CodeBlock text={task.text} /> : <Text type="supporting">No snapshot text.</Text>}
      </VStack>

      <VStack gap={2}>
        <Heading level={2}>Artifacts</Heading>
        {artifacts.length === 0 ? <Text type="supporting">No artifacts yet (the execution is not finished).</Text> : (
          <ul className="plain-list">
            {artifacts.map((a: any) => (
              <li key={a.id}>
                <Link href={artifactUrl(execution.id, a.id)}>{a.name ?? a.kind}</Link>{' '}
                <Text type="supporting">({a.kind} · {a.size} bytes)</Text>
              </li>
            ))}
          </ul>
        )}
      </VStack>

      <VStack gap={2}>
        <Heading level={2}>Conditions</Heading>
        <Text type="supporting">
          {[
            `Pi ${configuration?.piVersion ?? '?'}`,
            configuration?.limits
              ? `limits ${configuration.limits.timeLimitS}s · ${configuration.limits.cpus} CPU · ${configuration.limits.memoryMb} MB · pidMax ${configuration.limits.pidMax}`
              : null,
            configuration?.packagesResolved?.length
              ? `packages: ${configuration.packagesResolved.map((p: any) => `${p.slug} ${p.version} (${String(p.commit).slice(0, 7)})`).join(', ')}`
              : null,
            configuration?.extensions?.length
              ? `extensions: ${configuration.extensions.map((f: any) => `${f.path} (${String(f.sha256).slice(0, 8)})`).join(', ')}`
              : null,
            configuration?.skills?.length
              ? `skills: ${[...new Set(configuration.skills.map((f: any) => f.path.split('/')[0]))].join(', ')}`
              : null,
          ].filter(Boolean).join(' · ') || 'No condition details recorded.'}
        </Text>
      </VStack>
    </VStack>
  );
}
