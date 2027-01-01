import { useEffect, useState } from 'react';
import {
  Archive,
  ArrowRightLeft,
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
import { cardDateLabel, useCard, useLocalDay, type Panel } from './model';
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
  { hex: '#baf3db', name: 'Mint' },
  { hex: '#f8e6a0', name: 'Butter yellow' },
  { hex: '#fedec8', name: 'Peach' },
  { hex: '#ffd5d2', name: 'Blush' },
  { hex: '#dfd8fd', name: 'Lavender' },
  { hex: '#94c748', name: 'Lime green' },
  { hex: '#e2b203', name: 'Gold' },
  { hex: '#faa53d', name: 'Amber' },
  { hex: '#f87462', name: 'Coral' },
  { hex: '#9f8fef', name: 'Periwinkle' },
  { hex: '#4bce97', name: 'Emerald' },
  { hex: '#579dff', name: 'Sky blue' },
  { hex: '#60c6d2', name: 'Teal' },
  { hex: '#e774bb', name: 'Pink' },
  { hex: '#9fadbc', name: 'Silver' },
  { hex: '#216e4e', name: 'Forest green' },
  { hex: '#0055cc', name: 'Cobalt blue' },
  { hex: '#206a83', name: 'Deep teal' },
  { hex: '#943d73', name: 'Berry' },
  { hex: '#465469', name: 'Slate' },
];

