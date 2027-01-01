import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Agents from '../apps/web/src/Agents';
import { expect, it, vi } from 'vitest';
import { OverviewSchema } from '@tact/shared';
import {
  COLUMN_TASK_LIMIT,
  columns,
  columnTasks,
  duration,
  taskColumn,
  quotaBar,
  quotaReset,
  runnerFreshness,
  sliceColumnTasks,
} from '../apps/web/src/agentsOverview';

const at = '2026-03-29T00:30:00Z';
const now = Date.parse(at);

it('distinguishes the same Prague day and month in another year', () => {
  expect(quotaReset('2025-03-29T00:30:00Z', now)?.time).toBe('29 Mar 2025 01:30');
});

it.each([
  ['2026-03-28T22:30:00Z', '2026-03-29T01:30:00Z', '29 Mar 03:30', 'in 3 h 0 min'],
  [at, '2026-03-29T01:30:00Z', '03:30', 'in 1 h 0 min'],
  ['2026-10-25T00:30:00Z', '2026-10-25T01:30:00Z', '02:30', 'in 1 h 0 min'],
  ['2026-06-01T21:59:00Z', '2026-06-01T22:00:00Z', '2 Jun 00:00', 'in 1 min'],
  ['2026-12-31T23:00:00Z', '2027-01-01T00:00:00Z', '01:00', 'in 1 h 0 min'],
  [at, at, '01:30', 'awaiting update'],
  [at, '2026-03-29T00:29:00Z', '01:29', 'awaiting update'],
])('shows Prague time and elapsed countdown from %s to %s', (start, end, time, countdown) => {
  expect(quotaReset(end, Date.parse(start))).toEqual({ time, countdown });
});

it.each([
  ['2026-06-15T10:00:00.001Z', '2026-06-15T10:01:00.000Z', '12:01', 'in 59 s'],
  ['2026-06-15T10:00:59Z', '2026-06-15T10:01:00Z', '12:01', 'in 1 s'],
  ['2026-06-15T10:00:59.500Z', '2026-06-15T10:01:00.000Z', '12:01', 'in 0 s'],
  ['2026-06-15T10:00:00Z', '2026-06-15T10:01:00Z', '12:01', 'in 1 min'],
  ['2026-06-15T10:00:00Z', '2026-06-15T12:00:00+02:00', '12:00', 'awaiting update'],
  ['2026-06-15T10:00:00.001Z', '2026-06-15T10:00:00.000Z', '12:00', 'awaiting update'],
  ['2026-06-15T22:05:00Z', '2026-06-15T21:55:00Z', '15 Jun 23:55', 'awaiting update'],
  ['2026-12-31T23:05:00Z', '2026-12-31T22:55:00Z', '31 Dec 2026 23:55', 'awaiting update'],
])('handles sub-minute, exact-now and expired resets from %s to %s', (start, end, time, countdown) => {
  expect(quotaReset(end, Date.parse(start))).toEqual({ time, countdown });
});

