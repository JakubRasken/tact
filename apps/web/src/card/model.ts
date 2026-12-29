import { createContext, useContext } from 'react';
import type { BoardDetail, CardDetail, User } from '@tact/shared';

export type Panel =
  | 'Add'
  | 'Labels'
  | 'Dates'
  | 'Members'
  | 'Checklist'
  | 'Cover'
  | 'Attachment'
  | 'Actions';

export type Write = {
  path: string;
  method?: 'PATCH' | 'DELETE' | 'POST' | 'PUT';
  body?: unknown;
};

export type Store = {
  card: CardDetail;
  board: BoardDetail;
  boardId: string;
  user: User;
  pending: boolean;
  write: (request: Write) => Promise<boolean>;
  patch: (
    body: Partial<
      Pick<
        CardDetail,
        | 'title'
        | 'description'
        | 'completed'
        | 'startDate'
        | 'dueDate'
        | 'assigneeId'
        | 'coverColor'
        | 'coverAttachmentId'
      >
    >,
  ) => Promise<boolean>;
  open: (panel: Panel, anchor: HTMLElement) => void;
  activePanel?: Panel;
  dismiss: () => void;
  attach: (file: File) => void;
  notify: (message: string) => void;
  confirm: (question: string, action: () => void) => void;
};

export const CardContext = createContext<Store | null>(null);

export function useCard() {
  const value = useContext(CardContext);
  if (!value) throw new Error('Missing card context');
  return value;
}

export function localDay(date = new Date()) {
  return [
    String(date.getFullYear()).padStart(4, '0'),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

export function initialDates(card: Pick<CardDetail, 'startDate' | 'dueDate'>, today: string) {
  const startDate = card.startDate ?? '';
  const dueDate = card.dueDate ?? (startDate ? '' : today);
  return { startDate, dueDate, month: new Date((dueDate || startDate) + 'T12:00:00') };
}

export function subscribeLocalDay(onChange: () => void) {
  function schedule() {
    const now = new Date();
    const midnight = new Date(now);
    midnight.setHours(24, 0, 0, 0);
    return setTimeout(() => {
      timer = schedule();
      onChange();
    }, midnight.getTime() - now.getTime());
  }
  let timer = schedule();
  return () => clearTimeout(timer);
}

export function displayDate(value: string) {
  const date = new Date(value + 'T12:00:00');
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year:
      date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  });
}

export function cardDateLabel({ startDate, dueDate }: Pick<CardDetail, 'startDate' | 'dueDate'>) {
  if (startDate && dueDate) return `${displayDate(startDate)} – ${displayDate(dueDate)}`;
  if (dueDate) return displayDate(dueDate);
  return startDate ? `Starts ${displayDate(startDate)}` : null;
}

export function initials(email: string) {
  const parts = email.split('@')[0].split(/[._-]/).filter(Boolean);
  return (
    parts
      .map((s) => s[0])
      .slice(0, 2)
      .join('') || email[0]
  ).toUpperCase();
}

export function ink(hex: string) {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((n) => (n < 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.2 ? '#101820' : '#fff';
}
