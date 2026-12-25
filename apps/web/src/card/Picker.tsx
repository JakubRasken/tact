import { useEffect, useState } from 'react';
import {
  Archive,
  Check,
  Clock,
  Copy,
  Image as ImageIcon,
  Link2,
  Paperclip,
  Pencil,
  SquareCheckBig,
  Tag,
  Trash2,
  Upload,
  UserRoundPlus,
} from 'lucide-react';
import type { Label } from '@tact/shared';
import { displayDate, useCard, type Panel } from './model';
import { Dates } from './Dates';
import { Avatar, Chip } from './Badges';
import {
  SmokedMenu,
  SmokedMenuRow,
  SmokedSubmenu,
} from '../components/SmokedMenu';
import s from './Card.module.css';

export const tools = {
  Labels: Tag,
  Dates: Clock,
  Checklist: SquareCheckBig,
  Members: UserRoundPlus,
  Cover: ImageIcon,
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

const coverSwatches = [
  '#355e4b',
  '#6e5a2f',
  '#7a4b32',
  '#6e3438',
  '#3e4f63',
  '#2f575c',
  '#4c5742',
  '#4a4752',
  '#5c4a38',
  '#2f333b',
];

const IMAGE_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
]);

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
  const { card, write, pending } = useCard();
  const assigned = new Set(card.assigneeIds);
  return (
    <div className={s.submenuStack}>
      {card.members.map((member) => {
        const isAssigned = assigned.has(member.id);
        return (
          <button
            type="button"
            key={member.id}
            className={s.option}
            disabled={pending}
            aria-pressed={isAssigned}
            onClick={() =>
              void write({
                path: '/cards/' + card.id + '/members/' + member.id,
                method: isAssigned ? 'DELETE' : 'PUT',
              })
            }
          >
            <Avatar email={member.email} size="sm" />
            <span className="truncate">{member.email}</span>
            {isAssigned && <Check />}
          </button>
        );
      })}
    </div>
  );
}

function AddChecklistForm() {
  const { card, write, pending, dismiss } = useCard();
  const [title, setTitle] = useState('Checklist');

  return (
    <form
      className={s.submenuForm}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!title.trim() || pending) return;
        const ok = await write({
          path: '/cards/' + card.id + '/checklists',
          method: 'POST',
          body: { title: title.trim() },
        });
        if (ok) dismiss();
      }}
    >
      <label>
        Checklist title
        <input
          autoFocus
          maxLength={200}
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <div className="actions">
        <button className="primary" disabled={pending || !title.trim()}>
          Add
        </button>
      </div>
    </form>
  );
}

function CoverPicker() {
  const { card, patch, pending } = useCard();
  const imageAttachments = card.attachments.filter((a) =>
    IMAGE_MIME.has(a.contentType),
  );
  const hasCover = !!(card.coverColor || card.coverAttachmentId);

  return (
    <div className={s.submenuStack}>
      <div className={s.palette}>
        {coverSwatches.map((hex) => {
          const active = card.coverColor === hex && !card.coverAttachmentId;
          return (
            <button
              type="button"
              key={hex}
              aria-label={'Cover ' + hex}
              aria-pressed={active}
              style={{ background: hex }}
              disabled={pending}
              onClick={() =>
                void patch({ coverColor: hex, coverAttachmentId: null })
              }
            >
              {active && <Check />}
            </button>
          );
        })}
      </div>

      {imageAttachments.length > 0 && (
        <div className={s.coverThumbs}>
          {imageAttachments.map((img) => {
            const active = card.coverAttachmentId === img.id;
            return (
              <button
                type="button"
                key={img.id}
                className={s.coverThumb}
                aria-pressed={active}
                disabled={pending}
                onClick={() =>
                  void patch({ coverAttachmentId: img.id, coverColor: null })
                }
              >
                <img
                  src={`/api/attachments/${img.id}/preview`}
                  alt={img.filename}
                />
              </button>
            );
          })}
        </div>
      )}

      {hasCover && (
        <button
          type="button"
          className={s.wide}
          disabled={pending}
          onClick={() =>
            void patch({ coverColor: null, coverAttachmentId: null })
          }
        >
          Remove cover
        </button>
      )}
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

function CopyCardForm() {
  const { card, board, write, pending, dismiss, notify } = useCard();
  const [title, setTitle] = useState(`${card.title} (Copy)`.slice(0, 200));
  const [listId, setListId] = useState(card.listId);

  return (
    <form
      className={s.submenuForm}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!title.trim() || pending) return;
        const ok = await write({
          path: '/cards/' + card.id + '/copy',
          method: 'POST',
          body: { title: title.trim(), listId },
        });
        if (ok) {
          dismiss();
          notify('Card copied.');
        }
      }}
    >
      <label>
        Title
        <input
          autoFocus
          maxLength={200}
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label style={{ marginTop: 8 }}>
        List
        <select
          className={s.selectInput}
          value={listId}
          onChange={(e) => setListId(e.target.value)}
        >
          {board.lists.map((l) => (
            <option key={l.id} value={l.id}>
              {l.title}
            </option>
          ))}
        </select>
      </label>
      <div className="actions">
        <button className="primary" disabled={pending || !title.trim()}>
          Create copy
        </button>
      </div>
    </form>
  );
}

