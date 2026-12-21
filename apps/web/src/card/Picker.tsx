import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Archive,
  Trash2,
  Pencil,
  X,
  Tag,
  Clock,
  UserRoundPlus,
  SquareCheckBig,
  Paperclip,
  Check,
  Upload,
} from 'lucide-react';
import type { Label } from '@tact/shared';
import { useCard, type Panel } from './model';
import { Dates } from './Dates';
import { Avatar, Chip } from './Badges';
import s from './Card.module.css';

export const tools = {
  Labels: Tag,
  Dates: Clock,
  Checklist: SquareCheckBig,
  Members: UserRoundPlus,
  Attachment: Paperclip,
};
const palette = [
  '#baf3db',
  '#f8e6a0',
  '#fedec8',
  '#ffd5d2',
  '#dfd8fd',
  '#94c748',
  '#e2b203',
  '#faa53d',
  '#f87462',
  '#9f8fef',
  '#4bce97',
  '#579dff',
  '#60c6d2',
  '#e774bb',
  '#9fadbc',
  '#216e4e',
  '#0055cc',
  '#206a83',
  '#943d73',
  '#465469',
];

function Labels() {
  const { card, write, confirm, pending, boardId } = useCard();
  const [editing, setEditing] = useState<Label | null>();
  const [name, setName] = useState('');
  const [color, setColor] = useState(palette[0]);
  function edit(label: Label | null) {
    setName(label?.name ?? '');
    setColor(label?.color ?? palette[0]);
    setEditing(label);
  }
  if (editing !== undefined)
    return (
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await write({
            path: editing
              ? '/labels/' + editing.id
              : '/boards/' + boardId + '/labels',
            method: editing ? 'PATCH' : 'POST',
            body: { name, color },
          });
          if (ok) setEditing(undefined);
        }}
      >
        <label>
          Name
          <input
            autoFocus
            maxLength={64}
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className={s.palette}>
          {palette.map((hex) => (
            <button
              type="button"
              aria-label={'Color ' + hex}
              key={hex}
              style={{ background: hex }}
              aria-pressed={hex === color}
              onClick={() => setColor(hex)}
            >
              {hex === color && <Check />}
            </button>
          ))}
        </div>
        <div className="actions">
          {editing && (
            <button
              type="button"
              aria-label="Delete label"
              className="icon archive"
              onClick={() =>
                confirm(
                  'Delete this label from the whole board?',
                  () =>
                    void write({
                      path: '/labels/' + editing.id,
                      method: 'DELETE',
                    }),
                )
              }
            >
              <Trash2 />
            </button>
          )}
          <button
            type="button"
            className="subtle"
            onClick={() => setEditing(undefined)}
          >
            Cancel
          </button>
          <button className="primary" disabled={pending || !name.trim()}>
            {editing ? 'Save' : 'Create'}
          </button>
        </div>
      </form>
    );
  return (
    <>
      {card.availableLabels.map((label) => {
        const checked = card.labels.some((l) => l.id === label.id);
        return (
          <div className={s.labelRow} key={label.id}>
            <label>
              <input
                type="checkbox"
                checked={checked}
                disabled={pending}
                onChange={() =>
                  void write({
                    path: '/cards/' + card.id + '/labels/' + label.id,
                    method: checked ? 'DELETE' : 'PUT',
                  })
                }
              />
              <Chip label={label} />
            </label>
            <button
              className="icon"
              aria-label={'Edit ' + label.name}
              onClick={() => edit(label)}
            >
              <Pencil />
            </button>
          </div>
        );
      })}
      <button className={s.wide} onClick={() => edit(null)}>
        Create a new label
      </button>
    </>
  );
}

function Members() {
  const { card, patch, pending, dismiss } = useCard();
  return card.members.map((member) => (
    <button
      key={member.id}
      className={s.option}
      disabled={pending}
      aria-pressed={card.assigneeId === member.id}
      onClick={async () => {
        if (
          await patch({
            assigneeId: card.assigneeId === member.id ? null : member.id,
          })
        )
          dismiss();
      }}
    >
      <Avatar email={member.email} />
      <span className="truncate">{member.email}</span>
      {card.assigneeId === member.id && <Check />}
    </button>
  ));
}

function UploadFile() {
  const { attach, pending } = useCard();
  return (
    <label
      className={s.upload}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (!pending && e.dataTransfer.files[0])
          attach(e.dataTransfer.files[0]);
      }}
    >
      <Upload />
      Choose a file <small>10 MB max</small>
      <input
        disabled={pending}
        type="file"
        aria-label="Choose a file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) attach(file);
          e.target.value = '';
        }}
      />
    </label>
  );
}

export interface PickerProps {
  panel: Panel;
  anchor: HTMLElement;
  remove: (permanent: boolean) => void;
}
export function Picker({ panel, anchor, remove }: PickerProps) {
  const { open, dismiss, addItem, confirm } = useCard();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    function place() {
      const a = anchor.getBoundingClientRect();
      const above = a.top - 8,
        below = innerHeight - a.bottom - 8;
      el.style.left =
        Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, a.left)) + 'px';
      const ideal =
        below < el.offsetHeight && above > below
          ? a.top - el.offsetHeight - 6
          : a.bottom + 6;
      el.style.top =
        Math.max(8, Math.min(innerHeight - el.offsetHeight - 8, ideal)) + 'px';
    }
    place();
    el.focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
    };
  }, [anchor, panel]);
  useEffect(() => {
    function outside(e: PointerEvent) {
      if (
        e.target instanceof Node &&
        !ref.current?.contains(e.target) &&
        !anchor.contains(e.target)
      )
        dismiss();
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [anchor, dismiss]);
  return (
    <div
      ref={ref}
      className={s.picker}
      role="dialog"
      aria-label={panel}
      tabIndex={-1}
    >
      <header>
        <strong>{panel === 'Add' ? 'Add to card' : panel}</strong>
        <button className="icon" aria-label="Close menu" onClick={dismiss}>
          <X />
        </button>
      </header>
      {panel === 'Add' &&
        Object.entries(tools).map(([name, Icon]) => (
          <button
            key={name}
            className={s.option}
            onClick={() =>
              name === 'Checklist' ? addItem() : open(name as Panel, anchor)
            }
          >
            <Icon />
            {name}
          </button>
        ))}
      {panel === 'Labels' && <Labels />}
      {panel === 'Members' && <Members />}
      {panel === 'Dates' && <Dates />}
      {panel === 'Attachment' && <UploadFile />}
      {panel === 'Actions' && (
        <>
          <button
            className={s.option}
            onClick={() => confirm('Archive this card?', () => remove(false))}
          >
            <Archive />
            Archive
          </button>
          <button
            className={s.option + ' ' + s.destructive}
            onClick={() =>
              confirm('Permanently delete this card and its files?', () =>
                remove(true),
              )
            }
          >
            <Trash2 />
            Delete
          </button>
        </>
      )}
    </div>
  );
}
