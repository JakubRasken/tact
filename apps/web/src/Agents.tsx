import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { api } from './lib/api';
import {
  columns,
  duration,
  inColumn,
  quotaBar,
  quotaReset,
  runnerFreshness,
} from './agentsOverview';
import s from './Agents.module.css';

import type { Overview } from '@tact/shared';
type Bucket = Overview['runners'][number]['quota'][number];

function Quota({
  bucket: b,
  now,
  old,
}: {
  bucket: Bucket;
  now: number;
  old: boolean;
}) {
  const reset = quotaReset(b.reset_at, now);
  const { pct, percent, label } = quotaBar(b);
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
        <span>{label}</span>
        <strong style={{ color }}>{percent}</strong>
      </div>
      <div
        className={s.track}
        role="progressbar"
        aria-label={label}
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={percent}
      >
        <div style={{ background: color, width: percent }} />
      </div>
      {reset && (
        <div>
          <strong>Resets {reset.time}</strong> · {reset.countdown}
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
        {query.isLoading && <p role="status">Loading Helicon…</p>}
        {query.error && <p role="alert">{query.error.message}</p>}
        {data && (
          <>
            <div className={s.row}>
              <h2>Runners</h2>
              <span>Reset times in Prague</span>
            </div>
            {offline && (
              <p role="status">
                Showing last snapshot · {duration(time - query.dataUpdatedAt)}{' '}
                old
              </p>
            )}
            {!data.runners.length && <p>No runners registered</p>}
            {data.runners.map((r) => {
              const { age, old, beat, staleBeat } = runnerFreshness(r, now, offline);
              return (
                <section className={s.runner} key={r.name} aria-label={r.name}>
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
                  inColumn(t.status, label),
                );
                return (
                  <section key={label} className={s.column} aria-label={label}>
                    <div className={s.row}>
                      <h3>{label}</h3>
                      <span>{tasks.length}</span>
                    </div>
                    {tasks.map((t) => (
                      <article key={t.id}>
                        <span>{t.repo}</span>
                        <h4>{t.title}</h4>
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
                            <a
                              href={t.pr_url}
                              target="_blank"
                              rel="noreferrer"
                              aria-label={`View PR for ${t.title} (opens in new tab)`}
                            >
                              View PR ↗
                            </a>
                          </p>
                        )}
                        {i === 0 && (
                          <button
                            type="button"
                            aria-label={`Approve ${t.title}`}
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
