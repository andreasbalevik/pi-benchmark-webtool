import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { AppShell } from '@astryxdesign/core/AppShell';
import { Button } from '@astryxdesign/core/Button';
import { SideNav, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav';
import { ChartNoAxesColumn, CircleHelp, Layers3, ListChecks, Menu, Pi, Play, Radio, SlidersHorizontal, X } from 'lucide-react';
import { VStack } from '@astryxdesign/core/VStack';
import { HStack } from '@astryxdesign/core/HStack';
import { EmptyNotice, HelpDialog, usePolling } from './components';
import { apiGet } from './api';
import JobsPage from './pages/JobsPage';
import JobDetailPage from './pages/JobDetailPage';
import ExecutionDetailPage from './pages/ExecutionDetailPage';
import { JobResultsPage } from './pages/ResultsPage';
import { GroupResultsPage, ResultsList } from './pages/Dashboard';
import RunSetupPage from './pages/RunSetupPage';
import TaskSetsPage, { TaskSetCreatePage } from './pages/TaskSetsPage';
import TaskSetEditorPage from './pages/TaskSetEditorPage';
import ConfigurationsPage from './pages/ConfigurationsPage';
import { GroupFormPage, PresetFormPage } from './pages/ConfigurationForms';

const SECTIONS = [
  { title: 'Benchmarks', items: [
    { label: 'Run', path: '/jobs', icon: Radio },
    { label: 'Results', path: '/results', icon: ChartNoAxesColumn },
  ] },
  { title: 'Setup', items: [
    { label: 'Task sets', path: '/task-sets', icon: ListChecks },
    { label: 'Configurations', path: '/configurations', icon: SlidersHorizontal },
    { label: 'Groups', path: '/configurations/groups', icon: Layers3 },
  ] },
];
const SHORTCUT_PATHS = ['/jobs', '/run', '/task-sets', '/configurations', '/results', '/jobs/history', '/configurations/groups'];
// Same variants as JobStatusBadge, so the Run icon pulses in the colour
// of the job status it reflects (info while running, warning/error when
// the latest finished job did not complete cleanly, success when it did).
const RUN_STATUS_VARIANT: Record<string, string> = {
  waiting: 'neutral', running: 'info', cancelling: 'warning',
  completed: 'success', partly_completed: 'warning', cancelled: 'error', interrupted: 'warning',
};

function routeFor(rawPath: string) {
  const [pathname, query = ''] = rawPath.split('?');
  const params = new URLSearchParams(query);
  if (pathname === '/' || pathname === '') return { name: 'results' as const };
  if (pathname === '/jobs') return { name: 'jobs-active' as const };
  if (pathname === '/jobs/history') return { name: 'jobs-history' as const };
  if (pathname === '/jobs/archive') return { name: 'jobs-archive' as const };
  const jobMatch = pathname.match(/^\/jobs\/([^/]+)$/);
  if (jobMatch) return { name: 'job' as const, id: jobMatch[1] };
  const execMatch = pathname.match(/^\/executions\/([^/]+)$/);
  if (execMatch) return { name: 'execution' as const, id: execMatch[1] };
  if (pathname === '/results') return { name: 'results' as const };
  if (pathname === '/results/tasks') return { name: 'results-tasks' as const };
  const jobResultMatch = pathname.match(/^\/results\/job\/([^/]+)$/);
  if (jobResultMatch) return { name: 'jobresult' as const, id: jobResultMatch[1] };
  const configGroupMatch = pathname.match(/^\/results\/config-group\/([^/]+)$/);
  if (configGroupMatch) return { name: 'configgroup' as const, id: configGroupMatch[1] };
  if (pathname === '/run') return { name: 'run' as const };
  if (pathname === '/task-sets') return { name: 'tasksets' as const };
  if (pathname === '/task-sets/new') return { name: 'taskset-new' as const };
  const setMatch = pathname.match(/^\/task-sets\/([^/]+)$/);
  if (setMatch) return { name: 'taskset' as const, id: setMatch[1] };
  if (pathname === '/configurations') return { name: 'configurations' as const };
  if (pathname === '/configurations/groups') return { name: 'groups' as const };
  if (pathname === '/configurations/groups/new') return { name: 'group-new' as const };
  const groupEditMatch = pathname.match(/^\/configurations\/groups\/([^/]+)\/edit$/);
  if (groupEditMatch) return { name: 'group-edit' as const, id: groupEditMatch[1] };
  if (pathname === '/configurations/presets/new') return { name: 'preset-new' as const, groupId: params.get('groupId') ?? '' };
  const presetEditMatch = pathname.match(/^\/configurations\/presets\/([^/]+)\/edit$/);
  if (presetEditMatch) return { name: 'preset-edit' as const, id: presetEditMatch[1] };
  return { name: 'notfound' as const };
}

export default function App() {
  const [path, setPath] = useState(() => window.location.pathname + window.location.search);
  const [isMobile, setIsMobile] = useState(() => window.matchMedia('(max-width: 56rem)').matches);
  const [menuOpen, setMenuOpen] = useState(false);

  const navigate = useCallback((next: string) => {
    if (next !== window.location.pathname + window.location.search) window.history.pushState({}, '', next);
    setPath(next);
    setMenuOpen(false);
    window.scrollTo(0, 0);
  }, []);

  useEffect(() => {
    const query = window.matchMedia('(max-width: 56rem)');
    const onChange = () => setIsMobile(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname + window.location.search);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const [helpOpen, setHelpOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      const index = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7'].indexOf(e.code);
      const targetPath = SHORTCUT_PATHS[index];
      if (targetPath) {
        e.preventDefault();
        navigate(targetPath);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate]);

  const route = routeFor(path);
  const pathname = path.split('?')[0] === '/' ? '/results' : path.split('?')[0];
  const params = new URLSearchParams(path.split('?')[1]);
  const isActive = (target: string) => target === '/configurations' ? pathname === target || pathname.startsWith('/configurations/presets/') : target === pathname
    || (target === '/jobs' && (pathname.startsWith('/executions/') || pathname.startsWith('/jobs/')))
    || (target !== '/jobs' && pathname.startsWith(target + '/'));

  // Run nav icon state: current job status if any job is active, else the
  // status of the most recently finished job. Completed stays static;
  // every other status pulses.
  const { data: jobStates } = usePolling<any>(async () => {
    const [active, finished] = await Promise.all([
      apiGet('/api/jobs?state=active&limit=20'),
      apiGet('/api/jobs?state=finished&limit=5'),
    ]);
    return { active: active.items ?? [], finished: finished.items ?? [] };
  }, 5000, true);
  const activeJobs = jobStates?.active ?? [];
  const latestFinished = [...(jobStates?.finished ?? [])]
    .sort((a: any, b: any) => String(b.endedAt ?? b.createdAt).localeCompare(String(a.endedAt ?? a.createdAt)))[0];
  const runStatus = activeJobs.find((j: any) => j.status === 'cancelling')?.status
    ?? activeJobs.find((j: any) => j.status === 'running')?.status
    ?? activeJobs.find((j: any) => j.status === 'waiting')?.status
    ?? (latestFinished && RUN_STATUS_VARIANT[latestFinished.status] ? latestFinished.status : null);

  let page: ReactNode;
  switch (route.name) {
    case 'jobs-active': page = <JobsPage mode="active" navigate={navigate} />; break;
    case 'jobs-history': page = <JobsPage mode="history" navigate={navigate} />; break;
    case 'jobs-archive': page = <JobsPage mode="archive" navigate={navigate} />; break;
    case 'job': page = <JobDetailPage jobId={route.id} navigate={navigate} />; break;
    case 'execution': page = <ExecutionDetailPage executionId={route.id} navigate={navigate} />; break;
    case 'results': page = <ResultsList tab={params.has('archived') ? 'archive' : 'groups'} navigate={navigate} />; break;
    case 'results-tasks': page = <ResultsList tab="tasks" navigate={navigate} />; break;
    case 'jobresult': page = <JobResultsPage jobId={route.id} navigate={navigate} />; break;
    case 'configgroup': page = <GroupResultsPage groupKey={route.id} setKey={params.get('set')} presetId={params.get('config')} difficulty={params.get('difficulty')} navigate={navigate} />; break;
    case 'run': page = <RunSetupPage params={params} navigate={navigate} />; break;
    case 'tasksets': page = <TaskSetsPage navigate={navigate} />; break;
    case 'taskset-new': page = <TaskSetCreatePage navigate={navigate} />; break;
    case 'taskset': page = <TaskSetEditorPage setId={route.id} navigate={navigate} />; break;
    case 'groups':
    case 'configurations': page = <ConfigurationsPage groups={route.name === 'groups'} navigate={navigate} />; break;
    case 'group-new': page = <GroupFormPage groupId={null} navigate={navigate} />; break;
    case 'group-edit': page = <GroupFormPage groupId={route.id} navigate={navigate} />; break;
    case 'preset-new': page = <PresetFormPage presetId={null} initialGroupId={route.groupId} navigate={navigate} />; break;
    case 'preset-edit': page = <PresetFormPage presetId={route.id} initialGroupId="" navigate={navigate} />; break;
    default: page = (
      <EmptyNotice
        title="Page not found"
        description="This address does not match any section. Go to Results and navigate from there."
        actionLabel="Go to Results"
        onAction={() => navigate('/results')}
      />
    );
  }

  const brand = (
    <a href="/results" className="brand" onClick={e => { e.preventDefault(); navigate('/results'); }}>
      <Pi strokeWidth={2.8} aria-hidden="true" /> Pi Benchmark
    </a>
  );
  const navigation = SECTIONS.map(section => (
    <SideNavSection title={section.title} key={section.title}>
      {section.items.map(({ path, label, icon: Glyph }) => (
        <SideNavItem key={path} label={label} href={path} size="lg" isSelected={isActive(path)}
          icon={path === '/jobs' && runStatus ? (
            <span className={`run-status-icon run-status-${RUN_STATUS_VARIANT[runStatus]}${runStatus !== 'completed' ? ' run-status-pulse' : ''}`}><Glyph /></span>
          ) : <Glyph />}
          onClick={e => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            navigate(path);
          }} />
      ))}
    </SideNavSection>
  ));
  const help = <SideNavItem icon={<CircleHelp />} label="Help & shortcuts"
    onClick={() => { setMenuOpen(false); setHelpOpen(true); }} />;
  const start = <Button label="New run" icon={<Play size={16} />} variant="primary" width="100%"
    isDisabled={route.name === 'run'} onClick={() => navigate('/run')} />;

  return (
    <>
      <AppShell height="auto" variant="surface"
        sideNav={isMobile ? undefined : (
          <SideNav header={brand} topContent={<VStack paddingInline={2} paddingBlockEnd={4}>{start}</VStack>} footer={help}>
            {navigation}
          </SideNav>
        )}
        topNav={isMobile ? (
          <VStack className="compact-nav">
            <HStack gap={3} padding={3} vAlign="center" hAlign="between">
              {brand}
              <HStack gap={2} vAlign="center">
                {start}
                <Button label={menuOpen ? 'Close menu' : 'Menu'} isIconOnly icon={menuOpen ? <X /> : <Menu />}
                  variant="ghost" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)} />
              </HStack>
            </HStack>
            {menuOpen && <VStack as="nav" padding={3}>{navigation}{help}</VStack>}
          </VStack>
        ) : undefined}>
        <VStack key={route.name === 'run' ? path : pathname} width="100%" maxWidth={1320} className="workspace">
          {page}
        </VStack>
      </AppShell>
      <HelpDialog isOpen={helpOpen} onClose={() => setHelpOpen(false)} />
    </>
  );
}
