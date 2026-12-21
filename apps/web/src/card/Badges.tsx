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

export function Avatar({ email }: { email: string }) {
  return (
    <span className={s.avatar} title={email} aria-label={email}>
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
    <span className={s.badges}>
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
      {meta.assigneeEmail && <Avatar email={meta.assigneeEmail} />}
    </span>
  );
}
