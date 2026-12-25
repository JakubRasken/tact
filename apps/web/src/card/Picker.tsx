import { useEffect, useState } from 'react';
import {
  Archive,
  Trash2,
  Pencil,
  Tag,
  Clock,
  UserRoundPlus,
  SquareCheckBig,
  Paperclip,
  Check,
  Upload,
} from 'lucide-react';
import type { Label } from '@tact/shared';
import { displayDate, useCard, type Panel } from './model';
import { Dates } from './Dates';
import { Avatar, Chip } from './Badges';
import { SmokedMenu, SmokedMenuRow, SmokedSubmenu } from '../components/SmokedMenu';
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

  if (editing !== undefined) {
    return (
      <form
        className={s.submenuForm}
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
  }

  return (
    <div className={s.submenuStack}>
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
              type="button"
              className="icon"
              aria-label={'Edit ' + label.name}
              onClick={() => edit(label)}
            >
              <Pencil />
            </button>
          </div>
        );
      })}
      <button type="button" className={s.wide} onClick={() => edit(null)}>
        Create label
      </button>
    </div>
  );
}

function Members() {
  const { card, patch, pending, dismiss } = useCard();
  return (
    <div className={s.submenuStack}>
      {card.members.map((member) => (
        <button
          type="button"
          key={member.id}
          className={s.option}
          disabled={pending}
          aria-pressed={card.assigneeId === member.id}
          onClick={async () => {
            if (
              await patch({
                assigneeId: card.assigneeId === member.id ? null : member.id,
              })
            ) {
              dismiss();
            }
          }}
        >
          <Avatar email={member.email} size="sm" />
          <span className="truncate">{member.email}</span>
          {card.assigneeId === member.id && <Check />}
        </button>
      ))}
    </div>
  );
}

function UploadFile() {
  const { attach, pending } = useCard();
  return (
    <label
      className={s.upload}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (!pending && e.dataTransfer.files[0]) {
          attach(e.dataTransfer.files[0]);
        }
      }}
    >
      <Upload />
      <span>Choose a file</span>
      <small>10 MB max</small>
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

type ExpandableSection = 'Labels' | 'Members' | 'Dates' | 'Attachment';

function initialSection(panel: Panel): ExpandableSection | null {
  if (
    panel === 'Labels' ||
    panel === 'Members' ||
    panel === 'Dates' ||
    panel === 'Attachment'
  ) {
    return panel;
  }
  return null;
}

export function Picker({ panel, anchor, remove }: PickerProps) {
  const { card, dismiss, addItem, confirm } = useCard();
  const [expanded, setExpanded] = useState<ExpandableSection | null>(() =>
    initialSection(panel),
  );

  useEffect(() => {
    setExpanded(initialSection(panel));
  }, [panel]);

  if (panel === 'Actions') {
    return (
      <SmokedMenu
        anchor={anchor}
        label="Card actions"
        align="right"
        width={232}
        portal={false}
        onClose={dismiss}
      >
        {({ onRowEnter }) => (
          <>
            <SmokedMenuRow
              icon={<Archive />}
              label="Archive"
              value="Hide"
              onEnter={onRowEnter}
              onClick={() => confirm('Archive this card?', () => remove(false))}
            />
            <SmokedMenuRow
              icon={<Trash2 />}
              label="Delete"
              value="Permanent"
              destructive
              onEnter={onRowEnter}
              onClick={() =>
                confirm('Permanently delete this card and its files?', () =>
                  remove(true),
                )
              }
            />
          </>
        )}
      </SmokedMenu>
    );
  }

  const assignedMember = card.members.find((m) => m.id === card.assigneeId);
  const doneChecklist = card.checklist.filter((i) => i.completed).length;

  function toggle(section: ExpandableSection) {
    setExpanded((prev) => (prev === section ? null : section));
  }

  return (
    <SmokedMenu
      anchor={anchor}
      label={panel === 'Add' ? 'Card options' : panel}
      align="left"
      width={318}
      portal={false}
      onClose={dismiss}
    >
      {({ onRowEnter, clearHighlight }) => (
        <>
          <SmokedSubmenu
            expanded={expanded === 'Labels'}
            trigger={
              <SmokedMenuRow
                icon={<Tag />}
                label="Labels"
                value={
                  card.labels.length > 0 ? String(card.labels.length) : 'None'
                }
                chevron
                expanded={expanded === 'Labels'}
                onEnter={onRowEnter}
                onClick={() => {
                  clearHighlight();
                  toggle('Labels');
                }}
              />
            }
          >
            <Labels />
          </SmokedSubmenu>

          <SmokedSubmenu
            expanded={expanded === 'Members'}
            trigger={
              <SmokedMenuRow
                icon={<UserRoundPlus />}
                label="Assignee"
                value={
                  assignedMember
                    ? assignedMember.email.split('@')[0]
                    : 'Unassigned'
                }
                chevron
                expanded={expanded === 'Members'}
                onEnter={onRowEnter}
                onClick={() => {
                  clearHighlight();
                  toggle('Members');
                }}
              />
            }
          >
            <Members />
          </SmokedSubmenu>

          <SmokedSubmenu
            expanded={expanded === 'Dates'}
            trigger={
              <SmokedMenuRow
                icon={<Clock />}
                label="Due date"
                value={card.dueDate ? displayDate(card.dueDate) : 'None'}
                chevron
                expanded={expanded === 'Dates'}
                onEnter={onRowEnter}
                onClick={() => {
                  clearHighlight();
                  toggle('Dates');
                }}
              />
            }
          >
            <Dates />
          </SmokedSubmenu>

          <SmokedMenuRow
            icon={<SquareCheckBig />}
            label="Checklist"
            value={
              card.checklist.length > 0
                ? `${doneChecklist}/${card.checklist.length}`
                : 'Add'
            }
            onEnter={onRowEnter}
            onClick={addItem}
          />

          <SmokedSubmenu
            expanded={expanded === 'Attachment'}
            trigger={
              <SmokedMenuRow
                icon={<Paperclip />}
                label="Attachment"
                value={
                  card.attachments.length > 0
                    ? String(card.attachments.length)
                    : 'Upload'
                }
                chevron
                expanded={expanded === 'Attachment'}
                onEnter={onRowEnter}
                onClick={() => {
                  clearHighlight();
                  toggle('Attachment');
                }}
              />
            }
          >
            <UploadFile />
          </SmokedSubmenu>
        </>
      )}
    </SmokedMenu>
  );
}