it.each([
  ['2026-06-15T10:00:00.001Z', '2026-06-15T11:00:00.000Z', '13:00', 'in 59 min'],
  ['2026-06-15T10:30:00Z', '2026-06-15T11:30:00Z', '13:30', 'in 1 h 0 min'],
  ['2026-06-15T10:30:00Z', '2026-06-15T11:31:00Z', '13:31', 'in 1 h 1 min'],
  ['2026-06-15T21:59:30Z', '2026-06-15T22:00:00Z', '16 Jun 00:00', 'in 30 s'],
  ['2026-01-15T22:59:30Z', '2026-01-15T23:00:00Z', '16 Jan 00:00', 'in 30 s'],
  ['2026-01-15T23:10:00Z', '2026-01-16T00:10:00Z', '01:10', 'in 1 h 0 min'],
  ['2026-06-15T19:30:00Z', '2026-06-16T00:30:00Z', '16 Jun 02:30', 'in 5 h 0 min'],
  ['2026-06-15T10:00:00.001Z', '2026-06-16T10:00:00.000Z', '16 Jun 12:00', 'in 23 h 59 min'],
  ['2026-06-15T10:00:00Z', '2026-06-16T10:00:00Z', '16 Jun 12:00', 'in 24 h 0 min'],
  ['2026-06-15T10:00:00Z', '2026-06-22T10:00:00Z', '22 Jun 12:00', 'in 168 h 0 min'],
  ['2028-02-28T22:00:00Z', '2028-02-29T03:00:00Z', '29 Feb 04:00', 'in 5 h 0 min'],
  ['2026-12-31T22:30:00Z', '2026-12-31T23:30:00Z', '1 Jan 2027 00:30', 'in 1 h 0 min'],
  ['2026-12-28T10:00:00Z', '2027-01-04T10:00:00Z', '4 Jan 2027 11:00', 'in 168 h 0 min'],
])('handles hour, day, month, year and weekly boundaries from %s to %s', (start, end, time, countdown) => {
  expect(quotaReset(end, Date.parse(start))).toEqual({ time, countdown });
});

it.each([
  ['2026-03-29T00:59:30Z', '2026-03-29T01:00:00Z', '03:00', 'in 30 s'],
  ['2026-03-28T22:30:00Z', '2026-03-29T03:30:00Z', '29 Mar 05:30', 'in 5 h 0 min'],
  ['2026-03-22T11:00:00Z', '2026-03-29T10:00:00Z', '29 Mar 12:00', 'in 167 h 0 min'],
  ['2026-10-25T00:59:30Z', '2026-10-25T01:00:00Z', '02:00', 'in 30 s'],
  ['2026-10-25T00:00:00Z', '2026-10-25T02:30:00+02:00', '02:30', 'in 30 min'],
  ['2026-10-25T00:00:00Z', '2026-10-25T02:30:00+01:00', '02:30', 'in 1 h 30 min'],
  ['2026-10-25T01:00:00Z', '2026-10-25T02:30:00+02:00', '02:30', 'awaiting update'],
  ['2026-10-24T22:00:00Z', '2026-10-25T03:00:00Z', '04:00', 'in 5 h 0 min'],
  ['2026-10-18T10:00:00Z', '2026-10-25T11:00:00Z', '25 Oct 12:00', 'in 169 h 0 min'],
  ['2026-01-15T12:30:00Z', '2026-01-15T08:00:00-05:00', '14:00', 'in 30 min'],
  ['2026-07-15T10:00:00Z', '2026-07-15T20:30:00+09:00', '13:30', 'in 1 h 30 min'],
])('renders Europe/Prague DST transitions and offsets from %s to %s', (start, end, time, countdown) => {
  expect(quotaReset(end, Date.parse(start))).toEqual({ time, countdown });
});

it('omits missing, blank and invalid resets instead of counting from the epoch', () => {
  expect(quotaReset(null, now)).toBeNull();
  expect(quotaReset('', now)).toBeNull();
  expect(quotaReset('not-a-timestamp', now)).toBeNull();
  expect(quotaReset(at, NaN)).toBeNull();
  expect(quotaReset(at, Infinity)).toBeNull();
  expect(quotaReset(at, -Infinity)).toBeNull();
});