export interface PickerProps {
  panel: Panel;
  anchor: HTMLElement;
  remove: (permanent: boolean) => void;
}

type ExpandableSection =
  | 'Labels'
  | 'Members'
  | 'Dates'
  | 'Checklist'
  | 'Cover'
  | 'Attachment';

function initialSection(panel: Panel): ExpandableSection | null {
  if (
    panel === 'Labels' ||
    panel === 'Members' ||
    panel === 'Dates' ||
    panel === 'Checklist' ||
    panel === 'Cover' ||
    panel === 'Attachment'
  ) {
    return panel;
  }
  return null;
}

export function Picker({ panel, anchor, remove }: PickerProps) {
  const { card, dismiss, confirm, notify } = useCard();
  const [expanded, setExpanded] = useState<ExpandableSection | null>(() =>
    initialSection(panel),
  );
  const [copyOpen, setCopyOpen] = useState(false);

  useEffect(() => {
    setExpanded(initialSection(panel));
    setCopyOpen(false);
  }, [panel]);

  if (panel === 'Actions') {
    return (
      <SmokedMenu
        anchor={anchor}
        label="Card actions"
        align="right"
        width={268}
        portal={false}
        onClose={dismiss}
      >
        {({ onRowEnter, clearHighlight }) => (
          <>
            <SmokedSubmenu
              expanded={copyOpen}
              trigger={
                <SmokedMenuRow
                  icon={<Copy />}
                  label="Copy card"
                  chevron
                  expanded={copyOpen}
                  onEnter={onRowEnter}
                  onClick={() => {
                    clearHighlight();
                    setCopyOpen((v) => !v);
                  }}
                />
              }
            >
              <CopyCardForm />
            </SmokedSubmenu>
            <SmokedMenuRow
              icon={<Link2 />}
              label="Copy link"
              onEnter={onRowEnter}
              onClick={() => {
                void navigator.clipboard?.writeText(window.location.href);
                dismiss();
                notify('Card link copied.');
              }}
            />
            <SmokedMenuRow
              icon={<Archive />}
              label="Archive"
              onEnter={onRowEnter}
              onClick={() => confirm('Archive this card?', () => remove(false))}
            />
            <SmokedMenuRow
              icon={<Trash2 />}
              label="Delete"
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

  const assignedCount = card.assigneeIds.length;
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
                label="Members"
                value={assignedCount > 0 ? String(assignedCount) : 'None'}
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
                label="Dates"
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

          <SmokedSubmenu
            expanded={expanded === 'Checklist'}
            trigger={
              <SmokedMenuRow
                icon={<SquareCheckBig />}
                label="Checklist"
                value={
                  card.checklist.length > 0
                    ? `${doneChecklist}/${card.checklist.length}`
                    : 'Add'
                }
                chevron
                expanded={expanded === 'Checklist'}
                onEnter={onRowEnter}
                onClick={() => {
                  clearHighlight();
                  toggle('Checklist');
                }}
              />
            }
          >
            <AddChecklistForm />
          </SmokedSubmenu>

          <SmokedSubmenu
            expanded={expanded === 'Cover'}
            trigger={
              <SmokedMenuRow
                icon={<ImageIcon />}
                label="Cover"
                value={
                  card.coverAttachmentId
                    ? 'Image'
                    : card.coverColor
                      ? 'Color'
                      : 'None'
                }
                chevron
                expanded={expanded === 'Cover'}
                onEnter={onRowEnter}
                onClick={() => {
                  clearHighlight();
                  toggle('Cover');
                }}
              />
            }
          >
            <CoverPicker />
          </SmokedSubmenu>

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
