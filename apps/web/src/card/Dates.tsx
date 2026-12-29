import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { initialDates, localDay, useCard } from './model';
import s from './Card.module.css';

export function Dates() {
  const { card, patch, pending, dismiss } = useCard();
  const today = localDay();
  const [initial] = useState(() => initialDates(card, today));
  const [startDate, setStartDate] = useState(initial.startDate);
  const [dueDate, setDueDate] = useState(initial.dueDate);
  const [month, setMonth] = useState(initial.month);
  const year = month.getFullYear(),
    m = month.getMonth();
  const first = new Date(year, m, 1).getDay();
  const count = new Date(year, m + 1, 0).getDate();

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
          onClick={() => setMonth(new Date(year, m - 1, 1))}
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
          onClick={() => setMonth(new Date(year, m + 1, 1))}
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
        {Array.from({ length: count }, (_, i) => {
          const date = localDay(new Date(year, m, i + 1));
          return (
            <button
              type="button"
              key={date}
              style={i === 0 ? { gridColumnStart: first + 1 } : undefined}
              aria-label={date}
              aria-pressed={dueDate === date}
              aria-current={date === today ? 'date' : undefined}
              onClick={() => setDueDate(date)}
            >
              {i + 1}
            </button>
          );
        })}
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
            if (v) setMonth(new Date(v + 'T12:00:00'));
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