it.each([
  ['2026-12-31T22:59:59Z', '2026-12-31T23:00:00Z', '1 Jan 2027 00:00', 'in 1 s'],
  ['2026-12-31T22:59:59.500Z', '2026-12-31T23:00:00.000Z', '1 Jan 2027 00:00', 'in 0 s'],
  ['2026-12-31T23:00:00Z', '2026-12-31T23:00:00Z', '00:00', 'awaiting update'],
  ['2026-12-31T23:00:00Z', '2026-12-31T22:59:59Z', '31 Dec 2026 23:59', 'awaiting update'],
  ['2026-12-31T23:30:00Z', '2027-12-31T23:30:00Z', '1 Jan 2028 00:30', 'in 8760 h 0 min'],
  ['2026-12-31T22:00:00Z', '2026-12-31T18:30:00-05:00', '1 Jan 2027 00:30', 'in 1 h 30 min'],
  ['2026-12-31T23:59:30+01:00', '2027-01-01T00:00:00+01:00', '1 Jan 2027 00:00', 'in 30 s'],
  ['2028-02-29T22:59:30Z', '2028-02-29T23:00:00Z', '1 Mar 00:00', 'in 30 s'],
  ['2028-12-31T22:59:30Z', '2028-12-31T23:00:00Z', '1 Jan 2029 00:00', 'in 30 s'],
])('handles midnight and year-boundary resets in Prague from %s to %s', (start, end, time, countdown) => {
  expect(quotaReset(end, Date.parse(start))).toEqual({ time, countdown });
});

it('floors elapsed units and keeps multi-day durations in hours', () => {
  expect([
    NaN,
    Infinity,
    -Infinity,
    -1,
    0,
    999,
    1_000,
    59_999,
    60_000,
    3_599_999,
    3_600_000,
    3_660_000,
    86_399_999,
    86_400_000,
    90_060_000,
    604_800_000,
  ].map(duration)).toEqual([
    'unknown',
    'unknown',
    'unknown',
    '0 s',
    '0 s',
    '0 s',
    '1 s',
    '59 s',
    '1 min',
    '59 min',
    '1 h 0 min',
    '1 h 1 min',
    '23 h 59 min',
    '24 h 0 min',
    '25 h 1 min',
    '168 h 0 min',
  ]);
});

const runner = {
  name: 'mac',
  last_heartbeat_at: at,
  stale: false,
  current_task_id: null,
  quota_checked_at: at,
  quota: [],
};
const bucket = { provider: 'commandcode', group: '', window: '', reset_at: null };

it('preserves only reported providers and windows, including Command Code', () => {
  const { runners } = OverviewSchema.parse({
    generated_at: at,
    tasks: [],
    runners: [
      { ...runner, quota: undefined },
      { ...runner, name: 'mini', quota: [
        { ...bucket, remaining_percent: 100 },
        { provider: 'codex', group: 'gpt', window: 'daily', remaining_percent: 0 },
      ] },
    ],
  });
  expect(runners[0].quota).toEqual([]);
  expect(runners[1].quota.map(quotaBar)).toEqual([
    { label: 'commandcode', pct: 100, percent: '100%' },
    { label: 'codex / gpt · daily', pct: 0, percent: '0%' },
  ]);
  expect(runners[1].quota[1].reset_at).toBeNull();
});

it('formats agy profiles, codex and commandcode across 5h and weekly windows', () => {
  const { runners } = OverviewSchema.parse({
    generated_at: at,
    tasks: [],
    runners: [
      {
        ...runner,
        quota: [
          {
            provider: 'agy',
            group: 'work',
            window: '5h',
            remaining_percent: 0,
            reset_at: '2026-03-29T00:30:45Z',
          },
          {
            provider: 'agy',
            group: 'work',
            window: 'weekly',
            remaining_percent: 100,
            reset_at: '2026-04-05T00:30:00Z',
          },
          {
            provider: 'agy',
            group: 'personal',
            window: '5h',
            remaining_percent: 50,
            reset_at: null,
          },
          {
            provider: 'codex',
            group: 'gpt',
            window: '5h',
            remaining_percent: 0,
            reset_at: '2026-03-29T05:30:00Z',
          },
          {
            provider: 'codex',
            group: 'gpt',
            window: 'weekly',
            remaining_percent: 100,
          },
          {
            provider: 'commandcode',
            group: '',
            window: '5h',
            remaining_percent: 20,
            reset_at: '2026-03-29T00:30:00Z',
          },
          {
            provider: 'commandcode',
            group: '',
            window: 'weekly',
            remaining_percent: 100,
            reset_at: null,
          },
        ],
      },
    ],
  });

  const quota = runners[0].quota;
  expect(quota.map(quotaBar)).toEqual([
    { label: 'agy / work · 5h', pct: 0, percent: '0%' },
    { label: 'agy / work · weekly', pct: 100, percent: '100%' },
    { label: 'agy / personal · 5h', pct: 50, percent: '50%' },
    { label: 'codex / gpt · 5h', pct: 0, percent: '0%' },
    { label: 'codex / gpt · weekly', pct: 100, percent: '100%' },
    { label: 'commandcode · 5h', pct: 20, percent: '20%' },
    { label: 'commandcode · weekly', pct: 100, percent: '100%' },
  ]);
  expect(quota.map(b => quotaReset(b.reset_at, now))).toEqual([
    { time: '01:30', countdown: 'in 45 s' },
    { time: '5 Apr 02:30', countdown: 'in 168 h 0 min' },
    null,
    { time: '07:30', countdown: 'in 5 h 0 min' },
    null,
    { time: '01:30', countdown: 'awaiting update' },
    null,
  ]);
});

