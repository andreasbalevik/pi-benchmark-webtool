import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { Plus, X } from 'lucide-react';
import { apiGet, apiSend } from '../api';
import { Breadcrumb, ErrorBanner, Loading, NativeSelect, PageHeader, clearDraft, loadDraft, saveDraft, usePolling } from '../components';
import type { Definition, Group } from './ConfigurationsPage';

type Navigate = (path: string) => void;
type Model = { name: string; id: string; provider: string };
type GroupDraft = { name: string; description: string; modelId: string; provider: string; libraryIds: string[] };
const groupList = '/configurations/groups';
const getLibrary = () => apiGet<{ items: Definition[] }>('/api/configurations');

export function GroupFormPage({ groupId, navigate }: { groupId: string | null; navigate: Navigate }) {
  const key = 'group-form-' + (groupId ?? 'new');
  const added = new URLSearchParams(location.search).get('added');
  const [form, setForm] = useState<GroupDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const models = usePolling(() => apiGet<{ items: Model[] }>('/api/models'), 0);
  const { data, loading, error: loadError, reload } = usePolling(async () => {
    const [groups, library] = await Promise.all([apiGet<{ items: Group[] }>('/api/configuration-groups'), getLibrary()]);
    const current = groups.items.find(g => g.id === groupId);
    if (groupId && !current) throw new Error('Group not found.');
    return { current, library: library.items };
  }, 0);

  useEffect(() => {
    if (!data || form || models.loading) return;
    const g = data.current;
    const first = models.data?.items[0];
    const draft = loadDraft<GroupDraft>(key) ?? {
      name: g?.name ?? '', description: g?.description ?? '', provider: g?.provider || first?.provider || '',
      modelId: g?.modelId || first?.id || '', libraryIds: g?.members.flatMap(m => m.libraryId ? [m.libraryId] : []) ?? [],
    };
    if (added && !draft.libraryIds.includes(added)) draft.libraryIds.push(added);
    setForm(draft);
  }, [data, form, models.loading, models.data, added, key]);

  if (loadError) return <ErrorBanner error={loadError} onRetry={reload} />;
  if (loading || !form || !data) return <Loading />;
  const change = (values: Partial<GroupDraft>) => {
    const next = { ...form, ...values };
    setForm(next);
    saveDraft(key, next);
  };
  const finish = () => { clearDraft(key); navigate(groupList); };
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await apiSend('/api/configuration-groups' + (groupId ? '/' + groupId : ''), groupId ? 'PATCH' : 'POST', form);
      finish();
    } catch (err) { setError(String(err)); setSaving(false); }
  };
  const modelsList = models.data?.items ?? [];
  const model = modelsList.findIndex(m => m.provider === form.provider && m.id === form.modelId);
  const title = groupId ? 'Edit group' : 'New group';
  const options = data.library.filter(d => !form.libraryIds.includes(d.id));
  const reference = !groupId || data.current?.members.some(m => !m.libraryId);

  return (
    <VStack maxWidth={720} gap={5}>
      <Breadcrumb items={[{ label: 'Groups', path: groupList }, { label: title }]} navigate={navigate} />
      <PageHeader title={title} />
      <VStack gap={4} className="panel" padding={5}>
        <TextInput label="Group name" value={form.name} onChange={name => change({ name })} />
        {modelsList.length ? (
          <NativeSelect label="Model" value={String(model)} onChange={index => {
            const m = modelsList[Number(index)];
            change({ modelId: m.id, provider: m.provider });
          }}>
            {model < 0 && <option value="-1" disabled>{form.modelId || 'Choose a model'} · unavailable</option>}
            {modelsList.map((m, i) => <option value={i} key={i}>{m.provider} · {m.name || m.id}</option>)}
          </NativeSelect>
        ) : (
          <>
            <ErrorBanner error={models.error} onRetry={models.reload} />
            <TextInput label="Provider" value={form.provider} onChange={provider => change({ provider })} />
            <TextInput label="Model ID" value={form.modelId} onChange={modelId => change({ modelId })} />
          </>
        )}
        <details open={Boolean(data.current?.description)}>
          <summary>Description (optional)</summary>
          <TextInput label="Description" value={form.description} onChange={description => change({ description })} />
        </details>
        <VStack gap={2}>
          <Heading level={2}>Configurations</Heading>
          {reference && <Text type="supporting">Plain Pi runs first as the reference.</Text>}
          {form.libraryIds.map(id => {
            const name = data.library.find(d => d.id === id)?.name ?? 'Missing configuration';
            return <HStack className="linked-config" key={id} vAlign="center" hAlign="between">
              {name}
              <Button label={'Unlink ' + name} tooltip="Unlink" icon={<X size={16} />} isIconOnly variant="ghost" size="sm"
                onClick={() => change({ libraryIds: form.libraryIds.filter(other => other !== id) })} />
            </HStack>;
          })}
          {!!options.length && <NativeSelect label="Add from library" value="" onChange={id => {
            if (id) change({ libraryIds: [...form.libraryIds, id] });
          }}>
            <option value="">Choose a configuration…</option>
            {options.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
          </NativeSelect>}
          <HStack>
            <Button label="New configuration" variant="ghost" icon={<Plus size={15} />} size="sm" onClick={() => {
              saveDraft(key, form);
              navigate('/configurations/presets/new?groupId=' + (groupId ?? 'new'));
            }} />
          </HStack>
        </VStack>
        <ErrorBanner error={error} />
        <HStack gap={2}>
          <Button label="Save group" variant="primary" isLoading={saving} isDisabled={!form.name.trim() || !form.modelId.trim() || !form.provider.trim()} onClick={save} />
          <Button label="Cancel" variant="ghost" onClick={finish} />
        </HStack>
      </VStack>
    </VStack>
  );
}

