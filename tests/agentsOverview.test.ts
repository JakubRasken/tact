import { expect, it } from 'vitest';
import { OverviewSchema } from '@tact/shared';
import {
  columns,
  duration,
  taskColumn,
  quotaBar,
  quotaReset,
  runnerFreshness,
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

it('omits a missing reset instead of counting from the epoch', () => {
  expect(quotaReset(null, now)).toBeNull();
});

it('floors elapsed units and keeps multi-day durations in hours', () => {
  expect([NaN, -1, 59_999, 60_000, 3_599_999, 90_060_000].map(duration))
    .toEqual(['unknown', '0 s', '59 s', '1 min', '59 min', '25 h 1 min']);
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

it('clamps bar widths and labels together without rounding fractional quota', () => {
  expect([-1, 42.5, 101].map(remaining_percent =>
    quotaBar({ ...bucket, remaining_percent }).percent,
  )).toEqual(['0%', '42.5%', '100%']);
});

it('ages heartbeat and quota independently at exactly ten minutes', () => {
  const cutoff = new Date(now - 600_000).toISOString();
  const recent = new Date(now - 599_999).toISOString();
  expect(runnerFreshness({
    ...runner, last_heartbeat_at: cutoff, quota_checked_at: recent,
  }, now, false)).toMatchObject({ staleBeat: true, old: false });
  expect(runnerFreshness({
    ...runner, last_heartbeat_at: recent, quota_checked_at: cutoff,
  }, now, false)).toMatchObject({ staleBeat: false, old: true });
});

it('honors hub staleness, missing quota checks and offline snapshots', () => {
  expect(runnerFreshness({ ...runner, stale: true }, now, false))
    .toMatchObject({ staleBeat: true, old: false });
  expect(runnerFreshness({ ...runner, quota_checked_at: null }, now, false))
    .toMatchObject({ old: true, age: NaN });
  expect(runnerFreshness(runner, now, true).old).toBe(true);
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