it('clamps bar widths and labels together without rounding fractional quota', () => {
  expect([-1, 0, 19.9, 20, 42.5, 50, 100, 101].map(remaining_percent => {
    const { pct, percent } = quotaBar({ ...bucket, remaining_percent });
    return { pct, percent };
  })).toEqual([
    { pct: 0, percent: '0%' },
    { pct: 0, percent: '0%' },
    { pct: 19.9, percent: '19.9%' },
    { pct: 20, percent: '20%' },
    { pct: 42.5, percent: '42.5%' },
    { pct: 50, percent: '50%' },
    { pct: 100, percent: '100%' },
    { pct: 100, percent: '100%' },
  ]);
});

it('validates schema percent and reset_at boundaries', () => {
  const withBucket = (overrides: Record<string, unknown>) =>
    OverviewSchema.safeParse({
      generated_at: at,
      tasks: [],
      runners: [{ ...runner, quota: [{ ...bucket, remaining_percent: 50, ...overrides }] }],
    });

  expect(withBucket({ remaining_percent: 0, reset_at: null }).success).toBe(true);
  expect(withBucket({ remaining_percent: 100, reset_at: '2026-03-29T03:30:00+02:00' }).success).toBe(true);
  expect(withBucket({ remaining_percent: -0.1 }).success).toBe(false);
  expect(withBucket({ remaining_percent: 100.1 }).success).toBe(false);
  expect(withBucket({ reset_at: 'not-a-timestamp' }).success).toBe(false);
});

it('ages heartbeat and quota independently only after ten minutes', () => {
  const cutoff = new Date(now - 600_000).toISOString();
  const older = new Date(now - 600_001).toISOString();
  expect(runnerFreshness({
    ...runner, last_heartbeat_at: older, quota_checked_at: cutoff,
  }, now, false)).toMatchObject({ staleBeat: true, old: false });
  expect(runnerFreshness({
    ...runner, last_heartbeat_at: cutoff, quota_checked_at: older,
  }, now, false)).toMatchObject({ staleBeat: false, old: true });
});

it.each([
  [true, 0, true],
  [false, 700_000, false],
  [undefined, 700_000, true],
] as const)('renders quota with hub flag %s and age %i', (flag, age, old) => {
  const data = OverviewSchema.parse({
    generated_at: at,
    tasks: [],
    runners: [{
      ...runner,
      ...(flag === undefined ? {} : { quota_stale: flag }),
      quota_checked_at: new Date(now - age).toISOString(),
      quota: [{ ...bucket, remaining_percent: 80 }],
    }],
  });
  const client = new QueryClient();
  client.setQueryData(['agents'], data);
  const html = renderToStaticMarkup(
    createElement(QueryClientProvider, { client },
      createElement(MemoryRouter, null, createElement(Agents))),
  );
  expect(html).toContain(old ? 'Stale quota ·' : 'Quota ·');
  expect(html).toContain(old ? 'background:var(--text-secondary)' : 'background:var(--success)');
});

