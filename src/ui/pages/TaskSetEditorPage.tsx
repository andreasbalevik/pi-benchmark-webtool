import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { apiGet, apiSend } from '../api';
import { Breadcrumb, CodeBlock, ConfirmDialog, ErrorBanner, Loading, PageHeader, SetupForm, FormPanel, usePolling } from '../components';
import { ProblemSearch } from './TaskSetsPage';

export default function TaskSetEditorPage({ setId, navigate }: { setId: string; navigate: (p: string) => void }) {
  const loaded = usePolling<any>(() => apiGet(`/api/task-sets/${setId}`), 0, true);
  const [name, setName] = useState<string | null>(null);
  const [items, setItems] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [preview, setPreview] = useState<any>(null);

  const data = loaded.data;
  const currentItems = items ?? data?.problemIds ?? [];
  const currentName = name ?? data?.name ?? '';
  const titleById = new Map<string, string>(((data?.problems ?? []) as any[]).map((p: any) => [p.problemId, p.title] as const).filter(([, t]: any) => t));

  const save = async () => {
    setError(null);
    try {
      await apiSend(`/api/task-sets/${setId}`, 'PATCH', { name: currentName, problemIds: currentItems });
      loaded.reload();
      setItems(null);
      setName(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const move = (index: number, delta: number) => {
    const next = [...currentItems];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setItems(next);
  };

  const showPreview = async (problemId: string) => {
    try {
      setPreview(await apiGet(`/api/corpus/problems/${problemId}`));
    } catch (err) {
      setPreview({ error: err instanceof Error ? err.message : String(err) });
    }
  };

  if (loaded.loading && !data) return <Loading />;
  if (!data) return <ErrorBanner error={loaded.error ?? 'Task set not found.'} onRetry={loaded.reload} />;

  return (
    <SetupForm>
      <Breadcrumb items={[{ label: 'Task sets', path: '/task-sets' }, { label: currentName || 'Task sets' }]} navigate={navigate} />
      <PageHeader title={currentName || 'Task sets'} description={`${currentItems.length} ${currentItems.length === 1 ? 'task' : 'tasks'} in order. Changes apply when you save.`} />
      <ErrorBanner error={error ?? loaded.error} onRetry={loaded.reload} />

      <FormPanel>
          <Heading level={2}>Name and order</Heading>
          <TextInput label="Name" value={currentName} onChange={setName} />
          {!currentName.trim() ? <Text type="supporting">A name is required.</Text> : null}
          <ol className="task-list">
            {currentItems.map((problemId, index) => {
              const title = titleById.get(problemId);
              const meta = data.problems?.find((p: any) => p.problemId === problemId);
              return (
                <li key={problemId}>
                  <HStack gap={2} wrap="wrap" vAlign="center">
                    <VStack gap={1} className="row-title">
                      <Text weight="medium">#{index + 1} · {title ?? problemId}</Text>
                      {title && <Text type="supporting">{meta?.category ? meta.category + ' · ' + meta.difficulty : '(' + problemId + ')'}</Text>}
                    </VStack>
                    <HStack gap={1} wrap="wrap">
                      <Button label="Preview" size="sm" variant="ghost" onClick={() => void showPreview(problemId)} />
                      <Button label="Up" size="sm" variant="ghost" isDisabled={index === 0} onClick={() => move(index, -1)} />
                      <Button label="Down" size="sm" variant="ghost" isDisabled={index === currentItems.length - 1} onClick={() => move(index, 1)} />
                      <Button label="Remove" size="sm" variant="ghost" onClick={() => setItems(currentItems.filter((p) => p !== problemId))} />
                    </HStack>
                  </HStack>
                </li>
              );
            })}
          </ol>
          {currentItems.length === 0 ? <Text type="supporting">The set is empty. A run from an empty set is rejected.</Text> : null}
          <HStack gap={2} wrap="wrap">
            <Button label="Set up run" isDisabled={items !== null || name !== null || !currentItems.length} onClick={() => navigate('/run?taskSetId=' + setId)} />
            <Button label="Save changes" variant="primary" isDisabled={!currentName.trim()} onClick={() => void save()} />
            <Button label="Duplicate" variant="secondary" onClick={async () => {
              const copy = await apiSend<any>(`/api/task-sets/${setId}/duplicate`, 'POST');
              navigate(`/task-sets/${copy.id}`);
            }} />
            <Button label="Delete set" variant="destructive" onClick={() => setDeleting(true)} />
          </HStack>
      </FormPanel>

      <FormPanel>
          <Heading level={2}>Add tasks</Heading>
          <ProblemSearch exclude={currentItems} onAdd={(id) => setItems([...currentItems, id])} />
      </FormPanel>

      {preview ? (
        <FormPanel>
            <Heading level={2}>{preview.title ?? 'Preview'}</Heading>
            {preview.category && <Text type="supporting">{preview.category} · {preview.difficulty} · {(preview.followUps?.length ?? 0) + 1} prompt(s)</Text>}
            {preview.error ? <ErrorBanner error={preview.error} /> : <CodeBlock text={preview.text} />}
            {preview.followUps?.map((prompt: string, i: number) => <details key={i}>
              <summary>Prompt {i+2}</summary><CodeBlock text={prompt} />
            </details>)}
            {Object.entries(preview.workspace ?? {}).map(([file, content]) => <details key={file}>
              <summary>{file}</summary><CodeBlock text={String(content)} />
            </details>)}
        </FormPanel>
      ) : null}

      <ConfirmDialog isDestructive
        isOpen={deleting}
        title="Delete the task set?"
        body="The set is deleted. Old jobs still show the task text they used."
        confirmLabel="Delete set"
        onCancel={() => setDeleting(false)}
        onConfirm={() => {
          setDeleting(false);
          void apiSend(`/api/task-sets/${setId}`, 'DELETE')
            .then(() => navigate('/task-sets'))
            .catch((err) => setError(err instanceof Error ? err.message : String(err)));
        }}
      />
    </SetupForm>
  );
}
