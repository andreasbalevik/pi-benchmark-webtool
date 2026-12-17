import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { apiGet, apiSend } from '../api';
import { Breadcrumb, CodeBlock, ConfirmDialog, ErrorBanner, Loading, PageHeader, usePolling } from '../components';
import { ProblemSearch } from './TaskSetsPage';

export default function TaskSetEditorPage({ setId, navigate }: { setId: string; navigate: (p: string) => void }) {
  const loaded = usePolling<any>(() => apiGet(`/api/task-sets/${setId}`), 0, true);
  const [name, setName] = useState<string | null>(null);
  const [items, setItems] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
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
    setPreviewId(problemId);
    try {
      setPreview(await apiGet(`/api/corpus/problems/${problemId}`));
    } catch (err) {
      setPreview({ error: err instanceof Error ? err.message : String(err) });
    }
  };

  if (loaded.loading && !data) return <Loading />;
  if (!data) return <ErrorBanner error={loaded.error ?? 'Task set not found.'} onRetry={loaded.reload} />;

  return (
    <VStack gap={4}>
      <Breadcrumb items={[{ label: 'Task sets', path: '/task-sets' }, { label: currentName || 'Task sets' }]} navigate={navigate} />
      <PageHeader title={currentName || 'Task sets'} description={`${currentItems.length} tasks in order. Changes apply when you save.`} />
      <ErrorBanner error={error ?? loaded.error} onRetry={loaded.reload} />

      <Card>
        <VStack gap={3}>
          <Heading level={2}>Name and order</Heading>
          <TextInput label="Name" value={currentName} onChange={setName} />
          {!currentName.trim() ? <Text type="supporting">A name is required.</Text> : null}
          <ol className="plain-list">
            {currentItems.map((problemId, index) => {
              const title = titleById.get(problemId);
              return (
                <li key={problemId}>
                  <Text type="body">#{index + 1} · {title ?? problemId}</Text>{' '}
                  {title ? <Text type="supporting">({problemId})</Text> : null}{' '}
                  <Button label="Preview" variant="ghost" onClick={() => void showPreview(problemId)} />{' '}
                  <Button label="Up" variant="ghost" isDisabled={index === 0} onClick={() => move(index, -1)} />{' '}
                  <Button label="Down" variant="ghost" isDisabled={index === currentItems.length - 1} onClick={() => move(index, 1)} />{' '}
                  <Button label="Remove" variant="ghost" onClick={() => setItems(currentItems.filter((p) => p !== problemId))} />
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
        </VStack>
      </Card>

      <Card>
        <VStack gap={3}>
          <Heading level={2}>Add tasks</Heading>
          <ProblemSearch exclude={currentItems} onAdd={(id) => setItems([...currentItems, id])} />
        </VStack>
      </Card>

      {preview ? (
        <Card>
          <VStack gap={2}>
            <Heading level={2}>{preview.title ?? 'Preview'}</Heading>
            {preview.error ? <Text type="supporting">{preview.error}</Text> : <CodeBlock text={preview.text} />}
          </VStack>
        </Card>
      ) : null}

      <ConfirmDialog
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
    </VStack>
  );
}