it('honors hub staleness, missing quota checks and offline snapshots', () => {
  expect(runnerFreshness({ ...runner, stale: true }, now, false))
    .toMatchObject({ staleBeat: true, old: false });
  expect(runnerFreshness({ ...runner, quota_checked_at: null }, now, false))
    .toMatchObject({ old: true, age: NaN });
  expect(runnerFreshness(runner, now, true).old).toBe(true);
  expect(runnerFreshness({ ...runner, quota_stale: false }, now, true).old).toBe(true);
  expect(runnerFreshness({ ...runner, quota_stale: false, quota_checked_at: null }, now, false))
    .toMatchObject({ old: true, age: NaN });
  expect(runnerFreshness({
    ...runner,
    quota_stale: null,
    quota_checked_at: new Date(now - 600_000).toISOString(),
  }, now, false).old).toBe(false);
  expect(runnerFreshness({
    ...runner,
    quota_stale: null,
    quota_checked_at: new Date(now - 600_001).toISOString(),
  }, now, false).old).toBe(true);
  const skewed = runnerFreshness({
    ...runner,
    quota_checked_at: new Date(now + 5_000).toISOString(),
  }, now, false);
  expect(skewed.old).toBe(false);
  expect(duration(skewed.age)).toBe('0 s');
});

function renderAgents(data: ReturnType<typeof OverviewSchema.parse>, elapsedMs = 0) {
  const base = Date.parse(data.generated_at);
  const client = new QueryClient();
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(base);
    client.setQueryData(['agents'], data);
    if (elapsedMs !== 0) {
      vi.setSystemTime(base + elapsedMs);
    }
    return renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(MemoryRouter, null, createElement(Agents)),
      ),
    );
  } finally {
    client.clear();
    vi.useRealTimers();
  }
}

it('normalizes null quota arrays and missing bucket metadata without failing parsing', () => {
  const { runners } = OverviewSchema.parse({
    generated_at: at,
    tasks: [],
    runners: [
      { ...runner, quota_stale: null, quota: null },
      {
        ...runner,
        name: 'partial',
        quota: [
          { provider: 'codex', remaining_percent: 75 },
          { provider: 'commandcode', group: null, window: null, remaining_percent: 40 },
        ],
      },
    ],
  });
  expect(runners[0].quota_stale).toBeNull();
  expect(runners[0].quota).toEqual([]);
  expect(runners[1].quota).toEqual([
    { provider: 'codex', group: '', window: '', remaining_percent: 75, reset_at: null },
    { provider: 'commandcode', group: '', window: '', remaining_percent: 40, reset_at: null },
  ]);
});

it('formats sparse or whitespace bucket labels cleanly and guards non-finite percentages', () => {
  expect(quotaBar({ provider: '', group: '', window: '5h', remaining_percent: 50, reset_at: null }))
    .toEqual({ label: '5h', pct: 50, percent: '50%' });
  expect(quotaBar({ provider: '', group: 'work', window: '5h', remaining_percent: 50, reset_at: null }))
    .toEqual({ label: 'work · 5h', pct: 50, percent: '50%' });
  expect(quotaBar({ provider: '  codex ', group: '  ', window: ' weekly ', remaining_percent: 50, reset_at: null }))
    .toEqual({ label: 'codex · weekly', pct: 50, percent: '50%' });
  expect(quotaBar({ provider: ' ', group: '', window: '  ', remaining_percent: NaN, reset_at: null }))
    .toEqual({ label: 'Quota', pct: 0, percent: '0%' });
  expect(quotaBar({ provider: 'codex', group: 'gpt', window: '5h', remaining_percent: Infinity, reset_at: null }))
    .toEqual({ label: 'codex / gpt · 5h', pct: 0, percent: '0%' });
});

