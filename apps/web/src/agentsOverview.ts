import type { Overview } from '@tact/shared';

type Runner = Overview['runners'][number];

export const columns = ['Todo', 'Working', 'Ready-Approve', 'Shipped'] as const;
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Prague',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const day = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Prague',
  day: 'numeric',
  month: 'short',
});
const year = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Prague',
  year: 'numeric',
});

export function duration(ms: number) {
  if (!Number.isFinite(ms)) return 'unknown';
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return Math.max(0, Math.floor(ms / 1000)) + ' s';
  return minutes < 60
    ? minutes + ' min'
    : Math.floor(minutes / 60) + ' h ' + (minutes % 60) + ' min';
}

export function quotaReset(resetAt: string | null, now: number) {
  const reset = Date.parse(resetAt ?? '');
  if (!Number.isFinite(reset) || !Number.isFinite(now)) return null;
  const resetYear = year.format(reset);
  const date = day.format(reset) + (resetYear === year.format(now) ? '' : ' ' + resetYear);
  return {
    time: (date === day.format(now) ? '' : date + ' ') + clock.format(reset),
    countdown: reset > now ? 'in ' + duration(reset - now) : 'awaiting update',
  };
}

export function quotaBar(b: Runner['quota'][number]) {
  const subject = [b.provider, b.group]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(' / ');
  const window = b.window.trim();
  const label = [subject, window].filter(Boolean).join(' · ') || 'Quota';
  const pct = Number.isFinite(b.remaining_percent)
    ? Math.min(100, Math.max(0, b.remaining_percent))
    : 0;
  return {
    label,
    pct,
    percent: pct + '%',
  };
}

export function runnerFreshness(r: Runner, now: number, offline: boolean) {
  const age = now - Date.parse(r.quota_checked_at ?? '');
  const beat = now - Date.parse(r.last_heartbeat_at);
  return {
    age,
    beat,
    old: offline || !Number.isFinite(age) || (r.quota_stale ?? age > 600_000),
    staleBeat: r.stale || !Number.isFinite(beat) || beat > 600_000,
  };
}

export function taskColumn(status: string): typeof columns[number] {
  switch (status) {
    case 'queued': return 'Ready-Approve';
    case 'running': return 'Working';
    case 'done': return 'Shipped';
    // Approved tasks await a runner. Keep failures and unknown states visible.
    default: return 'Todo';
  }
}
