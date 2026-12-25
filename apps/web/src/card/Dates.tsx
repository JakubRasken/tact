import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { localDay, useCard } from './model';
import s from './Card.module.css';

export function Dates() {
  const { card, patch, pending, dismiss } = useCard();
  const today = localDay();
  const [value, setValue] = useState(card.dueDate ?? today);
  const [month, setMonth] = useState(new Date(value + 'T12:00:00'));
  const year = month.getFullYear(),
    m = month.getMonth();
  const first = new Date(year, m, 1).getDay();
  const count = new Date(year, m + 1, 0).getDate();
  async function save(dueDate: string | null) {
    if (await patch({ dueDate })) dismiss();
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save(value);
      }}
    >
      <div className={s.month}>
        <button
          type="button"
          className="icon"
          aria-label="Previous month"
          onClick={() => setMonth(new Date(year, m - 1, 1))}
        >
          <ChevronLeft />
        </button>
        <strong>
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
          <ChevronRight />
        </button>
      </div>
      <div className={`${s.calendar} tabular`}>
        {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d) => (
          <span key={d}>{d}</span>
        ))}
        {Array.from({ length: count }, (_, i) => {
          const date = localDay(new Date(year, m, i + 1));
          return (
            <button
              type="button"
              key={date}
              style={i === 0 ? { gridColumnStart: first + 1 } : undefined}
              aria-label={date}
              aria-pressed={value === date}
              aria-current={date === today ? 'date' : undefined}
              onClick={() => setValue(date)}
            >
              {i + 1}
            </button>
          );
        })}
      </div>
      <label>
        Due date
        <input
          type="date"
          value={value}
          required
          onChange={(e) => {
            const v = e.target.value;
            setValue(v);
            if (v) setMonth(new Date(v + 'T12:00:00'));
          }}
        />
      </label>
      <div className="actions">
        {card.dueDate && (
          <button
            type="button"
            className="subtle"
            disabled={pending}
            onClick={() => void save(null)}
          >
            Remove
          </button>
        )}
        <button className="primary" disabled={pending || !value}>
          Save
        </button>
      </div>
    </form>
  );
}
