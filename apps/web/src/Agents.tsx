import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { api } from './lib/api';
import s from './Agents.module.css';

import type { Overview } from '@tact/shared';
type Bucket = Overview['runners'][number]['quota'][number];
const columns = ['Queued', 'Approved', 'Running', 'Done', 'Failed / Blocked'];
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Prague',
  hour: '2-digit',
  minute: '2-digit',
});
const day = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Prague',
  day: 'numeric',
  month: 'short',
});
function duration(ms: number) {
  if (!Number.isFinite(ms)) return 'unknown';
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return Math.max(0, Math.floor(ms / 1000)) + ' s';
  return minutes < 60
    ? minutes + ' min'
    : Math.floor(minutes / 60) + ' h ' + (minutes % 60) + ' min';
}
function Quota({
  bucket: b,
  now,
  old,
}: {
  bucket: Bucket;
  now: number;
  old: boolean;
}) {
  const reset = Date.parse(b.reset_at ?? '');
  const pct = Math.min(100, Math.max(0, b.remaining_percent));
  const label = [b.provider, b.group].filter(Boolean).join(' / ');
  const color = old
    ? 'var(--text-secondary)'
    : pct > 50
      ? 'var(--success)'
      : pct >= 20
        ? '#e4ad52'
        : 'var(--danger)';
  return (
    <div className={s.bucket}>
      <div className={s.row}>
        <span>
          {label}
          {b.window ? ' · ' + b.window : ''}
        </span>
        <strong style={{ color }}>{pct}%</strong>
      </div>
      <div className={s.track}>
        <div style={{ background: color, width: pct + '%' }} />
      </div>
      {Number.isFinite(reset) && (
        <div>
          <strong>
            Resets{' '}
            {day.format(reset) !== day.format(now)
              ? day.format(reset) + ' '
              : ''}
            {clock.format(reset)}
          </strong>{' '}
          · {reset > now ? 'in ' + duration(reset - now) : 'awaiting update'}
        </div>
      )}
    </div>
  );
}
export default function Agents() {
  const [time, setTime] = useState(Date.now);
  useEffect(() => {
    document.title = 'Agents · Tact';
  }, []);
  useEffect(() => {
    const timer = setInterval(() => setTime(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const query = useQuery({
    queryKey: ['agents'],
    queryFn: () => api<Overview>('/agents/overview'),
    refetchInterval: 30000,
  });
  const approve = useMutation({
    mutationFn: (id: string) =>
      api<void>(
        '/agents/tasks/' + encodeURIComponent(id) + '/approve',
        'POST',
        {},
      ),
    onSettled: async () => {
      await query.refetch();
    },
  });
  const data = query.data;
  const generatedAt = data ? Date.parse(data.generated_at) : NaN;
  const now = Number.isFinite(generatedAt)
    ? generatedAt + Math.max(0, time - query.dataUpdatedAt)
    : time;
  const offline = query.isError || time - query.dataUpdatedAt > 90000;
  return (
    <main className={s.page}>
      <div className={s.wrap}>
        <Link to="/">
          <ArrowLeft size={16} /> Overview
        </Link>
        <header className={s.row}>
          <h1>Agents</h1>
          <button
            type="button"
            disabled={query.isFetching}
            onClick={() => {
              approve.reset();
              void query.refetch();
            }}
          >
            <RefreshCw size={15} /> Refresh
          </button>
        </header>
        {query.isLoading && <p>Loading Helicon…</p>}
        {query.error && <p role="alert">{query.error.message}</p>}
        {data && (
          <>
            <div className={s.row}>
              <h2>Runners</h2>
              <span>Reset times in Prague</span>
            </div>
            {offline && (
              <p>
                Showing last snapshot · {duration(time - query.dataUpdatedAt)}{' '}
                old
              </p>
            )}
            {!data.runners.length && <p>No runners registered</p>}
            {data.runners.map((r) => {
              const age = now - Date.parse(r.quota_checked_at ?? '');
              const old = offline || !Number.isFinite(age) || age >= 600000;
              const beat = now - Date.parse(r.last_heartbeat_at);
              const staleBeat =
                r.stale || !Number.isFinite(beat) || beat >= 600000;
              return (
                <section className={s.runner} key={r.name}>
                  <div className={s.info} data-old={offline || staleBeat}>
                    <h3>{r.name}</h3>
                    <span>
                      {staleBeat ? 'Stale heartbeat' : 'Heartbeat'} ·{' '}
                      {Number.isFinite(beat)
                        ? duration(beat) + ' ago'
                        : 'unknown'}
                    </span>
                    <p>
                      {r.current_task_id
                        ? (data.tasks.find((t) => t.id === r.current_task_id)
                            ?.title ?? r.current_task_id)
                        : 'Idle'}
                    </p>
                  </div>
                  <div data-old={old}>
                    <span>
                      {Number.isFinite(age)
                        ? (old ? 'Stale quota' : 'Quota') +
                          ' · ' +
                          duration(age) +
                          ' old'
                        : 'Quota unavailable'}
                    </span>
                    {r.quota.length > 0 ? (
                      <div className={s.buckets}>
                        {r.quota.map((b, i) => (
                          <Quota
                            key={`${b.provider}:${b.group}:${b.window}:${i}`}
                            bucket={b}
                            old={old}
                            now={now}
                          />
                        ))}
                      </div>
                    ) : (
                      Number.isFinite(age) && <p>No quota buckets reported</p>
                    )}
                  </div>
                </section>
              );
            })}
            <h2>Queue</h2>
            {approve.error && <p role="alert">{approve.error.message}</p>}
            <div className={s.board}>
              {columns.map((label, i) => {
                const tasks = data.tasks.filter((t) =>
                  i === 4
                    ? ['failed', 'blocked'].includes(t.status)
                    : t.status === label.toLowerCase(),
                );
                return (
                  <section key={label} className={s.column}>
                    <div className={s.row}>
                      <h3>{label}</h3>
                      <span>{tasks.length}</span>
                    </div>
                    {tasks.map((t) => (
                      <article key={t.id}>
                        <span>{t.repo}</span>
                        <h3>{t.title}</h3>
                        <p>
                          {[t.agent, t.profile].filter(Boolean).join(' / ')}
                        </p>
                        <span>
                          {t.risk} risk ·{' '}
                          {t.claimed_at
                            ? duration(
                                (i === 2 ? now : Date.parse(t.updated_at)) -
                                  Date.parse(t.claimed_at),
                              )
                            : 'Not started'}
                          {i === 4 ? ' · ' + t.status : ''}
                        </span>
                        {t.pr_url && /^https:\/\//i.test(t.pr_url) && (
                          <p>
                            <a href={t.pr_url} target="_blank" rel="noreferrer">
                              View PR ↗
                            </a>
                          </p>
                        )}
                        {i === 0 && (
                          <button
                            type="button"
                            disabled={offline || approve.isPending}
                            onClick={() => {
                              if (
                                confirm(
                                  'Approve “' + t.title + '” for execution?',
                                )
                              )
                                approve.mutate(t.id);
                            }}
                          >
                            Approve
                          </button>
                        )}
                      </article>
                    ))}
                  </section>
                );
              })}
            </div>
          </>
        )}
      </div>
    </main>
  );
}
