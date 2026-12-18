import { useEffect, useState, type ReactNode } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Link } from '@astryxdesign/core/Link';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';

export function Breadcrumb({ items, navigate }: {
  items: { label: string; path?: string }[];
  navigate: (p: string) => void;
}) {
  return (
    <HStack gap={2} vAlign="center" wrap="wrap">
      {items.map((item, i) => (
        <HStack key={`${item.label}-${i}`} gap={2} vAlign="center">
          {i > 0 ? <Text type="supporting">/</Text> : null}
          {item.path ? (
            <Link href={item.path} onClick={(e) => { e.preventDefault(); navigate(item.path!); }}>{item.label}</Link>
          ) : (
            <Text type="supporting" weight="semibold">{item.label}</Text>
          )}
        </HStack>
      ))}
    </HStack>
  );
}

export const JOB_STATUS_LABEL: Record<string, string> = {
  waiting: 'Waiting',
  running: 'Running',
  cancelling: 'Cancelling',
  completed: 'Completed',
  partly_completed: 'Partly completed',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
};

export const EXEC_STATUS_LABEL: Record<string, string> = {
  planned: 'Planned',
  running: 'Running',
  succeeded: 'Succeeded',
  failed: 'Failed',
  timed_out: 'Timed out',
  aborted: 'Aborted',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted during run',
};

const JOB_VARIANT: Record<string, any> = {
  waiting: 'neutral', running: 'info', cancelling: 'warning',
  completed: 'success', partly_completed: 'warning', cancelled: 'error', interrupted: 'warning',
};
const EXEC_VARIANT: Record<string, any> = {
  planned: 'neutral', running: 'info', succeeded: 'success', failed: 'error',
  timed_out: 'warning', aborted: 'warning', cancelled: 'neutral', interrupted: 'warning',
};

export function JobStatusBadge({ status }: { status: string }) {
  return <Badge variant={JOB_VARIANT[status] ?? 'neutral'} label={JOB_STATUS_LABEL[status] ?? status} />;
}

