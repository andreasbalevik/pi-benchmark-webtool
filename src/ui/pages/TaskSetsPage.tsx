import { useEffect, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { HStack } from '@astryxdesign/core/HStack';
import { Copy, ListChecks, Play, Plus, Trash2 } from 'lucide-react';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { apiGet, apiSend } from '../api';
import { Breadcrumb, ConfirmDialog, EmptyNotice, ErrorBanner, Loading, NativeSelect, PageHeader, SetupForm, FormPanel, clearDraft, loadDraft, saveDraft as persistDraft, usePolling } from '../components';

export function ProblemSearch({
  onAdd, exclude,
}: {
  onAdd: (problemId: string) => void; exclude: string[];
}) {
  const [q, setQ] = useState('');
  const [difficulty, setDifficulty] = useState('');
  const [results, setResults] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const facets = usePolling<any>(() => apiGet('/api/corpus/facets'), 0, true);

  const search = async () => {
    setError(null);
    try {
      const params = new URLSearchParams({ limit: '50', offset: '0' });
      if (q) params.set('q', q);
      if (difficulty) params.set('difficulty', difficulty);
      const data = await apiGet(`/api/corpus/problems?${params.toString()}`);
      setResults(data.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <VStack gap={3}>
      <HStack gap={3} wrap="wrap" vAlign="end">
        <TextInput label="Search by number, title or topic" value={q} onChange={setQ} onEnter={() => void search()} />
        <NativeSelect label="Difficulty" value={difficulty} onChange={setDifficulty}>
          <option value="">All</option>
          {(facets.data?.difficulties ?? []).map((d: string) => <option key={d} value={d}>{d}</option>)}
        </NativeSelect>
        <Button label="Search" variant="secondary" onClick={() => void search()} />
      </HStack>
      <ErrorBanner error={error} />
      {results !== null ? (
        results.length === 0 ? <Text type="supporting">No matches. Try another search or clear the difficulty filter.</Text> : (
          <ul className="task-list">
            {results.map((p: any) => (
              <li key={p.problemId}>
                <HStack gap={2} vAlign="center" wrap="wrap">
                  <VStack className="row-title" gap={1}>
                    <Text weight="medium">#{p.frontendId} {p.title}</Text>
                    <Text type="supporting">{p.difficulty}</Text>
                  </VStack>
                  {exclude.includes(p.problemId)
                    ? <Text type="supporting">Already added</Text>
                    : <Button label="Add" size="sm" variant="secondary" onClick={() => onAdd(p.problemId)} />}
                </HStack>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </VStack>
  );
}

export default function TaskSetsPage({ navigate }: { navigate: (p: string) => void }) {
  const sets = usePolling<any>(() => apiGet('/api/task-sets'), 0, true);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<any>(null);

  if (sets.loading) return <Loading />;
  const rows = sets.data?.items ?? [];
  return (
    <VStack gap={5}>
      <HStack gap={2} wrap="wrap" hAlign="between" vAlign="center">
        <PageHeader title="Task sets" />
        <Button label="New task set" icon={<Plus size={16} />} variant="primary" onClick={() => navigate('/task-sets/new')} />
      </HStack>
      <ErrorBanner error={error ?? sets.error} onRetry={sets.reload} />
      {rows.length ? (
        <VStack className="panel">
          {rows.map((set: any) => (
            <HStack key={set.id} gap={3} className="manage-row" wrap="wrap" vAlign="center">
              <ListChecks className="group-icon" />
              <VStack gap={1} className="row-title">
                <a href={'/task-sets/' + set.id} onClick={e => { e.preventDefault(); navigate('/task-sets/' + set.id); }}>{set.name}</a>
                <Text type="supporting">{set.problemIds.length} {set.problemIds.length === 1 ? 'task' : 'tasks'}{set.development ? ` · JavaScript · ${set.development.levels[0]} easy · ${set.development.levels[1]} medium · ${set.development.levels[2]} hard · ${set.development.multiTurn} multi-turn` : ''}</Text>
              </VStack>
              <HStack gap={1} wrap="wrap" vAlign="center">
                <Button label="Set up run" size="sm" icon={<Play size={14} />} isDisabled={!set.problemIds.length}
                  onClick={() => navigate('/run?taskSetId=' + set.id)} />
                <Button label={'Duplicate ' + set.name} isIconOnly icon={<Copy size={16} />} tooltip="Duplicate" size="sm" variant="ghost" onClick={async () => {
                  try {
                    const copy = await apiSend('/api/task-sets/' + set.id + '/duplicate', 'POST');
                    navigate('/task-sets/' + copy.id);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  }
                }} />
                <Button label={'Delete ' + set.name} isIconOnly tooltip="Delete" icon={<Trash2 size={16} />}
                  size="sm" variant="ghost" onClick={() => setDeleting(set)} />
              </HStack>
            </HStack>
          ))}
        </VStack>
      ) : !sets.error && <EmptyNotice title="No task sets yet" description="Choose tasks from the corpus or generate a set by difficulty and topic." />}

      <ConfirmDialog isDestructive
        isOpen={Boolean(deleting)}
        title="Delete the task set?"
        body={`«${deleting?.name ?? ''}» is deleted. Old jobs still show the task text they used.`}
        confirmLabel="Delete set"
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          const target = deleting;
          setDeleting(null);
          if (target) void apiSend(`/api/task-sets/${target.id}`, 'DELETE').then(() => sets.reload())
            .catch((err) => setError(err instanceof Error ? err.message : String(err)));
        }}
      />
    </VStack>
  );
}

type Coverage = { topic: string; difficulty: string; problemIds: string[] };

function TopicPreview({ coverage, titles, count }: {
  coverage: Coverage[]; titles: Record<string, string>; count: number;
}) {
  const gaps = coverage.filter(row => row.problemIds.length < count);
  const levels = [...new Set(coverage.map(row => row.difficulty))];
  return <>
    {gaps.length > 0 && <details>
      <summary>Missing tasks in {gaps.length} topic and difficulty combinations</summary>
      <VStack gap={2} padding={2}>
        {levels.map(level => {
          const missing = gaps.filter(row => row.difficulty === level);
          return missing.length ? <Text key={level} type="supporting">
            <strong>{level} </strong>
            {missing.map(row => row.topic + ' (' + row.problemIds.length + '/' + count + ')').join(' · ')}
          </Text> : null;
        })}
      </VStack>
    </details>}
    <details>
      <summary>Review tasks by topic</summary>
      <VStack gap={2} padding={2}>
        {coverage.filter(row => row.problemIds.length).map(row =>
          <VStack key={row.topic + row.difficulty} gap={1}>
            <Text weight="medium">{row.topic} · {row.difficulty}</Text>
            <Text type="supporting">{row.problemIds.map(id => titles[id]).join(' · ')}</Text>
          </VStack>)}
      </VStack>
    </details>
  </>;
}

export function TaskSetCreatePage({ navigate }: { navigate: (p: string) => void }) {
  const facets = usePolling<any>(() => apiGet('/api/corpus/facets'), 0, true);
  const taskSetDraft = loadDraft<any>('draft-taskset-new');
  const [mode, setMode] = useState(taskSetDraft?.mode ?? 'generate');
  const [newName, setNewName] = useState(taskSetDraft?.newName ?? '');
  const [picked, setPicked] = useState<string[]>(taskSetDraft?.picked ?? []);
  const [error, setError] = useState<string | null>(null);
  const [perTopic, setPerTopic] = useState<boolean>(taskSetDraft?.perTopic ?? false);
  const [perDifficulty, setPerDifficulty] = useState<boolean>(taskSetDraft?.perDifficulty ?? false);
  const [generating, setGenerating] = useState(false);
  const [genCount, setGenCount] = useState<string | null>(taskSetDraft?.genCount ?? null);
  const count = genCount ?? (perTopic ? '1' : '5');
  const [genDifficulty, setGenDifficulty] = useState(taskSetDraft?.genDifficulty ?? '');
  const [genTopic, setGenTopic] = useState(taskSetDraft?.genTopic ?? '');
  const [draft, setDraft] = useState<any>(taskSetDraft?.draft ?? null);
  const [draftName, setDraftName] = useState(taskSetDraft?.draftName ?? '');
  const [titles, setTitles] = useState<Record<string, string>>({});

  useEffect(() => {
    persistDraft('draft-taskset-new', { mode, newName, picked, perTopic, perDifficulty, genCount, genDifficulty, genTopic, draft, draftName });
  }, [mode, newName, picked, perTopic, perDifficulty, genCount, genDifficulty, genTopic, draft, draftName]);

  useEffect(() => {
    const ids = [...new Set([...picked, ...(draft?.coverage ? [] : draft?.problemIds ?? [])])].filter((id) => !(id in titles));
    if (ids.length === 0) return;
    let cancelled = false;
    Promise.all(ids.map(async (id) => {
      try { const p = await apiGet<any>(`/api/corpus/problems/${id}`); return [id, p?.title ?? null] as const; }
      catch { return [id, null] as const; }
    })).then((pairs) => {
      if (cancelled) return;
      setTitles((prev) => {
        const next = { ...prev };
        for (const [id, title] of pairs) next[id] = title ?? id;
        return next;
      });
    });
    return () => { cancelled = true; };
  }, [picked, draft, titles]);

  const withTitle = (id: string, i: number) => `#${i + 1} ${titles[id] ?? id}`;

  const create = async () => {
    setError(null);
    try {
      const created = await apiSend<any>('/api/task-sets', 'POST', { name: newName, problemIds: picked });
      clearDraft('draft-taskset-new');
      navigate(`/task-sets/${created.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const topicCount = facets.data?.topics.length ?? 0;
  const requested = Number(count) * (perTopic ? topicCount * (genDifficulty ? 1 : 3) : 1);
  const valid = Number.isSafeInteger(requested) && requested > 0;
  const resetPreview = () => { setDraft(null); setError(null); };

  const generate = async () => {
    setGenerating(true);
    setError(null);
    try {
      const data = await apiSend<any>('/api/task-sets/generate', 'POST', {
        count: Number(count), difficulty: genDifficulty, topic: perTopic ? '' : genTopic, perTopic,
        balanced: perDifficulty && !genDifficulty,
      });
      setDraft(data);

    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally { setGenerating(false); }
  };

  const saveDraft = async () => {
    setError(null);
    try {
      const created = await apiSend<any>('/api/task-sets', 'POST', { name: draftName, problemIds: draft.problemIds });
      clearDraft('draft-taskset-new');
      navigate(`/task-sets/${created.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <SetupForm>
      <Breadcrumb items={[{ label: 'Task sets', path: '/task-sets' }, { label: 'New task set' }]} navigate={navigate} />
      <PageHeader title="New task set" />
      <TabList value={mode} onChange={setMode} hasDivider>
        <Tab value="search" label="Choose tasks" />
        <Tab value="generate" label="Generate by criteria" />
      </TabList>
      <ErrorBanner error={error ?? facets.error} />

      {mode === 'search' ? <FormPanel>
          <TextInput label="Name of the new set" value={newName} onChange={setNewName} isRequired />
          <Text type="supporting">Selected tasks: {picked.length}</Text>
          <ProblemSearch exclude={picked} onAdd={(id) => setPicked((p) => [...p, id])} />
          {picked.length > 0 ? (
            <VStack gap={1}>
              {picked.map((id, i) => <HStack key={id} hAlign="between" vAlign="center" gap={2}>
                <Text>{withTitle(id, i)}</Text>
                <Button label="Remove" size="sm" variant="ghost" onClick={() => setPicked(picked.filter(task => task !== id))} />
              </HStack>)}
            </VStack>
          ) : null}
          <HStack gap={2}>
            <Button label="Create task set" variant="primary" isDisabled={!newName.trim() || picked.length === 0} onClick={() => void create()} />
            <Button label="Cancel" variant="ghost" onClick={() => navigate('/task-sets')} />
          </HStack>
      </FormPanel> : <FormPanel>
          <CheckboxInput label="Sample every topic" value={perTopic} isDisabled={generating}
            onChange={checked => { resetPreview(); setPerTopic(checked); }} />
          <CheckboxInput label="Sample every difficulty" value={perDifficulty} isDisabled={generating || perTopic || Boolean(genDifficulty)}
            onChange={checked => { resetPreview(); setPerDifficulty(checked); }} />
          <HStack gap={3} wrap="wrap" vAlign="end">
            <TextInput label={perTopic ? 'Number of tasks per topic and difficulty' : 'Number of tasks'} value={count}
              isDisabled={generating} onChange={v => { resetPreview(); setGenCount(v.replace(/[^0-9]/g, '')); }} />
            <NativeSelect label="Difficulty" value={genDifficulty} disabled={generating}
              onChange={value => { resetPreview(); setGenDifficulty(value); }}>
              <option value="">All</option>
              {(perTopic ? ['Easy', 'Medium', 'Hard'] : facets.data?.difficulties ?? []).map((d: string) => <option key={d} value={d}>{d}</option>)}
            </NativeSelect>
            {!perTopic && <NativeSelect label="Topic" value={genTopic} disabled={generating}
              onChange={value => { resetPreview(); setGenTopic(value); }}>
              <option value="">All topics</option>
              {(facets.data?.topics ?? []).map((t: string) => <option key={t} value={t}>{t}</option>)}
            </NativeSelect>}
            <Button label={draft ? 'Regenerate' : 'Generate draft'} variant="secondary" isDisabled={!valid || generating}
              onClick={() => void generate()} />
          </HStack>
          {perTopic && valid && <Text type="supporting">
            {topicCount} topics × {count} {genDifficulty || 'each of Easy, Medium and Hard'} · Up to {requested} unique tasks
          </Text>}
          {!perTopic && perDifficulty && !genDifficulty && valid && <Text type="supporting">
            Balanced across Easy, Medium and Hard · {count} tasks
          </Text>}
          {draft ? (
            <VStack gap={3}>
              {draft.coverage ? <>
                <Text weight="semibold">{draft.problemIds.length} of {draft.requested} tasks selected</Text>
                <TopicPreview coverage={draft.coverage} titles={draft.titles} count={Number(count)} />
              </> : <>
                {!draft.satisfied && <Banner status="warning" title="Fewer tasks than requested"
                  description={`Only ${draft.matched} of ${draft.requested} tasks match the filters.`} />}
                {draft.difficultyCounts && <Text type="supporting">
                  {Object.entries(draft.difficultyCounts).map(([d, n]) => `${d} ${n}`).join(' · ')}
                </Text>}
                <Text type="body">Draft: {draft.problemIds.map((id: string, i: number) => withTitle(id, i)).join(' · ')}</Text>
              </>}
              <HStack gap={2} wrap="wrap" vAlign="end">
                <TextInput label="Name of generated set" value={draftName} onChange={setDraftName} />
                <Button label="Save generated set" variant="primary" isDisabled={generating || !draftName.trim() || draft.problemIds.length === 0}
                  onClick={() => void saveDraft()} />
              </HStack>
            </VStack>
          ) : null}
      </FormPanel>}
    </SetupForm>
  );
}
