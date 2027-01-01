import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { AccessError, api } from './lib/api';
import {
  COLUMN_TASK_LIMIT,
  COLUMN_TASK_STEP,
  columns,
  columnTasks,
  duration,
  quotaBar,
  quotaReset,
  runnerFreshness,
  sliceColumnTasks,
  type Column,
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
  const [columnLimits, setColumnLimits] = useState<Partial<Record<Column, number>>>({});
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
    refetchInterval: ({ state }) =>
      state.error instanceof AccessError ? false : 30000,
  });
  const approve = useMutation({
    mutationFn: (id: string) =>
      api<void>(
        '/agents/tasks/' + encodeURIComponent(id) + '/approve',
        'POST',
        {},
      ),
    onSettled: async (_, error) => {
      if (error instanceof AccessError) return;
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
          <ArrowLeft size={16} aria-hidden="true" /> Overview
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
            <RefreshCw size={15} aria-hidden="true" /> Refresh
          </button>
        </header>
        {query.isLoading && <p role="status">Loading Helicon…</p>}
        {query.error && <p role="alert">{query.error.message}</p>}
        {data && (
          <>
            {offline && (
              <p role="status">
                Showing last snapshot · {duration(time - query.dataUpdatedAt)}{' '}
                old
              </p>
            )}
            <h2>Task board</h2>
            {approve.error && <p role="alert">{approve.error.message}</p>}
            <div className={s.board}>
              {columns.map((label) => {
                const tasks = columnTasks(data.tasks, label);
                const { visible, total, nextBatch, canExpand, canCollapse } =
                  sliceColumnTasks(tasks, columnLimits[label] ?? COLUMN_TASK_LIMIT);
                return (
                  <section key={label} className={s.column} aria-label={label}>
                    <div className={s.row}>
                      <h3>{label}</h3>
                      <span className={s.count}>{total}</span>
                    </div>
                    {!total && <p className={s.empty}>No tasks</p>}
                    {visible.map((t) => {
                      const summary = t.description || t.prompt_summary;
                      const title = t.title || summary?.split('\n')[0].slice(0, 90) || 'Task ' + t.id;
                      return (
                        <article key={t.id}>
                          <span>{t.repo}</span>
                          <h4>{title}</h4>
                          {summary && summary !== title && (
                            <p className={s.summary}>{summary}</p>
                          )}
                          <p>
                            {[t.agent, t.profile].filter(Boolean).join(' / ')}
                          </p>
                          <span>
                            <strong className={s.status} data-status={t.status}>{t.status}</strong>
                            {' · '}{t.risk} risk ·{' '}
                            {t.claimed_at
                              ? duration(
                                  (t.status === 'running' ? now : Date.parse(t.updated_at)) -
                                    Date.parse(t.claimed_at),
                                )
                              : 'Not started'}
                          </span>
                          <details className={s.details}>
                            <summary>Task details</summary>
                            {t.description && <p>{t.description}</p>}
                            {t.prompt_summary && t.prompt_summary !== t.description && (
                              <p>Prompt summary · {t.prompt_summary}</p>
                            )}
                            <p>Task ID · {t.id}</p>
                            {Object.entries({
                              Created: t.created_at,
                              Claimed: t.claimed_at,
                              Completed: t.completed_at,
                            }).map(([label, date]) => date && (
                              <div key={label}>{label} <time dateTime={date}>{new Date(date).toLocaleString()}</time></div>
                            ))}
                          </details>
                          <small>Updated <time dateTime={t.updated_at}>{new Date(t.updated_at).toLocaleString()}</time></small>
                          {(t.additions != null || t.deletions != null) && (
                            <p className={s.diff}>
                              {t.additions != null && <span>+{t.additions}</span>}
                              {t.deletions != null && <span className={s.deletions}>−{t.deletions}</span>}
                            </p>
                          )}
                          {t.pr_url && /^https:\/\//i.test(t.pr_url) && (
                            <p>
                              <a
                                href={t.pr_url}
                                target="_blank"
                                rel="noreferrer"
                                aria-label={`View PR for ${title} (opens in new tab)`}
                              >
                                View PR ↗
                              </a>
                            </p>
                          )}
                          {t.status === 'queued' && (
                            <button
                              type="button"
                              aria-label={`Approve ${title}`}
                              disabled={offline || approve.isPending}
                              onClick={() => {
                                if (
                                  confirm(
                                    'Approve “' + title + '” for execution?',
                                  )
                                )
                                  approve.mutate(t.id);
                              }}
                            >
                              Approve
                            </button>
                          )}
                        </article>
                      );
                    })}
                    {(canExpand || canCollapse) && (
                      <div className={s.columnFooter}>
                        <span className={s.columnMeta}>
                          {canExpand
                            ? `Showing ${visible.length} of ${total}`
                            : `Showing all ${total}`}
                        </span>
                        <div className={s.columnActions}>
                          {canExpand && (
                            <button
                              type="button"
                              className={s.moreButton}
                              aria-label={`Show ${nextBatch} more in ${label}`}
                              onClick={() =>
                                setColumnLimits((prev) => {
                                  const shown = Math.min(
                                    prev[label] ?? COLUMN_TASK_LIMIT,
                                    total,
                                  );
                                  return {
                                    ...prev,
                                    [label]: Math.min(total, shown + COLUMN_TASK_STEP),
                                  };
                                })
                              }
                            >
                              Show {nextBatch} more
                            </button>
                          )}
                          {canCollapse && (
                            <button
                              type="button"
                              className={s.moreButton}
                              aria-label={`Collapse ${label} to ${COLUMN_TASK_LIMIT} tasks`}
                              onClick={() =>
                                setColumnLimits((prev) => {
                                  const next = { ...prev };
                                  delete next[label];
                                  return next;
                                })
                              }
                            >
                              Collapse
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
            <div className={s.row}>
              <h2>Crew</h2>
              <span>Reset times in Prague</span>
            </div>
            {!data.runners.length && <p>No runners registered</p>}
            {data.runners.map((r) => {
              const { age, old, beat, staleBeat } = runnerFreshness(r, now, offline);
              const current = data.tasks.find((t) => t.id === r.current_task_id);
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
                        ? current
                          ? current.agent + ' · ' + current.title
                          : r.current_task_id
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
                        : r.quota.length > 0
                          ? 'Stale quota · unknown'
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
          </>
        )}
      </div>
    </main>
  );
}
