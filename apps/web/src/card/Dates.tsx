import { useState } from 'react';
import { calendarMonthDays } from '@tact/shared';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { initialDates, localNoonDate, useCard, useLocalDay } from './model';
import s from './Card.module.css';

export function Dates() {
  const { card, patch, pending, dismiss } = useCard();
  const today = useLocalDay();
  const [initial] = useState(() => initialDates(card, today));
  const [startDate, setStartDate] = useState(initial.startDate);
  const [dueDate, setDueDate] = useState(initial.dueDate);
  const [month, setMonth] = useState(initial.month);
  const year = month.getFullYear(),
    m = month.getMonth();
  const { firstWeekday: first, days } = calendarMonthDays(year, m);

  async function save(nextStart: string | null, nextDue: string | null) {
    if (await patch({ startDate: nextStart, dueDate: nextDue })) dismiss();
  }

  return (
    <form
      className={s.submenuForm}
      onSubmit={(e) => {
        e.preventDefault();
        void save(startDate || null, dueDate || null);
      }}
    >
      <div className={s.month}>
        <button
          type="button"
          className="icon"
          aria-label="Previous month"
          onClick={() => setMonth(new Date(year, m - 1, 1, 12))}
        >
          <ChevronLeft aria-hidden="true" />
        </button>
        <strong aria-live="polite">
          {month.toLocaleDateString('en-US', {
            month: 'long',
            year: 'numeric',
          })}
        </strong>
        <button
          type="button"
          className="icon"
          aria-label="Next month"
          onClick={() => setMonth(new Date(year, m + 1, 1, 12))}
        >
          <ChevronRight aria-hidden="true" />
        </button>
      </div>
      <div className={`${s.calendar} tabular`}>
        {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d) => (
          <span key={d} aria-hidden="true">
            {d}
          </span>
        ))}
        {days.map(({ date, day }, i) => (
          <button
            type="button"
            key={date}
            style={i === 0 ? { gridColumnStart: first + 1 } : undefined}
            aria-label={date}
            aria-pressed={dueDate === date}
            aria-current={date === today ? 'date' : undefined}
            onClick={() => setDueDate(date)}
          >
            {day}
          </button>
        ))}
      </div>
      <label>
        Start date
        <input
          type="date"
          value={startDate}
          onChange={(e) => setStartDate(e.target.value)}
        />
      </label>
      <label style={{ marginTop: 8 }}>
        Due date
        <input
          type="date"
          value={dueDate}
          onChange={(e) => {
            const v = e.target.value;
            setDueDate(v);
            const parsed = localNoonDate(v);
            if (parsed) setMonth(parsed);
          }}
        />
      </label>
      <div className="actions">
        {(card.dueDate || card.startDate) && (
          <button
            type="button"
            className="subtle"
            disabled={pending}
            onClick={() => void save(null, null)}
          >
            Remove
          </button>
        )}
        <button
          className="primary"
          disabled={pending || (!dueDate && !startDate)}
        >
          Save
        </button>
      </div>
    </form>
  );
}