it('mutes quota when an offline snapshot carries quota_stale false', () => {
  const data = OverviewSchema.parse({
    generated_at: at,
    tasks: [],
    runners: [{
      ...runner,
      quota_stale: false,
      quota_checked_at: at,
      quota: [{ ...bucket, remaining_percent: 80 }],
    }],
  });
  const html = renderAgents(data, 120_000);
  expect(html).toContain('Showing last snapshot · 2 min old');
  expect(html).toContain('Stale quota · 2 min old');
  expect(html).toContain('background:var(--text-secondary)');
  expect(html).not.toContain('background:var(--success)');
});

it('treats missing quota_checked_at as stale even when quota_stale is false', () => {
  const withBuckets = OverviewSchema.parse({
    generated_at: at,
    tasks: [],
    runners: [{
      ...runner,
      quota_stale: false,
      quota_checked_at: null,
      quota: [{ ...bucket, remaining_percent: 80 }],
    }],
  });
  const htmlWithBuckets = renderAgents(withBuckets);
  expect(htmlWithBuckets).toContain('Stale quota · unknown');
  expect(htmlWithBuckets).not.toContain('Quota unavailable');
  expect(htmlWithBuckets).toContain('background:var(--text-secondary)');
  expect(htmlWithBuckets).not.toContain('background:var(--success)');

  const withoutBuckets = OverviewSchema.parse({
    generated_at: at,
    tasks: [],
    runners: [{
      ...runner,
      quota_stale: false,
      quota_checked_at: null,
      quota: [],
    }],
  });
  const htmlWithoutBuckets = renderAgents(withoutBuckets);
  expect(htmlWithoutBuckets).toContain('Quota unavailable');
  expect(htmlWithoutBuckets).not.toContain('No quota buckets reported');
  expect(htmlWithoutBuckets).toContain('data-old="true"');
});

it.each([
  [600_000, false],
  [600_001, true],
] as const)('falls back to age threshold when quota_stale is null at age %i', (age, old) => {
  const data = OverviewSchema.parse({
    generated_at: at,
    tasks: [],
    runners: [{
      ...runner,
      quota_stale: null,
      quota_checked_at: new Date(now - age).toISOString(),
      quota: [{ ...bucket, remaining_percent: 80 }],
    }],
  });
  const html = renderAgents(data);
  expect(html).toContain(old ? 'Stale quota · 10 min old' : 'Quota · 10 min old');
  expect(html).toContain(old ? 'background:var(--text-secondary)' : 'background:var(--success)');
});

it('renders midnight year-boundary resets, color thresholds, and missing provider buckets', () => {
  const nye = '2026-12-31T22:59:30Z';
  const data = OverviewSchema.parse({
    generated_at: nye,
    tasks: [],
    runners: [
      {
        ...runner,
        name: 'nye-runner',
        last_heartbeat_at: nye,
        quota_checked_at: nye,
        quota: [
          {
            provider: 'agy',
            group: 'work',
            window: '5h',
            remaining_percent: 60,
            reset_at: '2026-12-31T23:00:00Z',
          },
          {
            provider: 'codex',
            group: 'gpt',
            window: '5h',
            remaining_percent: 25,
            reset_at: '2026-12-31T22:59:00Z',
          },
          {
            provider: 'commandcode',
            group: '',
            window: 'weekly',
            remaining_percent: 10,
            reset_at: null,
          },
        ],
      },
      {
        ...runner,
        name: 'checked-empty',
        last_heartbeat_at: nye,
        quota_checked_at: nye,
        quota: [],
      },
      {
        ...runner,
        name: 'stale-empty',
        last_heartbeat_at: nye,
        quota_checked_at: nye,
        quota_stale: true,
        quota: [],
      },
      {
        ...runner,
        name: 'unchecked-empty',
        last_heartbeat_at: nye,
        quota_checked_at: null,
        quota: [],
      },
    ],
  });

  const html = renderAgents(data);
  expect(html).toContain('<strong>Resets 1 Jan 2027 00:00</strong> · in 30 s');
  expect(html).toContain('<strong>Resets 23:59</strong> · awaiting update');
  expect(html.match(/Resets /g)).toHaveLength(2);
  expect(html).toContain('background:var(--success)');
  expect(html).toContain('background:#e4ad52');
  expect(html).toContain('background:var(--danger)');
  expect(html.match(/No quota buckets reported/g)).toHaveLength(2);
  expect(html).toContain('Stale quota · 0 s old');
  expect(html).toContain('Quota unavailable');

  const partialHtml = renderAgents(
    OverviewSchema.parse({
      generated_at: nye,
      tasks: [],
      runners: [{
        ...runner,
        name: 'only-codex',
        last_heartbeat_at: nye,
        quota_checked_at: nye,
        quota: [{ provider: 'codex', group: 'gpt', window: '5h', remaining_percent: 65, reset_at: null }],
      }],
    }),
  );
  expect(partialHtml).toContain('aria-label="codex / gpt · 5h"');
  expect(partialHtml).not.toContain('agy');
  expect(partialHtml).not.toContain('commandcode');
});

