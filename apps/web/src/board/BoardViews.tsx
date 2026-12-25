import { useState } from 'react';
import type { BoardDetail, Card } from '@tact/shared';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  SquareCheckBig,
} from 'lucide-react';
import { Avatar, Chip } from '../card/Badges';
import { displayDate, localDay } from '../card/model';
import s from './BoardViews.module.css';

interface ViewProps {
  board: BoardDetail;
  onOpenCard: (id: string) => void;
  onToggleComplete?: (card: Card) => void;
}

type TableRow = { card: Card; listTitle: string };

export function BoardTableView({
  board,
  onOpenCard,
  onToggleComplete,
}: ViewProps) {
  const rows: TableRow[] = board.lists.flatMap((list) =>
    list.cards.map((card) => ({ card, listTitle: list.title })),
  );
  const today = localDay();

  return (
    <div className={s.tableWrap}>
      <table className={s.table}>
        <thead>
          <tr>
            <th>Card</th>
            <th>List</th>
            <th>Labels</th>
            <th>Members</th>
            <th>Due date</th>
            <th>Checklist</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={6} className={s.emptyCell}>
                No matching cards
              </td>
            </tr>
          ) : (
            rows.map(({ card, listTitle }) => {
              const assignees = card.badges?.assignees ?? [];
              const overdue =
                card.dueDate && card.dueDate < today && !card.completed;
              return (
                <tr key={card.id} onClick={() => onOpenCard(card.id)}>
                  <td>
                    <div className={s.cardCell}>
                      {onToggleComplete && (
                        <button
                          type="button"
                          className={s.checkBtn}
                          aria-label={
                            card.completed ? 'Mark incomplete' : 'Mark complete'
                          }
                          aria-pressed={card.completed}
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleComplete(card);
                          }}
                        >
                          {card.completed ? <CheckCircle2 /> : <Circle />}
                        </button>
                      )}
                      {card.coverColor && (
                        <span
                          className={s.coverDot}
                          style={{ background: card.coverColor }}
                          aria-hidden="true"
                        />
                      )}
                      <span
                        className="truncate"
                        data-completed={card.completed || undefined}
                      >
                        {card.title}
                      </span>
                    </div>
                  </td>
                  <td>
                    <span className={s.listPill}>{listTitle}</span>
                  </td>
                  <td>
                    <div className={s.tableLabels}>
                      {card.badges?.labels.map((lbl) => (
                        <Chip key={lbl.id} label={lbl} />
                      ))}
                    </div>
                  </td>
                  <td>
                    <div className={s.tableMembers}>
                      {assignees.map((m) => (
                        <Avatar key={m.id} email={m.email} size="sm" />
                      ))}
                    </div>
                  </td>
                  <td className="tabular">
                    {card.dueDate ? (
                      <span
                        className={s.dateCell}
                        data-done={card.completed || undefined}
                        data-late={overdue || undefined}
                      >
                        {displayDate(card.dueDate)}
                      </span>
                    ) : (
                      <span className={s.mutedCell}>—</span>
                    )}
                  </td>
                  <td className="tabular">
                    {card.badges && card.badges.total > 0 ? (
                      <span className={s.checkCell}>
                        <SquareCheckBig />
                        {card.badges.done}/{card.badges.total}
                      </span>
                    ) : (
                      <span className={s.mutedCell}>—</span>
                    )}
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}

export function BoardCalendarView({ board, onOpenCard }: ViewProps) {
  const [cursor, setCursor] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const firstWeekday = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const today = localDay();

  const byDate = new Map<string, Array<{ card: Card; listTitle: string }>>();
  let unscheduled = 0;
  for (const list of board.lists) {
    for (const card of list.cards) {
      if (!card.dueDate) {
        unscheduled++;
        continue;
      }
      const listBucket = byDate.get(card.dueDate) ?? [];
      listBucket.push({ card, listTitle: list.title });
      byDate.set(card.dueDate, listBucket);
    }
  }

  const cells: Array<{ date: string; day: number } | null> = [
    ...Array.from({ length: firstWeekday }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => ({
      date: localDay(new Date(year, month, i + 1)),
      day: i + 1,
    })),
  ];

  return (
    <div className={s.calWrap}>
      <div className={s.calBar}>
        <div className={s.calNav}>
          <button
            type="button"
            className="icon"
            aria-label="Previous month"
            onClick={() => setCursor(new Date(year, month - 1, 1))}
          >
            <ChevronLeft />
          </button>
          <h2>
            {cursor.toLocaleDateString('en-US', {
              month: 'long',
              year: 'numeric',
            })}
          </h2>
          <button
            type="button"
            className="icon"
            aria-label="Next month"
            onClick={() => setCursor(new Date(year, month + 1, 1))}
          >
            <ChevronRight />
          </button>
        </div>
        <button
          type="button"
          className={s.toolPill}
          onClick={() => {
            const now = new Date();
            setCursor(new Date(now.getFullYear(), now.getMonth(), 1));
          }}
        >
          Today
        </button>
        {unscheduled > 0 && (
          <span className={`${s.calMeta} tabular`}>
            {unscheduled} without due date
          </span>
        )}
      </div>

      <div className={s.calGrid}>
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
          <div key={d} className={s.calWeekday}>
            {d}
          </div>
        ))}
        {cells.map((cell, idx) =>
          cell ? (
            <div
              key={cell.date}
              className={s.calCell}
              data-today={cell.date === today || undefined}
            >
              <span className={`${s.calDay} tabular`}>{cell.day}</span>
              <div className={s.calEvents}>
                {(byDate.get(cell.date) ?? []).map(({ card }) => (
                  <button
                    key={card.id}
                    type="button"
                    className={s.calCard}
                    data-completed={card.completed || undefined}
                    style={
                      card.coverColor
                        ? { borderLeftColor: card.coverColor }
                        : undefined
                    }
                    onClick={() => onOpenCard(card.id)}
                  >
                    <span className="truncate">{card.title}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div key={`blank-${idx}`} className={s.calBlank} />
          ),
        )}
      </div>
    </div>
  );
}
