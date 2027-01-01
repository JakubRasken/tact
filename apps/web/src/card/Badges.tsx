import {
  CircleAlert,
  Clock,
  MessageSquare,
  Paperclip,
  SquareCheckBig,
  CircleCheck,
} from 'lucide-react';
import type { Card, Label } from '@tact/shared';
import { cardDateLabel, localDay, initials, ink } from './model';
import s from './Badges.module.css';

const avatarPalette = [
  '#f4a261',
  '#7fd1ae',
  '#e9c46a',
  '#f28b82',
  '#d4a373',
  '#c9c9d1',
];

export function avatarColor(email: string) {
  let hash = 2166136261;
  for (let i = 0; i < email.length; i++) {
    hash ^= email.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return avatarPalette[hash % avatarPalette.length];
}

export function Avatar({
  email,
  size = 'md',
  decorative = false,
}: {
  email: string;
  size?: 'sm' | 'md';
  decorative?: boolean;
}) {
  return (
    <span
      className={s.avatar}
      data-size={size}
      style={{ background: avatarColor(email), color: '#141418' }}
      title={decorative ? undefined : email}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : email}
      aria-hidden={decorative || undefined}
    >
      {initials(email)}
    </span>
  );
}

export function Chip({ label }: { label: Label }) {
  return (
    <span
      className={s.chip}
      style={{ backgroundColor: label.color, color: ink(label.color) }}
      title={label.name}
    >
      {label.name}
    </span>
  );
}
export function CardBadges({ card, today }: { card: Card; today?: string }) {
  const meta = card.badges;
  const assignees =
    meta?.assignees && meta.assignees.length > 0
      ? meta.assignees
      : meta?.assigneeEmail
        ? [{ id: card.assigneeId ?? 'primary', email: meta.assigneeEmail }]
        : [];
  if (
    !meta ||
    (!meta.total &&
      !meta.comments &&
      !meta.attachments &&
      assignees.length === 0 &&
      !card.completed &&
      !card.startDate &&
      !card.dueDate)
  )
    return null;
  const overdue =
    card.dueDate && card.dueDate < (today ?? localDay()) && !card.completed;
  const dateLabel = cardDateLabel(card);
  return (
    <span className={`${s.badges} tabular`}>
      {(card.completed || dateLabel) && (
        <span
          className={card.completed ? s.done : overdue ? s.late : undefined}
          title={card.completed ? 'Complete' : overdue ? 'Overdue' : 'Dates'}
        >
          {card.completed ? (
            <CircleCheck aria-hidden="true" />
          ) : overdue ? (
            <CircleAlert aria-hidden="true" />
          ) : (
            <Clock aria-hidden="true" />
          )}
          <span className="sr-only">
            {card.completed
              ? dateLabel
                ? 'Complete, '
                : 'Complete'
              : overdue
                ? 'Overdue, '
                : 'Due '}
          </span>
          {dateLabel}
        </span>
      )}
      {meta.comments > 0 && (
        <span title="Comments" data-comments-shortcut>
          <MessageSquare aria-hidden="true" />
          {meta.comments}
          <span className="sr-only">
            {meta.comments === 1 ? ' comment' : ' comments'}
          </span>
        </span>
      )}
      {meta.attachments > 0 && (
        <span title="Attachments">
          <Paperclip aria-hidden="true" />
          {meta.attachments}
          <span className="sr-only">
            {meta.attachments === 1 ? ' attachment' : ' attachments'}
          </span>
        </span>
      )}
      {meta.total > 0 && (
        <span
          title="Checklist"
          className={meta.done === meta.total ? s.done : undefined}
        >
          <SquareCheckBig aria-hidden="true" />
          <span aria-hidden="true">
            {meta.done}/{meta.total}
          </span>
          <span className="sr-only">
            {meta.done} of {meta.total} checklist items completed
          </span>
        </span>
      )}
      {assignees.length > 0 && (
        <span className={s.avatarGroup}>
          {assignees.slice(0, 3).map((m) => (
            <Avatar key={m.id} email={m.email} size="sm" />
          ))}
          {assignees.length > 3 && (
            <span
              className={s.more}
              aria-label={`${assignees.length - 3} more assigned`}
            >
              +{assignees.length - 3}
            </span>
          )}
        </span>
      )}
    </span>
  );
}