it('reserves approval for queued tasks and keeps exceptions visible', () => {
  expect(columns).toEqual(['Todo', 'Working', 'Ready-Approve', 'Shipped']);
  expect(['approved', 'failed', 'blocked', 'unknown', 'running', 'queued', 'done']
    .map(taskColumn)).toEqual([
      'Todo', 'Todo', 'Todo', 'Todo', 'Working', 'Ready-Approve', 'Shipped',
    ]);
});

it('keeps reported diff counts including zero without inventing missing stats', () => {
  const task = { id: '1', repo: 'repo', title: 'Task', agent: 'agent',
    status: 'done', risk: 'green', updated_at: at };
  const { tasks } = OverviewSchema.parse({
    generated_at: at, runners: [],
    tasks: [task, { ...task, additions: 0, deletions: 7 }, { ...task, additions: -1 }],
  });
  expect(tasks[0].additions).toBeUndefined();
  expect(tasks[1]).toMatchObject({ additions: 0, deletions: 7 });
  expect(tasks[2].additions).toBeUndefined();
});

it('shows task context and safe summary fallbacks in the board and details', () => {
  const task = {
    id: 'one', repo: 'team/project', agent: 'codex', risk: 'medium',
    status: 'done', created_at: at, claimed_at: at, updated_at: at, completed_at: at,
    pr_url: 'https://github.com/team/project/pull/42', prompt: 'private instructions',
  };
  const html = renderAgents(OverviewSchema.parse({
    generated_at: at, runners: [],
    tasks: [
      { ...task, title: 'Restore queue', description: 'Keep pending tasks' },
      { ...task, id: 'two', title: ' ', prompt_summary: 'Check approval flow' },
      { ...task, id: 'three' },
    ],
  }));
  for (const value of ['Restore queue', 'Keep pending tasks', 'Check approval flow',
    'Task three', 'team/project', 'codex', 'medium', 'done', 'Created', 'Updated',
    'Claimed', 'Completed', at, task.pr_url]) expect(html).toContain(value);
  expect(html).not.toContain('private instructions');
});

