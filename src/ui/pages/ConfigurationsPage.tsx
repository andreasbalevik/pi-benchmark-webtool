import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { Layers3, Pencil, Play, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { apiGet, apiSend } from '../api';
import { ConfirmDialog, EmptyNotice, ErrorBanner, Loading, PageHeader, usePolling } from '../components';

export type Definition = {
  id: string; name: string; packages: { source: string }[]; skillPaths: string[]; extensionPaths: string[];
  noExtensions: boolean; noBuiltinTools: boolean; includeContextFiles: boolean; globalInstructionsUrl: string;
};
export type Group = {
  id: string; name: string; description: string; provider: string; modelId: string;
  members: (Definition & { libraryId: string | null })[];
};

type Props = { navigate: (p: string) => void; groups: boolean };
export default function ConfigurationsPage({ navigate, groups }: Props) {
  const { data, error, loading, reload } = usePolling(async () => {
    const [library, models] = await Promise.all([
      apiGet<{ items: Definition[] }>('/api/configurations'),
      apiGet<{ items: Group[] }>('/api/configuration-groups'),
    ]);
    return { library: library.items, groups: models.items };
  }, 0);
  const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const base = groups ? '/configurations/groups' : '/configurations/presets';
  const noun = groups ? 'group' : 'configuration';
  const remove = async () => {
    if (!deleting) return;
    setDeleting(null);
    setFailure(null);
    try {
      await apiSend((groups ? '/api/configuration-groups/' : '/api/configurations/') + deleting.id, 'DELETE');
      reload();
    } catch (err) { setFailure(String(err)); }
  };

  if (loading) return <Loading />;
  const rows = groups ? data?.groups : data?.library;
  return (
    <VStack gap={5}>
      <HStack gap={3} wrap="wrap" vAlign="center" hAlign="between">
        <PageHeader title={groups ? 'Configuration groups' : 'Configurations'}
          description={groups ? 'Choose a model and link saved configurations.' : 'Reusable extensions and skills for any group.'} />
        <Button label={'New ' + noun} icon={<Plus size={16} />} variant="primary" onClick={() => navigate(base + '/new')} />
      </HStack>
      <ErrorBanner error={failure ?? error} onRetry={reload} />
      {data && !rows?.length && <EmptyNotice title={'No ' + noun + 's yet'}
        description={groups ? 'New groups include plain Pi as a reference.' : 'Save your first configuration to use it in a group.'} />}
      {!!rows?.length && <VStack className="panel">
        {rows.map((item: Group | Definition) => {
          const path = base + '/' + item.id + '/edit';
          const linked = data?.groups.filter(g => g.members.some(m => m.libraryId === item.id)) ?? [];
          const isGroup = 'members' in item;
          const Glyph = isGroup ? Layers3 : SlidersHorizontal;
          const sources = !isGroup ? [...item.packages.map(p => p.source), ...item.extensionPaths, ...item.skillPaths] : [];
          return (
            <HStack key={item.id} gap={3} className="manage-row" wrap="wrap" vAlign="center">
              <Glyph className="group-icon" />
              <VStack className="row-title" gap={1}>
                <a href={path} onClick={e => { e.preventDefault(); navigate(path); }}>{item.name}</a>
                <Text type="supporting">{isGroup
                  ? [item.modelId, ...item.members.map(m => m.name)].filter(Boolean).join(' · ')
                  : (sources.map(s => s.replace(/^https:\/\/github.com\//, '')).join(' · ') || 'No extensions or skills')}</Text>
                {!isGroup && <Text type="supporting">{linked.length ? 'Used in ' : 'Available to link'}
                  {linked.map((group, index) => {
                    const href = '/configurations/groups/' + group.id + '/edit';
                    return <a className="group-link" key={group.id} href={href}
                      onClick={e => { e.preventDefault(); navigate(href); }}>{index > 0 ? ', ' : ''}{group.name}</a>;
                  })}</Text>}
              </VStack>
              <HStack gap={1} vAlign="center">
                {isGroup && <Button label="Set up run" size="sm" icon={<Play size={14} />} onClick={() => navigate('/run?groupId=' + item.id)} />}
                <Button label={'Edit ' + item.name} isIconOnly tooltip={'Edit ' + noun} icon={<Pencil size={16} />}
                  size="sm" variant="ghost" onClick={() => navigate(path)} />
                <Button label={'Delete ' + item.name} isIconOnly tooltip={linked.length ? 'Unlink from groups first' : 'Delete ' + noun}
                  isDisabled={linked.length > 0} icon={<Trash2 size={16} />} size="sm" variant="ghost" onClick={() => setDeleting(item)} />
              </HStack>
            </HStack>
          );
        })}
      </VStack>}
      <ConfirmDialog isOpen={Boolean(deleting)} title={'Delete ' + noun + '?'}
        body={groups ? 'Runs for “' + deleting?.name + '” will be archived. The configurations stay in your library.'
          : '“' + deleting?.name + '” will be removed from your library. Saved runs keep their snapshots.'}
        confirmLabel={'Delete ' + noun} onCancel={() => setDeleting(null)} onConfirm={remove} />
    </VStack>
  );
}
