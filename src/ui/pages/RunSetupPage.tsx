import { useEffect, useRef, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { Play, Plus } from 'lucide-react';
import { apiGet, apiSend } from '../api';
import { ErrorBanner, Loading, NativeSelect, PageHeader, clearDraft, loadDraft, saveDraft, usePolling } from '../components';

type TaskSet = { id: string; name: string; problemIds: string[] };
type Member = { id: string; name: string };
type Group = Member & { members: Member[]; provider: string; modelId: string };
type Model = { provider: string; id: string; name: string };
type Draft = { taskSetId: string; groupId: string; presetId: string; iterations: string; model?: string; modelTouched?: boolean };

export default function RunSetupPage({ navigate, params }: { navigate: (p: string) => void; params: URLSearchParams }) {
  const sets = usePolling(() => apiGet<{ items: TaskSet[] }>('/api/task-sets'), 0);
  const groups = usePolling(() => apiGet<{ items: Group[] }>('/api/configuration-groups'), 0);
  const draft = loadDraft<Draft>('draft-runsetup');
  const [taskSetId, setTaskSetId] = useState(params.get('taskSetId') ?? draft?.taskSetId ?? '');
  const [groupId, setGroupId] = useState(params.get('groupId') ?? draft?.groupId ?? '');
  const [presetId, setPresetId] = useState(params.has('groupId') ? params.get('presetId') ?? '' : draft?.presetId ?? '');
  const [iterations, setIterations] = useState(draft?.iterations ?? '2');
  const models = usePolling(() => apiGet<{ items: Model[] }>('/api/models'), 0);
  const [modelChoice, setModelChoice] = useState<string | null>(
    params.get('model') ?? (draft?.modelTouched ? draft.model ?? '' : null));
  const [modelRecs, setModelRecs] = useState<{ key: string; items: any[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const submitting = useRef(false);
  const [preview, setPreview] = useState<{ key: string; count?: number; error?: string } | null>(null);
  const [recs, setRecs] = useState<{ key: string; items: any[] } | null>(null);
  const taskSets = sets.data?.items ?? [];
  const groupItems = groups.data?.items ?? [];
  const group = groupItems.find(g => g.id === groupId);
  const selected = taskSets.find(s => s.id === taskSetId);
  const members = group?.members.filter(m => !presetId || m.id === presetId) ?? [];
  const n = Number(iterations);
  const valid = selected?.problemIds.length && members.length && Number.isSafeInteger(n) && n > 0;
  const key = valid ? new URLSearchParams({
    taskSetId, iterations, ...(presetId ? { presetIds: presetId } : { groupId }),
  }).toString() : '';
  const planned = key && preview?.key === key ? preview.count : undefined;
  const recKey = taskSetId && groupId
    ? `${taskSetId}|${groupId}|${Number.isSafeInteger(n) && n > 0 ? n : 2}` : '';

  useEffect(() => {
    if (!groupId && groups.data?.items.length) setGroupId(groups.data.items.find(g => g.members.length)?.id ?? '');
    if (sets.data && taskSetId && !selected) setTaskSetId('');
  }, [sets.data, groups.data, groupId, taskSetId, selected]);

  useEffect(() => {
    saveDraft('draft-runsetup', {
      taskSetId, groupId, presetId, iterations,
      model: modelChoice ?? '', modelTouched: modelChoice !== null,
    });
  }, [taskSetId, groupId, presetId, iterations, modelChoice]);

  useEffect(() => {
    if (!groupId) return;
    let cancelled = false;
    const url = `/api/results/group-models?groupId=${encodeURIComponent(groupId)}${taskSetId ? '&taskSetId=' + encodeURIComponent(taskSetId) : ''}`;
    apiGet<{ items: any[] }>(url)
      .then(r => { if (!cancelled) setModelRecs({ key: groupId + '|' + taskSetId, items: r.items ?? [] }); })
      .catch(() => { if (!cancelled) setModelRecs({ key: groupId + '|' + taskSetId, items: [] }); });
    return () => { cancelled = true; };
  }, [groupId, taskSetId]);

  useEffect(() => {
    let cancelled = false;
    if (!key) return;
    apiGet<{ planned: number }>('/api/jobs/preview?' + key)
      .then(r => { if (!cancelled) setPreview({ key, count: r.planned }); })
      .catch(err => { if (!cancelled) setPreview({ key, error: err.message }); });
    return () => { cancelled = true; };
  }, [key, sets.data, groups.data]);

  useEffect(() => {
    if (!recKey) return;
    let cancelled = false;
    const [recTaskSetId, recGroupId, recIterations] = recKey.split('|');
    apiGet<{ items: any[] }>(`/api/run-recommendations?taskSetId=${encodeURIComponent(recTaskSetId)}&groupId=${encodeURIComponent(recGroupId)}&iterations=${recIterations}`)
      .then(r => { if (!cancelled) setRecs({ key: recKey, items: r.items ?? [] }); })
      .catch(() => { if (!cancelled) setRecs({ key: recKey, items: [] }); });
    return () => { cancelled = true; };
  }, [recKey]);

  const recItems = recs?.key === recKey ? recs.items : [];
  const recById = new Map(recItems.map((i: any) => [i.presetId, i]));
  const wellCovered = recItems.filter((i: any) => i.recommendExclude);
  const chosenRec = presetId ? recById.get(presetId) : undefined;
  const modelsList = models.data?.items ?? [];
  const modelRecKey = groupId ? groupId + '|' + taskSetId : '';
  const modelRecItems = modelRecs?.key === modelRecKey ? modelRecs.items : [];
  const recommendedModel = modelRecItems.find((i: any) => modelsList.some(m => m.provider === i.provider && m.id === i.modelId));
  const recommendedKey = recommendedModel ? `${recommendedModel.provider}::${recommendedModel.modelId}` : '';
  const effectiveModel = modelChoice ?? recommendedKey;

  useEffect(() => {
    if (modelChoice && models.data && !modelsList.some(m => `${m.provider}::${m.id}` === modelChoice)) {
      setModelChoice('');
    }
  }, [models.data, modelChoice, modelsList]);

  const ready = Boolean(planned && planned === members.length * (selected?.problemIds.length ?? 0) * n
    && !sets.error && !groups.error && !starting);
  const start = async () => {
    if (!ready || submitting.current) return;
    submitting.current = true;
    setStarting(true);
    setError(null);
    try {
      const sep = effectiveModel.indexOf('::');
      const created = await apiSend<{ id: string }>('/api/jobs', 'POST', {
        taskSetId, iterations: n, ...(presetId ? { presetIds: [presetId] } : { groupId }),
        ...(sep > 0 ? { provider: effectiveModel.slice(0, sep), modelId: effectiveModel.slice(sep + 2) } : {}),
      });
      clearDraft('draft-runsetup');
      navigate('/jobs/' + created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStarting(false);
      submitting.current = false;
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.repeat) void start();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ready, key, planned]);

  if (sets.loading || groups.loading) return <Loading />;
  const reason = !selected ? 'Choose a task set.' : !selected.problemIds.length ? 'Add tasks to this set first.'
    : !group ? 'Choose a group.' : !members.length ? 'Choose an available configuration.'
    : !valid ? 'Enter a positive whole number of iterations.' : 'Checking execution count…';

  return (
    <VStack gap={5}>
      <PageHeader title="New run" />
      <ErrorBanner error={error ?? sets.error ?? groups.error ?? (key === preview?.key ? preview.error : null) ?? null}
        onRetry={() => { setError(null); sets.reload(); groups.reload(); }} />
      <section className="run-layout">
        <VStack gap={5} padding={5} className="panel">
          <VStack gap={1}>
            <NativeSelect label="Task set" value={taskSetId} onChange={id => { setTaskSetId(id); setModelChoice(null); }}>
              <option value="">Choose a task set</option>
              {taskSets.map(s => <option key={s.id} value={s.id}>{s.name} ({s.problemIds.length} tasks)</option>)}
            </NativeSelect>
            {!taskSets.length && <Button label="New task set" icon={<Plus size={16} />} onClick={() => navigate('/task-sets/new')} />}
          </VStack>
          <VStack gap={1}>
            <NativeSelect label="Configuration group" value={group?.id ?? ''} onChange={id => { setGroupId(id); setPresetId(''); setModelChoice(null); }}>
              <option value="" disabled>Choose a group</option>
              {groupItems.map(g => <option value={g.id} key={g.id}>{g.name}</option>)}
            </NativeSelect>
            {!groupItems.length && <Button label="New group" icon={<Plus size={16} />} onClick={() => navigate('/configurations/groups/new')} />}
            {group && <Text type="supporting">{group.provider} / {group.modelId}</Text>}
          </VStack>
          {group && (
            <VStack gap={1}>
              <NativeSelect label="Configurations" value={presetId} onChange={setPresetId}>
                <option value="">Entire group ({group.members.length})</option>
                {presetId && !members.length && <option value={presetId} disabled>Unavailable configuration</option>}
                {group.members.map(m => {
                  const r = recById.get(m.id);
                  return <option key={m.id} value={m.id}>{m.name}{r ? ` (${Math.round(r.coverage * 100)}% covered)` : ''}</option>;
                })}
              </NativeSelect>
              {!members.length && <Button label="Add configuration" onClick={() => navigate('/configurations/groups/' + groupId + '/edit')} />}
              <Text type="supporting">{presetId ? 'Runs this configuration alone with its current settings.' : 'Each member runs on the same tasks, reference first.'}</Text>
              {!presetId && wellCovered.length > 0 && (
                <Text type="supporting">
                  Well covered in this task set with the same version: {wellCovered.map((i: any) => `${i.name} (${Math.round(i.coverage * 100)}%)`).join(', ')}. Consider excluding them — choose a single configuration above.
                </Text>
              )}
              {presetId && chosenRec?.recommendExclude && (
                <Text type="supporting">
                  This configuration already has {Math.round(chosenRec.coverage * 100)}% coverage in this task set with the same version. Running it again adds little.
                </Text>
              )}
            </VStack>
          )}
          <TextInput label="Iterations per task" value={iterations} inputMode="numeric" isDisabled={starting}
            onChange={value => setIterations(value.replace(/[^0-9]/g, ''))}
            description="Use at least two iterations for a ranking." />
          {group && (
            <VStack gap={1}>
              <NativeSelect label="Model" value={effectiveModel} onChange={v => setModelChoice(v)}>
                <option value="">{`Group model (${group.provider} / ${group.modelId})`}</option>
                {modelsList.map(m => (
                  <option key={m.provider + '::' + m.id} value={m.provider + '::' + m.id}>
                    {m.provider} · {m.name || m.id}
                  </option>
                ))}
              </NativeSelect>
              {models.error && <Text type="supporting">Model list unavailable — the group model will be used.</Text>}
              {!modelChoice && recommendedKey && (
                <Text type="supporting">Most tested model in this group is preselected.</Text>
              )}
              <Text type="supporting">A different model starts a new version for every configuration. Run the full task set with at least two iterations, then Fix basis fills any gaps.</Text>
            </VStack>
          )}
        </VStack>
        <VStack className="panel" gap={4} padding={5}>
          <Heading level={2}>Run summary</Heading>
          <VStack gap={2} className="tabular">
            {[
              ['Tasks', selected?.problemIds.length], ['Configurations', members.length], ['Iterations', iterations || '—'],
              ['Model', effectiveModel ? effectiveModel.replace('::', ' / ') : group ? `${group.provider} / ${group.modelId}` : '—'],
            ].map(([label, value]) => (
              <HStack key={label} hAlign="between"><Text color="secondary">{label}</Text><Text>{value ?? '—'}</Text></HStack>
            ))}
            <HStack hAlign="between" vAlign="center" className="total">
              <Text weight="semibold">Planned executions</Text><Heading level={2}>{planned ?? '—'}</Heading>
            </HStack>
          </VStack>
          {members.length > 0 && <VStack gap={1}>
            {members.map(m => <Text key={m.id} type="supporting">{m.name}</Text>)}
          </VStack>}
          {planned && planned > 500 ? <Banner status="warning" title="Large run" description="You can stop this job from Run." /> : null}
          <Text>Provider calls may incur charges.</Text>
          <Button label="Start run" variant="primary" icon={<Play size={16} />} isDisabled={!ready} isLoading={starting} onClick={start} />
          {!ready && !starting && !preview?.error && <Text type="supporting">{reason}</Text>}
        </VStack>
      </section>
    </VStack>
  );
}
