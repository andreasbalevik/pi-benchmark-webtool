import { useEffect, useRef, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { Play, Plus } from 'lucide-react';
import { apiGet, apiSend } from '../api';
import { ErrorBanner, Loading, NativeSelect, PageHeader, SetupForm, FormPanel, clearDraft, loadDraft, saveDraft, usePolling } from '../components';

type TaskSet = { id: string; name: string; problemIds: string[]; development?: { multiTurn: number } };
type Member = { id: string; name: string };
type Group = Member & { members: Member[]; provider: string; modelId: string };
type Model = { provider: string; id: string; name: string };
type Draft = { taskSetId: string; groupId: string; presetId?: string; presetIds?: string[] | null; iterations: string; model?: string; modelTouched?: boolean };

type Coverage = { presetId: string; coverage: number; upstreamNewer: boolean; recommendExclude: boolean };

function useRecommendations<T>(url: string): { items: T[]; error?: string } {
  const [result, setResult] = useState<{ url: string; items: T[]; error?: string }>();
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    apiGet<{ items: T[] }>(url)
      .then(({ items }) => { if (!cancelled) setResult({ url, items }); })
      .catch(err => { if (!cancelled) setResult({ url, items: [], error: err.message }); });
    return () => { cancelled = true; };
  }, [url]);
  return result?.url === url ? result : { items: [] };
}

