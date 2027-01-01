import { createContext, useContext, useSyncExternalStore } from 'react';
import {
  localCalendarDate,
  parseIsoDate,
  type BoardDetail,
  type CardDetail,
  type User,
} from '@tact/shared';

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
  return localCalendarDate(date);
}

export function localNoonDate(value: string): Date | null {
  const parts = parseIsoDate(value);
  if (!parts) return null;
  const date = new Date(parts.year, parts.month - 1, parts.day, 12, 0, 0, 0);
  date.setFullYear(parts.year, parts.month - 1, parts.day);
  return date;
}

export function initialDates(card: Pick<CardDetail, 'startDate' | 'dueDate'>, today: string) {
  const startDate = card.startDate ?? '';
  const dueDate = card.dueDate ?? (startDate ? '' : today);
  const anchor = dueDate || startDate || today;
  return {
    startDate,
    dueDate,
    month: localNoonDate(anchor) ?? localNoonDate(today) ?? new Date(),
  };
}

const dayListeners = new Set<() => void>();
let dayTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleLocalDayTimer() {
  const now = new Date();
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  const delay = Math.max(1, midnight.getTime() - now.getTime());
  dayTimer = setTimeout(() => {
    dayTimer = undefined;
    if (dayListeners.size > 0) {
      scheduleLocalDayTimer();
    }
    for (const listener of [...dayListeners]) {
      listener();
    }
    if (dayListeners.size === 0 && dayTimer !== undefined) {
      clearTimeout(dayTimer);
      dayTimer = undefined;
    }
  }, delay);
}

export function subscribeLocalDay(onChange: () => void) {
  dayListeners.add(onChange);
  if (dayTimer === undefined) {
    scheduleLocalDayTimer();
  }
  return () => {
    dayListeners.delete(onChange);
    if (dayListeners.size === 0 && dayTimer !== undefined) {
      clearTimeout(dayTimer);
      dayTimer = undefined;
    }
  };
}

export function useLocalDay() {
  return useSyncExternalStore(subscribeLocalDay, localDay, localDay);
}

export function displayDate(value: string, today = localDay()) {
  const parts = parseIsoDate(value);
  if (!parts) return value;
  const date = new Date(0);
  date.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  const todayYear = parseIsoDate(today)?.year ?? new Date().getFullYear();
  return date.toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: parts.year === todayYear ? undefined : 'numeric',
  });
}

export function cardDateLabel(
  { startDate, dueDate }: Pick<CardDetail, 'startDate' | 'dueDate'>,
  today = localDay(),
) {
  if (startDate && dueDate) {
    return `${displayDate(startDate, today)} – ${displayDate(dueDate, today)}`;
  }
  if (dueDate) return displayDate(dueDate, today);
  return startDate ? `Starts ${displayDate(startDate, today)}` : null;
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
