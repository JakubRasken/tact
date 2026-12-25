import {
  Clock,
  MessageSquare,
  Paperclip,
  SquareCheckBig,
  CircleCheck,
} from 'lucide-react';
import type { Card, Label } from '@tact/shared';
import { displayDate, localDay, initials, ink } from './model';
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
}: {
  email: string;
  size?: 'sm' | 'md';
}) {
  return (
    <span
      className={s.avatar}
      data-size={size}
      style={{ background: avatarColor(email), color: '#141418' }}
      title={email}
      aria-label={email}
    >
      {initials(email)}
    </span>
  );
}

export function Chip({ label }: { label: Label }) {
  return (
    <span
      className={s.chip}
      style={{ background: label.color, color: ink(label.color) }}
      title={label.name}
    >
      {label.name}
    </span>
  );
}
export function CardBadges({ card }: { card: Card }) {
  const meta = card.badges;
  if (
    !meta ||
    (!meta.total &&
      !meta.comments &&
      !meta.attachments &&
      !meta.assigneeEmail &&
      !card.completed &&
      !card.dueDate)
  )
    return null;
  const overdue = card.dueDate && card.dueDate < localDay() && !card.completed;
  return (
    <span className={`${s.badges} tabular`}>
      {(card.completed || card.dueDate) && (
        <span
          className={card.completed ? s.done : overdue ? s.late : undefined}
          title={card.completed ? 'Complete' : overdue ? 'Overdue' : 'Due date'}
        >
          {card.completed ? <CircleCheck /> : <Clock />}
          {card.dueDate && displayDate(card.dueDate)}
        </span>
      )}
      {meta.comments > 0 && (
        <span title="Comments">
          <MessageSquare />
          {meta.comments}
        </span>
      )}
      {meta.attachments > 0 && (
        <span title="Attachments">
          <Paperclip />
          {meta.attachments}
        </span>
      )}
      {meta.total > 0 && (
        <span
          title="Checklist"
          className={meta.done === meta.total ? s.done : undefined}
        >
          <SquareCheckBig />
          {meta.done}/{meta.total}
        </span>
      )}
      {meta.assigneeEmail && <Avatar email={meta.assigneeEmail} size="sm" />}
    </span>
  );
}
