export const DUE_SOON_DAYS = 7;

export type DueStatus =
  | 'none'
  | 'completed'
  | 'overdue'
  | 'today'
  | 'soon'
  | 'upcoming';

export interface CalendarDateParts {
  year: number;
  month: number;
  day: number;
}

export interface DueDateCardLike {
  dueDate: string | null;
  completed: boolean;
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function formatCalendarDate(
  year: number,
  month: number,
  day: number,
): string {
  return [
    String(year).padStart(4, '0'),
    String(month).padStart(2, '0'),
    String(day).padStart(2, '0'),
  ].join('-');
}

export function parseIsoDate(value: string): CalendarDateParts | null {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, day);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export function addCalendarDays(isoDate: string, days: number): string {
  const parts = parseIsoDate(isoDate);
  if (!parts) {
    throw new RangeError(`Invalid ISO date: ${isoDate}`);
  }
  const next = new Date(0);
  next.setUTCFullYear(parts.year, parts.month - 1, parts.day + days);
  return formatCalendarDate(
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
  );
}

export function localCalendarDate(
  date = new Date(),
  timeZone?: string,
): string {
  if (timeZone) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const year = Number(parts.find((part) => part.type === 'year')?.value);
    const month = Number(parts.find((part) => part.type === 'month')?.value);
    const day = Number(parts.find((part) => part.type === 'day')?.value);
    return formatCalendarDate(year, month, day);
  }
  return formatCalendarDate(
    date.getFullYear(),
    date.getMonth() + 1,
    date.getDate(),
  );
}

export function getDueStatus(
  card: DueDateCardLike,
  today: string,
  soonDays = DUE_SOON_DAYS,
): DueStatus {
  if (card.completed) return 'completed';
  if (!card.dueDate) return 'none';
  if (card.dueDate < today) return 'overdue';
  if (card.dueDate === today) return 'today';
  const cutoff = addCalendarDays(today, soonDays);
  if (card.dueDate <= cutoff) return 'soon';
  return 'upcoming';
}

export function isCardOverdue(card: DueDateCardLike, today: string): boolean {
  return getDueStatus(card, today) === 'overdue';
}

export function isCardDueToday(card: DueDateCardLike, today: string): boolean {
  return getDueStatus(card, today) === 'today';
}

export function isCardDueSoon(
  card: DueDateCardLike,
  today: string,
  soonDays = DUE_SOON_DAYS,
): boolean {
  const status = getDueStatus(card, today, soonDays);
  return status === 'today' || status === 'soon';
}

export function compareDueDates(
  a: string | null | undefined,
  b: string | null | undefined,
): number {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function calendarMonthDays(
  year: number,
  monthIndex: number,
): {
  firstWeekday: number;
  days: Array<{ date: string; day: number }>;
} {
  const first = new Date(0);
  first.setUTCFullYear(year, monthIndex, 1);
  const last = new Date(0);
  last.setUTCFullYear(year, monthIndex + 1, 0);
  const normalizedYear = first.getUTCFullYear();
  const normalizedMonth = first.getUTCMonth() + 1;
  const daysInMonth = last.getUTCDate();
  return {
    firstWeekday: first.getUTCDay(),
    days: Array.from({ length: daysInMonth }, (_, i) => ({
      date: formatCalendarDate(normalizedYear, normalizedMonth, i + 1),
      day: i + 1,
    })),
  };
}