it('sorts shipped tasks by recency while preserving hub order for active columns', () => {
  const makeTask = (id: string, status: string, updated_at: string, completed_at?: string | null) => ({
    id,
    repo: 'team/project',
    title: `Task ${id}`,
    agent: 'codex',
    risk: 'low',
    status,
    updated_at,
    completed_at: completed_at ?? null,
    claimed_at: null,
    pr_url: null,
  });

  const input = OverviewSchema.parse({
    generated_at: at,
    runners: [],
    tasks: [
      makeTask('ship-old', 'done', '2026-03-20T10:00:00Z', '2026-03-20T10:00:00Z'),
      makeTask('ship-mid-no-completed', 'done', '2026-03-25T10:00:00Z', null),
      makeTask('ship-tie-a', 'done', '2026-03-28T10:00:00Z', '2026-03-28T10:00:00Z'),
      makeTask('ship-tie-b', 'done', '2026-03-28T10:00:00Z', '2026-03-28T10:00:00Z'),
      makeTask('ship-newest', 'done', '2026-03-29T00:00:00Z', '2026-03-29T00:00:00Z'),
      makeTask('todo-first', 'approved', '2026-03-20T00:00:00Z'),
      makeTask('todo-second', 'failed', '2026-03-29T00:00:00Z'),
      makeTask('ready-first', 'queued', '2026-03-20T00:00:00Z'),
      makeTask('ready-second', 'queued', '2026-03-29T00:00:00Z'),
    ],
  }).tasks;

  const snapshot = input.map((t) => t.id);
  expect(columnTasks(input, 'Shipped').map((t) => t.id)).toEqual([
    'ship-newest',
    'ship-tie-a',
    'ship-tie-b',
    'ship-mid-no-completed',
    'ship-old',
  ]);
  expect(columnTasks(input, 'Todo').map((t) => t.id)).toEqual([
    'todo-first',
    'todo-second',
  ]);
  expect(columnTasks(input, 'Ready-Approve').map((t) => t.id)).toEqual([
    'ready-first',
    'ready-second',
  ]);
  expect(input.map((t) => t.id)).toEqual(snapshot);
});

it('slices long columns in chunks with accurate counts and collapse state', () => {
  const items = Array.from({ length: 45 }, (_, i) => i + 1);
  expect(sliceColumnTasks(items.slice(0, 20))).toEqual({
    visible: items.slice(0, 20),
    total: 20,
    hiddenCount: 0,
    nextBatch: 0,
    canExpand: false,
    canCollapse: false,
  });
  expect(sliceColumnTasks(items)).toEqual({
    visible: items.slice(0, COLUMN_TASK_LIMIT),
    total: 45,
    hiddenCount: 25,
    nextBatch: 20,
    canExpand: true,
    canCollapse: false,
  });
  expect(sliceColumnTasks(items, 40)).toEqual({
    visible: items.slice(0, 40),
    total: 45,
    hiddenCount: 5,
    nextBatch: 5,
    canExpand: true,
    canCollapse: true,
  });
  expect(sliceColumnTasks(items, 45)).toEqual({
    visible: items,
    total: 45,
    hiddenCount: 0,
    nextBatch: 0,
    canExpand: false,
    canCollapse: true,
  });
  expect(sliceColumnTasks(items.slice(0, 12), 40)).toEqual({
    visible: items.slice(0, 12),
    total: 12,
    hiddenCount: 0,
    nextBatch: 0,
    canExpand: false,
    canCollapse: false,
  });
  expect(sliceColumnTasks(items, NaN, NaN).visible).toHaveLength(COLUMN_TASK_LIMIT);
});

it('limits initial rendered shipped tasks to recent 20 while preserving total count', () => {
  const tasks = Array.from({ length: 45 }, (_, i) => {
    const ts = new Date(Date.UTC(2026, 2, 1, 0, i)).toISOString();
    return {
      id: `ship-${i + 1}`,
      repo: 'team/project',
      title: `Shipped item #${i + 1}`,
      agent: 'codex',
      risk: 'low',
      status: 'done',
      updated_at: ts,
      completed_at: ts,
    };
  });
  const html = renderAgents(
    OverviewSchema.parse({ generated_at: at, runners: [], tasks }),
  );
  expect(html).toContain('<h3>Shipped</h3><span');
  expect(html).toContain('>45</span>');
  expect(html).toContain('Showing 20 of 45');
  expect(html).toContain('aria-label="Show 20 more in Shipped"');
  expect(html).not.toContain('aria-label="Collapse Shipped');
  expect(html).toContain('<h4>Shipped item #45</h4>');
  expect(html).toContain('<h4>Shipped item #26</h4>');
  expect(html).not.toContain('<h4>Shipped item #25</h4>');
  expect(html).not.toContain('<h4>Shipped item #1</h4>');
});
