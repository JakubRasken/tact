import { useMemo, useRef, useState } from 'react';
import type { BoardDetail, BoardMember, Label } from '@tact/shared';
import {
  Check,
  Clock,
  Filter,
  RotateCcw,
  Tag,
  Users,
} from 'lucide-react';
import {
  SmokedMenu,
  SmokedMenuRow,
  SmokedSubmenu,
} from '../components/SmokedMenu';
import { Avatar, Chip } from '../card/Badges';
import {
  activeFilterCount,
  emptyFilter,
  type BoardFilter,
  type DueFilter,
} from './filters';
import s from './BoardViews.module.css';

interface FilterMenuProps {
  board: BoardDetail;
  members: BoardMember[];
  filter: BoardFilter;
  onChange: (next: BoardFilter) => void;
}

type Section = 'labels' | 'members' | 'due';

const dueOptions: Array<{ id: DueFilter; label: string }> = [
  { id: 'overdue', label: 'Overdue' },
  { id: 'dueSoon', label: 'Due within 7 days' },
  { id: 'noDate', label: 'No due date' },
  { id: 'completed', label: 'Completed' },
];

export function FilterMenu({
  board,
  members,
  filter,
  onChange,
}: FilterMenuProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<Section | null>(null);

  const count = activeFilterCount(filter);

  // Collect unique labels currently present on the board
  const boardLabels = useMemo(() => {
    const labelMap = new Map<string, Label>();
    for (const list of board.lists) {
      for (const card of list.cards) {
        for (const lbl of card.badges?.labels ?? []) {
          labelMap.set(lbl.id, lbl);
        }
      }
    }
    return Array.from(labelMap.values()).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  }, [board]);

  function toggleLabel(id: string) {
    const exists = filter.labelIds.includes(id);
    onChange({
      ...filter,
      labelIds: exists
        ? filter.labelIds.filter((x) => x !== id)
        : [...filter.labelIds, id],
    });
  }

  function toggleMember(id: string) {
    const exists = filter.memberIds.includes(id);
    onChange({
      ...filter,
      memberIds: exists
        ? filter.memberIds.filter((x) => x !== id)
        : [...filter.memberIds, id],
    });
  }

  function toggle(section: Section) {
    setExpanded((prev) => (prev === section ? null : section));
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={s.toolPill}
        data-active={count > 0 || open}
        aria-label={count > 0 ? `Filter (${count} active)` : 'Filter'}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((prev) => !prev)}
      >
        <Filter aria-hidden="true" />
        <span>Filter</span>
        {count > 0 && <span className={`${s.pillBadge} tabular`}>{count}</span>}
      </button>

      {open && triggerRef.current && (
        <SmokedMenu
          anchor={triggerRef.current}
          label="Filter cards"
          align="right"
          width={308}
          onClose={() => setOpen(false)}
        >
          {({ onRowEnter, clearHighlight }) => (
            <>
              <div className={s.filterSearch}>
                <input
                  type="search"
                  placeholder="Keyword in title or description…"
                  aria-label="Filter by keyword"
                  value={filter.keyword}
                  onChange={(e) =>
                    onChange({ ...filter, keyword: e.target.value })
                  }
                />
              </div>

              <SmokedSubmenu
                expanded={expanded === 'labels'}
                trigger={
                  <SmokedMenuRow
                    icon={<Tag />}
                    label="Labels"
                    value={
                      filter.labelIds.length + (filter.noLabels ? 1 : 0) > 0
                        ? String(
                            filter.labelIds.length + (filter.noLabels ? 1 : 0),
                          )
                        : 'Any'
                    }
                    chevron
                    expanded={expanded === 'labels'}
                    onEnter={onRowEnter}
                    onClick={() => {
                      clearHighlight();
                      toggle('labels');
                    }}
                  />
                }
              >
                <div className={s.filterOptions}>
                  <button
                    type="button"
                    className={s.filterOpt}
                    data-selected={filter.noLabels}
                    aria-pressed={filter.noLabels}
                    onClick={() =>
                      onChange({ ...filter, noLabels: !filter.noLabels })
                    }
                  >
                    <span>No labels</span>
                    {filter.noLabels && <Check aria-hidden="true" />}
                  </button>
                  {boardLabels.map((lbl) => {
                    const selected = filter.labelIds.includes(lbl.id);
                    return (
                      <button
                        type="button"
                        key={lbl.id}
                        className={s.filterOpt}
                        data-selected={selected}
                        aria-pressed={selected}
                        onClick={() => toggleLabel(lbl.id)}
                      >
                        <Chip label={lbl} />
                        {selected && <Check aria-hidden="true" />}
                      </button>
                    );
                  })}
                  {boardLabels.length === 0 && (
                    <span className={s.filterMuted}>No labels on board yet</span>
                  )}
                </div>
              </SmokedSubmenu>

              <SmokedSubmenu
                expanded={expanded === 'members'}
                trigger={
                  <SmokedMenuRow
                    icon={<Users />}
                    label="Members"
                    value={
                      filter.memberIds.length + (filter.unassigned ? 1 : 0) > 0
                        ? String(
                            filter.memberIds.length +
                              (filter.unassigned ? 1 : 0),
                          )
                        : 'Any'
                    }
                    chevron
                    expanded={expanded === 'members'}
                    onEnter={onRowEnter}
                    onClick={() => {
                      clearHighlight();
                      toggle('members');
                    }}
                  />
                }
              >
                <div className={s.filterOptions}>
                  <button
                    type="button"
                    className={s.filterOpt}
                    data-selected={filter.unassigned}
                    aria-pressed={filter.unassigned}
                    onClick={() =>
                      onChange({ ...filter, unassigned: !filter.unassigned })
                    }
                  >
                    <span>Unassigned</span>
                    {filter.unassigned && <Check aria-hidden="true" />}
                  </button>
                  {members.map((m) => {
                    const selected = filter.memberIds.includes(m.id);
                    return (
                      <button
                        type="button"
                        key={m.id}
                        className={s.filterOpt}
                        data-selected={selected}
                        aria-pressed={selected}
                        onClick={() => toggleMember(m.id)}
                      >
                        <Avatar email={m.email} size="sm" decorative />
                        <span className="truncate">{m.email}</span>
                        {selected && <Check aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              </SmokedSubmenu>

              <SmokedSubmenu
                expanded={expanded === 'due'}
                trigger={
                  <SmokedMenuRow
                    icon={<Clock />}
                    label="Due date"
                    value={
                      dueOptions.find((d) => d.id === filter.due)?.label ??
                      'Any'
                    }
                    chevron
                    expanded={expanded === 'due'}
                    onEnter={onRowEnter}
                    onClick={() => {
                      clearHighlight();
                      toggle('due');
                    }}
                  />
                }
              >
                <div className={s.filterOptions}>
                  {dueOptions.map((opt) => {
                    const selected = filter.due === opt.id;
                    return (
                      <button
                        type="button"
                        key={opt.id}
                        className={s.filterOpt}
                        data-selected={selected}
                        aria-pressed={selected}
                        onClick={() =>
                          onChange({
                            ...filter,
                            due: selected ? null : opt.id,
                          })
                        }
                      >
                        <span>{opt.label}</span>
                        {selected && <Check aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              </SmokedSubmenu>

              {count > 0 && (
                <SmokedMenuRow
                  icon={<RotateCcw />}
                  label="Clear filters"
                  onEnter={onRowEnter}
                  onClick={() => onChange(emptyFilter)}
                />
              )}
            </>
          )}
        </SmokedMenu>
      )}
    </>
  );
}