const coverSwatches = [
  { hex: '#355e4b', name: 'Forest green' },
  { hex: '#6e5a2f', name: 'Olive gold' },
  { hex: '#7a4b32', name: 'Rust' },
  { hex: '#6e3438', name: 'Burgundy' },
  { hex: '#3e4f63', name: 'Steel blue' },
  { hex: '#2f575c', name: 'Deep teal' },
  { hex: '#4c5742', name: 'Moss' },
  { hex: '#4a4752', name: 'Plum slate' },
  { hex: '#5c4a38', name: 'Umber' },
  { hex: '#2f333b', name: 'Charcoal' },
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
  const [color, setColor] = useState(palette[0].hex);

  function edit(label: Label | null) {
    setName(label?.name ?? '');
    setColor(label?.color ?? palette[0].hex);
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
        <div className={s.palette} role="group" aria-label="Label color">
          {palette.map((swatch) => (
            <button
              type="button"
              aria-label={'Color ' + swatch.name}
              key={swatch.hex}
              style={{ background: swatch.hex }}
              aria-pressed={swatch.hex === color}
              onClick={() => setColor(swatch.hex)}
            >
              {swatch.hex === color && <Check aria-hidden="true" />}
            </button>
          ))}
        </div>
        <div className="actions">
          {editing && (
            <button
              type="button"
              aria-label={`Delete ${editing.name} label`}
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
              <Trash2 aria-hidden="true" />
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
              <Pencil aria-hidden="true" />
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
            <Avatar email={member.email} size="sm" decorative />
            <span className="truncate">{member.email}</span>
            {isAssigned && <Check aria-hidden="true" />}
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
      <div className={s.palette} role="group" aria-label="Cover color">
        {coverSwatches.map((swatch) => {
          const active =
            card.coverColor === swatch.hex && !card.coverAttachmentId;
          return (
            <button
              type="button"
              key={swatch.hex}
              aria-label={'Cover ' + swatch.name}
              aria-pressed={active}
              style={{ background: swatch.hex }}
              disabled={pending}
              onClick={() =>
                void patch({ coverColor: swatch.hex, coverAttachmentId: null })
              }
            >
              {active && <Check aria-hidden="true" />}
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
                aria-label={`Use ${img.filename} as cover`}
                aria-pressed={active}
                disabled={pending}
                onClick={() =>
                  void patch({ coverAttachmentId: img.id, coverColor: null })
                }
              >
                <img
                  src={`/api/attachments/${img.id}/preview`}
                  alt=""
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
      <Upload aria-hidden="true" />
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

function MoveCardForm() {
  const { card, board, write, pending, dismiss, notify } = useCard();
  const [listId, setListId] = useState(card.listId);
  const targetList =
    board.lists.find((l) => l.id === listId) ?? board.lists[0];
  const currentList = board.lists.find((l) => l.id === card.listId);
  const currentIndex =
    currentList?.cards.findIndex((c) => c.id === card.id) ?? -1;
  const remaining = (targetList?.cards ?? []).filter((c) => c.id !== card.id);
  const maxPosition = remaining.length + 1;
  const [position, setPosition] = useState(() =>
    listId === card.listId && currentIndex >= 0
      ? currentIndex + 1
      : maxPosition,
  );

  useEffect(() => {
    const nextTarget = board.lists.find((l) => l.id === listId);
    const nextRemaining = (nextTarget?.cards ?? []).filter(
      (c) => c.id !== card.id,
    );
    if (listId === card.listId && currentIndex >= 0) {
      setPosition(currentIndex + 1);
    } else {
      setPosition(nextRemaining.length + 1);
    }
  }, [listId, card.id, card.listId, currentIndex, board.lists]);

  const clampedIndex = Math.max(0, Math.min(position - 1, remaining.length));
  const unchanged =
    listId === card.listId &&
    currentIndex >= 0 &&
    clampedIndex === currentIndex;

  return (
    <form
      className={s.submenuForm}
      onSubmit={async (e) => {
        e.preventDefault();
        if (pending || unchanged || !targetList) return;
        const ok = await write({
          path: '/cards/' + card.id + '/move',
          body: {
            listId: targetList.id,
            previousCardId: remaining[clampedIndex - 1]?.id ?? null,
            nextCardId: remaining[clampedIndex]?.id ?? null,
          },
        });
        if (ok) {
          dismiss();
          notify('Card moved.');
        }
      }}
    >
      <label>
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
      <label style={{ marginTop: 8 }}>
        Position
        <select
          className={s.selectInput}
          value={Math.min(position, maxPosition)}
          onChange={(e) => setPosition(Number(e.target.value))}
        >
          {Array.from({ length: maxPosition }, (_, idx) => {
            const pos = idx + 1;
            const isCurrent = listId === card.listId && idx === currentIndex;
            return (
              <option key={pos} value={pos}>
                {pos}
                {isCurrent ? ' (current)' : ''}
              </option>
            );
          })}
        </select>
      </label>
      <div className="actions">
        <button className="primary" disabled={pending || unchanged}>
          Move
        </button>
      </div>
    </form>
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
  const today = useLocalDay();
  const [expanded, setExpanded] = useState<ExpandableSection | null>(() =>
    initialSection(panel),
  );
  const [actionSubmenu, setActionSubmenu] = useState<'move' | 'copy' | null>(
    null,
  );

  useEffect(() => {
    setExpanded(initialSection(panel));
    setActionSubmenu(null);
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
              expanded={actionSubmenu === 'move'}
              trigger={
                <SmokedMenuRow
                  icon={<ArrowRightLeft />}
                  label="Move card"
                  chevron
                  expanded={actionSubmenu === 'move'}
                  onEnter={onRowEnter}
                  onClick={() => {
                    clearHighlight();
                    setActionSubmenu((v) => (v === 'move' ? null : 'move'));
                  }}
                />
              }
            >
              <MoveCardForm />
            </SmokedSubmenu>
            <SmokedSubmenu
              expanded={actionSubmenu === 'copy'}
              trigger={
                <SmokedMenuRow
                  icon={<Copy />}
                  label="Copy card"
                  chevron
                  expanded={actionSubmenu === 'copy'}
                  onEnter={onRowEnter}
                  onClick={() => {
                    clearHighlight();
                    setActionSubmenu((v) => (v === 'copy' ? null : 'copy'));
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
                value={cardDateLabel(card, today) ?? 'None'}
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