export function ExecStatusBadge({ status }: { status: string }) {
  return <Badge variant={EXEC_VARIANT[status] ?? 'neutral'} label={EXEC_STATUS_LABEL[status] ?? status} />;
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function fmtDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export function fmtElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds} s`;
  const minutes = Math.floor(totalSeconds / 60);
  return `${minutes} min ${totalSeconds % 60} s`;
}

// Live elapsed time since an ISO start timestamp. Ticks every second in
// its own component so the surrounding page does not re-render.
export function ElapsedTime({ startedAt }: { startedAt?: string | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt]);
  if (!startedAt) return null;
  const start = new Date(startedAt).getTime();
  if (Number.isNaN(start)) return null;
  return <Text type="supporting">{fmtElapsed(now - start)}</Text>;
}

export function PageHeader({ title, description }: { title: string; description?: string }) {
  return (
    <VStack gap={1}>
      <Heading level={1}>{title}</Heading>
      {description ? <Text type="supporting">{description}</Text> : null}
    </VStack>
  );
}

export function ErrorBanner({ error, onRetry }: { error: string | null; onRetry?: () => void }) {
  if (!error) return null;
  return (
    <Banner
      status="error"
      title="Something went wrong"
      description={error}
      endContent={onRetry ? <Button label="Try again" size="sm" onClick={onRetry} /> : undefined}
    />
  );
}

export function Loading({ label = 'Loading …' }: { label?: string }) {
  return (
    <VStack gap={2} padding={6} hAlign="center">
      <Spinner label={label} />
    </VStack>
  );
}

export function EmptyNotice({
  title, description, actionLabel, onAction,
}: {
  title: string; description?: string; actionLabel?: string; onAction?: () => void;
}) {
  return (
    <VStack gap={2} hAlign="center" padding={6}>
      <Heading level={2}>{title}</Heading>
      {description ? <Text type="body">{description}</Text> : null}
      {actionLabel && onAction ? <Button label={actionLabel} variant="primary" size="sm" onClick={onAction} /> : undefined}
    </VStack>
  );
}

export function NativeSelect({
  label, value, onChange, children, disabled,
}: {
  label: string; value: string; onChange: (v: string) => void; children: ReactNode; disabled?: boolean;
}) {
  return (
    <label className="field-label">
      <Text weight="medium">{label}</Text>
      <select
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="field-control"
      >
        {children}
      </select>
    </label>
  );
}

// Keeps wide tables readable on narrow screens: the table keeps its
// natural width and scrolls horizontally inside its card instead of
// crushing columns to a few characters.
export function TableScroll({ children, minWidth = 720 }: { children: ReactNode; minWidth?: number }) {
  return (
    <VStack className="bench-scroll" style={{ overflowX: 'auto' }}>
      <VStack style={{ minWidth }}>{children}</VStack>
    </VStack>
  );
}

// Seconds since a timestamp, ticking once per second (for live idle age).
export function useAgeSeconds(timestamp: string | null | undefined): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!timestamp) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [timestamp]);
  if (!timestamp) return null;
  const start = Date.parse(timestamp);
  if (Number.isNaN(start)) return null;
  return Math.max(0, Math.floor((now - start) / 1000));
}

export function IdleAge({ lastActivityAt }: { lastActivityAt?: string | null }) {
  const idle = useAgeSeconds(lastActivityAt);
  if (idle === null) return null;
  const label = idle < 60 ? `${idle}s` : `${Math.floor(idle / 60)}m ${idle % 60}s`;
  return (
    <Text type="supporting" weight={idle >= 45 ? 'semibold' : undefined}>
      idle {label}
    </Text>
  );
}

// Form drafts survive an accidental refresh or navigation within the tab.
export function loadDraft<T>(key: string): T | null {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function saveDraft(key: string, value: unknown) {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage full or unavailable: drafts are best-effort only
  }
}

export function clearDraft(key: string) {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export function HelpDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  return (
    <Dialog isOpen={isOpen} onOpenChange={(open) => { if (!open) onClose(); }} purpose="form">
      <VStack gap={3} maxWidth={560} style={{ maxHeight: '85vh' }}>
        <Heading level={2}>Help</Heading>
        <VStack gap={2} style={{ overflowY: 'auto', minHeight: 0, maxHeight: '60vh', paddingRight: '0.5rem' }}>
          <Text type="body" weight="semibold">Groups and configurations</Text>
          <Text type="body">Save extensions and skills under Configurations. In Groups, choose a model and link library entries. Unlinking keeps prior results.</Text>
          <Text type="body" weight="semibold">Task sets</Text>
          <Text type="body">An ordered set of tasks. Run an entire group or one of its configurations on a task set. Results compare shared inputs across task sets.</Text>
          <Text type="body" weight="semibold">Reference</Text>
          <Text type="body">In a full group, plain Pi without extensions runs first. Other time limits derive from its median per task (2×, floored, capped).</Text>
          <Text type="body" weight="semibold">Archive</Text>
          <Text type="body">Deleting a group archives its runs under Results → Archived. Running the same setup again retrieves them.</Text>
          <Text type="body" weight="semibold">Stalled executions</Text>
          <Text type="body">No Pi activity for 90 seconds (BENCH_STALL_TIMEOUT_S) aborts the execution as timed out (“stall”); the job moves on.</Text>
          <Text type="body" weight="semibold">Keyboard shortcuts</Text>
          <Text type="body">Alt+1 Run · Alt+2 New run · Alt+3 Task sets · Alt+4 Configurations · Alt+5 Results · Alt+6 History · Alt+7 Groups · Ctrl+Enter on New run starts the run</Text>
          <Text type="body" weight="semibold">Skill and extension versions</Text>
          <Text type="body">Open a configuration in Results to compare versions and inspect saved skill or extension changes. Each version represents the settings and files used during a run. New runs use current settings.</Text>
        </VStack>
        <HStack gap={2} hAlign="end">
          <Button label="Close" variant="secondary" onClick={onClose} />
        </HStack>
      </VStack>
    </Dialog>
  );
}

export function ConfirmDialog({
  isOpen, title, body, confirmLabel, onCancel, onConfirm, isBusy = false,
}: {
  isOpen: boolean; title: string; body: string; confirmLabel: string;
  onCancel: () => void; onConfirm: () => void; isBusy?: boolean;
}) {
  return (
    <Dialog isOpen={isOpen} onOpenChange={(open) => { if (!open && !isBusy) onCancel(); }} purpose="form">
      <VStack gap={3}>
        <Heading level={2}>{title}</Heading>
        <Text type="body">{body}</Text>
        <HStack gap={2} hAlign="end">
          <Button label="Cancel" variant="secondary" isDisabled={isBusy} onClick={onCancel} />
          <Button label={confirmLabel} variant="destructive" isLoading={isBusy} onClick={onConfirm} />
        </HStack>
      </VStack>
    </Dialog>
  );
}

export function usePolling<T>(load: () => Promise<T>, intervalMs: number, active = true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const run = async () => {
      try {
        const result = await load();
        if (!cancelled) { setData(result); setError(null); setLoading(false); }
      } catch (err) {
        if (!cancelled) { setError(err instanceof Error ? err.message : String(err)); setLoading(false); }
      }
    };
    void run();
    if (active && intervalMs > 0) timer = setInterval(() => { void run(); }, intervalMs);
    // Browsers throttle timers in background tabs; refetch at once when the
    // user returns so new items appear without a hard refresh.
    const onVisible = () => { if (!document.hidden) void run(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey, active, intervalMs]);

  return { data, error, loading, reload: () => setReloadKey((k) => k + 1) };
}

export function CodeBlock({ text }: { text: string }) {
  return (
    <pre style={{
      whiteSpace: 'pre-wrap', wordBreak: 'break-word', overflowX: 'auto',
      background: 'var(--color-background-surface)', border: '1px solid var(--color-border)',
      borderRadius: 'var(--radius-card, 12px)', padding: 'var(--spacing-3, 12px)',
      fontSize: 13, lineHeight: 1.5, margin: 0,
    }}>{text}</pre>
  );
}