export default function RunSetupPage({ navigate, params }: { navigate: (p: string) => void; params: URLSearchParams }) {
  const sets = usePolling(() => apiGet<{ items: TaskSet[] }>('/api/task-sets'), 0);
  const groups = usePolling(() => apiGet<{ items: Group[] }>('/api/configuration-groups'), 0);
  const draft = loadDraft<Draft>('draft-runsetup');
  const [taskSetId, setTaskSetId] = useState(params.get('taskSetId') ?? draft?.taskSetId ?? '');
  const [groupId, setGroupId] = useState(params.get('groupId') ?? draft?.groupId ?? '');
  const [selectedIds, setSelectedIds] = useState<string[] | null>(() => {
    if (params.has('presetId')) return params.get('presetId') ? [params.get('presetId') as string] : null;
    if (draft && 'presetIds' in draft) return draft.presetIds ?? null;
    return draft?.presetId ? [draft.presetId] : null;
  });
  const [iterations, setIterations] = useState(draft?.iterations ?? '2');
  const models = usePolling(() => apiGet<{ items: Model[] }>('/api/models'), 0);
  const [modelChoice, setModelChoice] = useState<string | null>(
    params.get('model') ?? (draft?.modelTouched ? draft.model ?? '' : null));
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const submitting = useRef(false);
  const [preview, setPreview] = useState<{ key: string; count?: number; error?: string } | null>(null);
  const taskSets = sets.data?.items ?? [];
  const groupItems = groups.data?.items ?? [];
  const group = groupItems.find(g => g.id === groupId);
  const selected = taskSets.find(s => s.id === taskSetId);
  const members = group?.members.filter(m => !selectedIds || selectedIds.includes(m.id)) ?? [];
  const n = Number(iterations);
  const valid = selected?.problemIds.length && members.length && Number.isSafeInteger(n) && n > 0;
  const key = valid ? new URLSearchParams({
    taskSetId, iterations, ...(selectedIds ? { presetIds: selectedIds.join(',') } : { groupId }),
  }).toString() : '';
  const planned = key && preview?.key === key ? preview.count : undefined;
  const modelsList = models.data?.items ?? [];
  const modelRecs = useRecommendations<{ provider: string; modelId: string }>(groupId
    ? '/api/results/group-models?' + new URLSearchParams({ groupId, ...(taskSetId && { taskSetId }) }) : '');
  const recommendedModel = modelRecs.items.find(i => modelsList.some(m => m.provider === i.provider && m.id === i.modelId));
  const recommendedKey = recommendedModel ? `${recommendedModel.provider}::${recommendedModel.modelId}` : '';
  const effectiveModel = modelChoice ?? recommendedKey;
  const effSep = effectiveModel.indexOf('::');
  const effProvider = effSep > 0 ? effectiveModel.slice(0, effSep) : group?.provider ?? '';
  const effModelId = effSep > 0 ? effectiveModel.slice(effSep + 2) : group?.modelId ?? '';
  const choiceNotListed = Boolean(modelChoice && models.data
    && !modelsList.some(m => `${m.provider}::${m.id}` === modelChoice));
  const coverage = useRecommendations<Coverage>(taskSetId && groupId
    ? '/api/run-recommendations?' + new URLSearchParams({
      taskSetId, groupId, iterations: Number.isSafeInteger(n) && n > 0 ? String(n) : '2',
      provider: effProvider, modelId: effModelId,
    }) : '');
  const recById = new Map(coverage.items.map(i => [i.presetId, i] as const));

  useEffect(() => {
    if (!groupId && groups.data?.items.length) setGroupId(groups.data.items.find(g => g.members.length)?.id ?? '');
    if (sets.data && taskSetId && !selected) setTaskSetId('');
  }, [sets.data, groups.data, groupId, taskSetId, selected]);

  useEffect(() => {
    saveDraft('draft-runsetup', {
      taskSetId, groupId, presetIds: selectedIds, iterations,
      model: modelChoice ?? '', modelTouched: modelChoice !== null,
    });
  }, [taskSetId, groupId, selectedIds, iterations, modelChoice]);

  useEffect(() => {
    let cancelled = false;
    if (!key) return;
    apiGet<{ planned: number }>('/api/jobs/preview?' + key)
      .then(r => { if (!cancelled) setPreview({ key, count: r.planned }); })
      .catch(err => { if (!cancelled) setPreview({ key, error: err.message }); });
    return () => { cancelled = true; };
  }, [key, sets.data, groups.data]);

  const toggleMember = (id: string, checked: boolean) => {
    if (!group) return;
    const base = selectedIds ?? group.members.map(m => m.id);
    const next = checked ? [...new Set([...base, id])] : base.filter(x => x !== id);
    setSelectedIds(next.length === group.members.length ? null : next);
  };

  const ready = Boolean(planned && planned === members.length * (selected?.problemIds.length ?? 0) * n
    && !sets.error && !groups.error && !starting);
  const start = async () => {
    if (!ready || submitting.current) return;
    submitting.current = true;
    setStarting(true);
    setError(null);
    try {
      const created = await apiSend<{ id: string }>('/api/jobs', 'POST', {
        taskSetId, iterations: n, ...(selectedIds ? { presetIds: selectedIds } : { groupId }),
        ...(effSep > 0 && { provider: effProvider, modelId: effModelId }),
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
  }, [start]);

  if (sets.loading || groups.loading) return <Loading />;
  const reason = !selected ? 'Choose a task set.' : !selected.problemIds.length ? 'Add tasks to this set first.'
    : !group ? 'Choose a group.' : !members.length ? 'Choose at least one configuration.'
    : !valid ? 'Enter a positive whole number of iterations.' : 'Checking execution count…';

  return (
    <SetupForm>
      <PageHeader title="New run" />
      <ErrorBanner error={error ?? sets.error ?? groups.error ?? (key === preview?.key ? preview.error : null) ?? null}
        onRetry={() => { setError(null); sets.reload(); groups.reload(); }} />
      <FormPanel>
        <VStack gap={1}>
          <NativeSelect label="Task set" value={taskSetId} onChange={id => { setTaskSetId(id); setModelChoice(null); }}>
            <option value="">Choose a task set</option>
            {taskSets.map(s => <option key={s.id} value={s.id}>{s.name} ({s.problemIds.length} {s.problemIds.length === 1 ? 'task' : 'tasks'})</option>)}
          </NativeSelect>
          {selected?.development?.multiTurn ? <Text type="supporting">{selected.development.multiTurn} long-context tasks · 3 prompts each · shared time limit per task</Text> : null}
          {!taskSets.length && <Button label="New task set" icon={<Plus size={16} />} onClick={() => navigate('/task-sets/new')} />}
        </VStack>
        <VStack gap={1}>
          <NativeSelect label="Configuration group" value={group?.id ?? ''} onChange={id => { setGroupId(id); setSelectedIds(null); setModelChoice(null); }}>
            <option value="" disabled>Choose a group</option>
            {groupItems.map(g => <option value={g.id} key={g.id}>{g.name}</option>)}
          </NativeSelect>
          {!groupItems.length && <Button label="New group" icon={<Plus size={16} />} onClick={() => navigate('/configurations/groups/new')} />}
        </VStack>
        {group && (
          <VStack gap={1}>
            <NativeSelect label="Model" value={effectiveModel} onChange={v => setModelChoice(v)}>
              <option value="">{`Group model (${group.provider} / ${group.modelId})`}</option>
              {choiceNotListed && modelChoice && <option value={modelChoice}>{modelChoice.replace('::', ' · ')}</option>}
              {modelsList.map(m => (
                <option key={m.provider + '::' + m.id} value={m.provider + '::' + m.id}>
                  {m.provider} · {m.name || m.id}
                </option>
              ))}
            </NativeSelect>
            <ErrorBanner error={models.error} onRetry={models.reload} />
            {choiceNotListed && <Text type="supporting">Selected model is not in Pi's current list.</Text>}
            {modelChoice === null && recommendedKey && (
              <Text type="supporting">Most tested model in this group is preselected.</Text>
            )}
            <ErrorBanner error={modelRecs.error ?? coverage.error ?? null} />
          </VStack>
        )}
        {group && (
          <VStack gap={1}>
            <Heading level={2}>Configurations</Heading>
            {group.members.length > 1 && <CheckboxInput label={`Entire group (${group.members.length})`} value={selectedIds === null}
              onChange={checked => setSelectedIds(checked ? null : [])} />}
            {group.members.map(m => {
              const r = recById.get(m.id);
              return (
                <CheckboxInput key={m.id}
                  label={m.name + (r ? ` (${Math.round(r.coverage * 100)}% covered${r.upstreamNewer ? ' · new version upstream' : ''}${r.recommendExclude ? ' · well covered' : ''})` : '')}
                  value={selectedIds === null || selectedIds.includes(m.id)}
                  onChange={checked => toggleMember(m.id, checked)} />
              );
            })}
            {coverage.items.length > 0 && group.members.length > 1 && <Text type="supporting">Coverage uses this task set and model. Uncheck configurations to skip them.</Text>}
          </VStack>
        )}
        <TextInput label="Iterations per task" value={iterations} inputMode="numeric" isDisabled={starting}
          onChange={value => setIterations(value.replace(/[^0-9]/g, ''))}
          description="Use at least two iterations for a ranking." />
        <HStack hAlign="between" vAlign="center" className="total">
          <Text weight="semibold">Planned executions</Text>
          <Heading level={2}>{planned ?? '—'}</Heading>
        </HStack>
        {planned && planned > 500 ? <Banner status="warning" title="Large run" description="You can stop this job from Run." /> : null}
        <Text>Provider calls may incur charges. Failed executions retry once.</Text>
        <Button label="Start run" variant="primary" icon={<Play size={16} />} isDisabled={!ready} isLoading={starting} onClick={start} />
        {!ready && !starting && !preview?.error && <Text type="supporting">{reason}</Text>}
      </FormPanel>
    </SetupForm>
  );
}