function Sources({ label, paths, placeholder, change }: {
  label: string; paths: string[]; placeholder: string; change: (paths: string[]) => void;
}) {
  const entries = paths.length ? paths : [''];
  return <VStack gap={2}>
    {entries.map((entry, index) => (
      <HStack key={index} gap={1} vAlign="end">
        <TextInput width="100%" label={label + (index ? ' ' + (index + 1) : '')} value={entry} placeholder={placeholder}
          onChange={value => change(entries.map((v, i) => i === index ? value : v))} />
        {entries.length > 1 && <Button label={'Remove ' + label + ' ' + (index + 1)} isIconOnly icon={<X size={16} />}
          variant="ghost" onClick={() => change(entries.filter((_, i) => i !== index))} />}
      </HStack>
    ))}
    {entries.at(-1)?.trim() && <HStack><Button label={'Add another ' + label.toLowerCase()} size="sm" variant="ghost"
      icon={<Plus size={14} />} onClick={() => change([...entries, ''])} /></HStack>}
  </VStack>;
}

function decoded(segment: string): string {
  try { return decodeURIComponent(segment); } catch { return segment; }
}
function skillNameFromPath(raw: string): string {
  const path = raw.trim().split(/[?#]/)[0].replace(/\/+$/, '');
  const inSkills = path.match(/\/skills\/([^/]+)/);
  if (inSkills) return decoded(inSkills[1]);
  const parts = path.split('/').filter(Boolean);
  let last = parts.at(-1) ?? '';
  if (/skill\.md$/i.test(last)) last = parts.at(-2) ?? '';
  return decoded(last.replace(/\.md$/i, ''));
}
function extensionNameFromSource(raw: string): string {
  let source = raw.trim().split(/[?#]/)[0].replace(/\/+$/, '').replace(/\.git$/i, '');
  if (source.includes('://')) {
    try { source = new URL(source).pathname; } catch { /* keep raw path */ }
  } else if (source.startsWith('git@') && source.includes(':')) {
    source = source.slice(source.indexOf(':') + 1);
  }
  const parts = source.split('/').filter(Boolean);
  return decoded((parts.at(-1) ?? '').replace(/\.git$/i, ''));
}
function deriveDefaultName(def: Definition): string {
  for (const path of def.skillPaths) {
    const name = skillNameFromPath(path);
    if (name) return 'Pi + ' + name;
  }
  for (const pkg of def.packages) {
    const name = extensionNameFromSource(pkg.source);
    if (name) return 'Pi + ' + name;
  }
  for (const path of def.extensionPaths) {
    const name = skillNameFromPath(path);
    if (name) return 'Pi + ' + name;
  }
  return '';
}

export function PresetFormPage({ presetId, initialGroupId, navigate }: {
  presetId: string | null; initialGroupId: string; navigate: Navigate;
}) {
  const { data, error: loadError, reload } = usePolling(getLibrary, 0);
  const [form, setForm] = useState<Definition | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [nameTouched, setNameTouched] = useState(false);
  const key = 'library-new';
  const back = initialGroupId ? groupList + (initialGroupId === 'new' ? '/new' : '/' + initialGroupId + '/edit') : '/configurations';
  useEffect(() => {
    if (!data || form) return;
    const draft = presetId ? undefined : loadDraft<Definition & { nameTouched?: boolean }>(key);
    const value = presetId ? data.items.find(d => d.id === presetId) : draft ?? {
      id: '', name: '', packages: [], skillPaths: [], extensionPaths: [], noExtensions: true, noBuiltinTools: false, includeContextFiles: false, globalInstructionsUrl: '',
    };
    if (value) {
      setForm(value);
      if (draft) setNameTouched(Boolean(draft.nameTouched));
    } else setError('Configuration not found.');
  }, [data, form, presetId]);
  if (loadError || (!form && error)) return <ErrorBanner error={loadError ?? error} onRetry={reload} />;
  if (!form) return <Loading />;
  const change = (patch: Partial<Definition>) => {
    const next = { ...form, ...patch };
    setForm(next);
    if (!presetId) saveDraft(key, { ...next, nameTouched });
  };
  const changeSources = (patch: Partial<Definition>) => {
    const next = { ...form, ...patch };
    if (!presetId && !nameTouched) next.name = deriveDefaultName(next);
    setForm(next);
    if (!presetId) saveDraft(key, { ...next, nameTouched });
  };
  const changeName = (name: string) => {
    const next = { ...form, name };
    setForm(next);
    setNameTouched(true);
    if (!presetId) saveDraft(key, { ...next, nameTouched: true });
  };
  const finish = (id?: string) => {
    if (!presetId) clearDraft(key);
    navigate(back + (initialGroupId && id ? '?added=' + id : ''));
  };
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const saved = await apiSend<Definition>('/api/configurations' + (presetId ? '/' + presetId : ''), presetId ? 'PUT' : 'POST', {
        ...form, name: form.name.trim(), packages: form.packages.map(p => p.source.trim()).filter(Boolean).map(source => ({ source })),
        skillPaths: form.skillPaths.map(s => s.trim()).filter(Boolean),
        extensionPaths: form.extensionPaths.map(s => s.trim()).filter(Boolean),
        globalInstructionsUrl: (form.globalInstructionsUrl ?? '').trim(),
      });
      finish(saved.id);
    } catch (err) { setError(String(err)); setSaving(false); }
  };
  const title = presetId ? 'Edit configuration' : 'New configuration';
  return (
    <VStack gap={5} maxWidth={720}>
      <Breadcrumb items={[{ label: initialGroupId ? 'Group' : 'Configurations', path: back }, { label: title }]} navigate={navigate} />
      <PageHeader title={title} description={presetId ? 'Changes apply to future runs in every linked group.' : 'Add GitHub links. Choose the model when you create a group.'} />
      <VStack gap={5} className="panel" padding={5}>
        <TextInput label="Name" placeholder="Configuration name" value={form.name} onChange={changeName} />
        <TextInput label="Global instructions" placeholder="https://github.com/owner/repo/blob/main/AGENTS.md"
          value={form.globalInstructionsUrl ?? ''}
          onChange={globalInstructionsUrl => change({ globalInstructionsUrl })}
          description="One instruction file (AGENTS.md, copilot-instructions.md, …) loaded into every run as system instructions. The resolved commit is frozen with the run, like skills." />
        <Sources label="Extension" paths={form.packages.map(p => p.source)} placeholder="https://github.com/owner/pi-package"
          change={paths => changeSources({ packages: paths.map(source => ({ source })) })} />
        <Sources label="Skill" paths={form.skillPaths} placeholder="https://github.com/owner/repo/blob/main/skills/name/SKILL.md"
          change={skillPaths => changeSources({ skillPaths })} />
        <Text type="supporting">Use trusted sources only. Extensions run locally. Each run saves the resolved Git commit and files.</Text>
        <details>
          <summary>Advanced settings</summary>
          <VStack gap={3} paddingBlockStart={3}>
            <Switch label="Disable auto-discovered extensions" value={form.noExtensions} onChange={noExtensions => change({ noExtensions })} />
            <Switch label="Disable built-in tools" value={form.noBuiltinTools} onChange={noBuiltinTools => change({ noBuiltinTools })} />
            <Switch label="Also load host context files (AGENTS.md discovery)" value={form.includeContextFiles} onChange={includeContextFiles => change({ includeContextFiles })} />
            <Sources label="Local extension" placeholder="Relative path" paths={form.extensionPaths} change={extensionPaths => changeSources({ extensionPaths })} />
            <Text type="supporting">The Skill field also accepts a local folder under BENCH_SKILLS_DIR.</Text>
          </VStack>
        </details>
        <ErrorBanner error={error} />
        <HStack gap={2} wrap="wrap">
          <Button label="Save configuration" variant="primary" isLoading={saving} isDisabled={!form.name.trim()} onClick={save} />
          <Button label="Cancel" variant="ghost" onClick={() => finish()} />
        </HStack>
      </VStack>
    </VStack>
  );
}
