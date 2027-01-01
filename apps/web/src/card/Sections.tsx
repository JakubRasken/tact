import { useRecoveryDraft } from '../Recovery';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import {
  AlignLeft,
  Download,
  FileText,
  Image as ImageIcon,
  MessageSquare,
  Paperclip,
  Plus,
  SquareCheckBig,
  Trash2,
  X,
} from 'lucide-react';
import type { ChecklistGroup, ChecklistItem, Comment } from '@tact/shared';
import { saveCommentDraft } from './commentDraft';
import { useCard } from './model';
import { Avatar } from './Badges';
import s from './Card.module.css';

const Markdown = lazy(() => import('react-markdown'));

const IMAGE_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
]);

export function Description() {
  const { card, patch, pending } = useCard();
  const [draft, setDraft] = useState<string>();
  const editBtnRef = useRef<HTMLButtonElement>(null);
  const emptyBtnRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef(false);
  useRecoveryDraft('Description', draft);
  const [preview, setPreview] = useState(false);
  const editing = draft !== undefined;
  const text = draft ?? card.description;
  useEffect(() => {
    if (!editing && restoreFocusRef.current) {
      restoreFocusRef.current = false;
      (editBtnRef.current ?? emptyBtnRef.current)?.focus();
    }
  }, [editing]);
  function edit() {
    setDraft(card.description);
    setPreview(false);
  }
  return (
    <section>
      <div className={s.sectionHead}>
        <AlignLeft aria-hidden="true" />
        <h3>Description</h3>
        {editing ? (
          <button
            type="button"
            className={s.mini}
            onClick={() => setPreview(!preview)}
          >
            {preview ? 'Edit' : 'Preview'}
          </button>
        ) : (
          card.description && (
            <button
              ref={editBtnRef}
              type="button"
              className={s.mini}
              onClick={edit}
            >
              Edit
            </button>
          )
        )}
      </div>
      <div className={s.indent}>
        {editing && !preview ? (
          <textarea
            autoFocus
            aria-label="Description"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={6}
            maxLength={20000}
          />
        ) : text.trim() || editing ? (
          <div className={`markdown ${s.descriptionBody}`}>
            <Suspense fallback={text}>
              <Markdown
                skipHtml
                disallowedElements={['img']}
                components={{
                  a: (props) => (
                    <a
                      href={props.href}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {props.children}
                    </a>
                  ),
                }}
              >
                {text}
              </Markdown>
            </Suspense>
          </div>
        ) : (
          <button
            ref={emptyBtnRef}
            type="button"
            className={s.emptyDescription}
            onClick={edit}
          >
            Add a more detailed description…
          </button>
        )}
        {editing && (
          <div className={s.row}>
            <button
              type="button"
              className="primary"
              disabled={pending}
              onClick={async () => {
                if (await patch({ description: draft })) {
                  restoreFocusRef.current = true;
                  setDraft(undefined);
                }
              }}
            >
              Save
            </button>
            <button
              type="button"
              className="subtle"
              onClick={() => {
                restoreFocusRef.current = true;
                setDraft(undefined);
              }}
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

function Item({ item }: { item: ChecklistItem }) {
  const { write, pending, confirm } = useCard();
  const [draft, setDraft] = useState<string>();
  const itemBtnRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef(false);
  const path = '/checklist/' + item.id;
  useEffect(() => {
    if (draft === undefined && restoreFocusRef.current) {
      restoreFocusRef.current = false;
      itemBtnRef.current?.focus();
    }
  }, [draft]);
  return (
    <div className={s.item}>
      <label className={s.checkTarget}>
        <input
          type="checkbox"
          aria-label={'Complete ' + item.title}
          checked={item.completed}
          disabled={pending}
          onChange={() =>
            void write({ path, body: { completed: !item.completed } })
          }
        />
      </label>
      {draft !== undefined ? (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (draft.trim() && (await write({ path, body: { title: draft } }))) {
              restoreFocusRef.current = true;
              setDraft(undefined);
            }
          }}
        >
          <input
            autoFocus
            aria-label="Item title"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={200}
            required
          />
          <div className={s.row}>
            <button className="primary" disabled={pending || !draft.trim()}>
              Save
            </button>
            <button
              type="button"
              className="subtle"
              onClick={() => {
                restoreFocusRef.current = true;
                setDraft(undefined);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button
          ref={itemBtnRef}
          type="button"
          className={s.itemText}
          data-done={item.completed}
          onClick={() => setDraft(item.title)}
        >
          {item.title}
        </button>
      )}
      <button
        type="button"
        className="icon"
        aria-label={'Delete ' + item.title}
        onClick={() =>
          confirm(
            'Delete checklist item?',
            () => void write({ path, method: 'DELETE' }),
          )
        }
      >
        <Trash2 aria-hidden="true" />
      </button>
    </div>
  );
}

function ChecklistBlock({
  group,
  items,
}: {
  group: ChecklistGroup | null;
  items: ChecklistItem[];
}) {
  const { card, pending, write, confirm } = useCard();
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [hideChecked, setHideChecked] = useState(false);
  const [editingTitle, setEditingTitle] = useState<string>();
  const titleBtnRef = useRef<HTMLButtonElement>(null);
  const restoreTitleFocusRef = useRef(false);
  const addItemBtnRef = useRef<HTMLButtonElement>(null);
  const restoreAddFocusRef = useRef(false);

  useEffect(() => {
    if (editingTitle === undefined && restoreTitleFocusRef.current) {
      restoreTitleFocusRef.current = false;
      titleBtnRef.current?.focus();
    }
  }, [editingTitle]);

  useEffect(() => {
    if (!adding && restoreAddFocusRef.current) {
      restoreAddFocusRef.current = false;
      addItemBtnRef.current?.focus();
    }
  }, [adding]);

  const total = items.length;
  const done = items.filter((item) => item.completed).length;
  const percent = total ? Math.round((done / total) * 100) : 0;
  const visibleItems = hideChecked
    ? items.filter((item) => !item.completed)
    : items;

  return (
    <section>
      <div className={s.sectionHead}>
        <SquareCheckBig aria-hidden="true" />
        {group && editingTitle !== undefined ? (
          <form
            className={s.inlineTitleForm}
            onSubmit={async (e) => {
              e.preventDefault();
              const nextTitle = editingTitle.trim();
              if (!nextTitle || nextTitle === group.title) {
                restoreTitleFocusRef.current = true;
                setEditingTitle(undefined);
                return;
              }
              if (
                await write({
                  path: '/checklists/' + group.id,
                  method: 'PATCH',
                  body: { title: nextTitle },
                })
              ) {
                restoreTitleFocusRef.current = true;
                setEditingTitle(undefined);
              }
            }}
          >
            <input
              autoFocus
              aria-label="Checklist title"
              maxLength={200}
              value={editingTitle}
              onChange={(e) => setEditingTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  restoreTitleFocusRef.current = true;
                  setEditingTitle(undefined);
                }
              }}
              onBlur={() => setEditingTitle(undefined)}
            />
          </form>
        ) : group ? (
          <h3>
            <button
              ref={titleBtnRef}
              type="button"
              onClick={() => setEditingTitle(group.title)}
            >
              {group.title}
            </button>
          </h3>
        ) : (
          <h3>Checklist</h3>
        )}
        {done > 0 && (
          <button
            type="button"
            className={s.mini}
            aria-pressed={hideChecked}
            onClick={() => setHideChecked((v) => !v)}
          >
            {hideChecked ? `Show checked (${done})` : 'Hide checked'}
          </button>
        )}
        {group && (
          <button
            type="button"
            className={s.mini}
            aria-label={`Delete ${group.title} checklist`}
            onClick={() =>
              confirm(
                `Delete "${group.title}" checklist?`,
                () =>
                  void write({
                    path: '/checklists/' + group.id,
                    method: 'DELETE',
                  }),
              )
            }
          >
            Delete
          </button>
        )}
      </div>

      <div className={`${s.progress} tabular`}>
        <span>{percent}%</span>
        <progress
          aria-label={group ? `${group.title} progress` : 'Checklist progress'}
          value={done}
          max={total || 1}
          data-done={total > 0 && total === done}
        />
      </div>

      {visibleItems.map((item) => (
        <Item key={item.id} item={item} />
      ))}

      <div className={s.indent}>
        {adding ? (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                title.trim() &&
                (await write({
                  path: '/cards/' + card.id + '/checklist',
                  method: 'POST',
                  body: {
                    title,
                    ...(group ? { checklistId: group.id } : {}),
                  },
                }))
              ) {
                restoreAddFocusRef.current = true;
                setTitle('');
                setAdding(false);
              }
            }}
          >
            <input
              autoFocus
              aria-label="New checklist item"
              placeholder="Add an item"
              maxLength={200}
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <div className={s.row}>
              <button className="primary" disabled={!title.trim() || pending}>
                Add
              </button>
              <button
                type="button"
                className="subtle"
                onClick={() => {
                  restoreAddFocusRef.current = true;
                  setAdding(false);
                  setTitle('');
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <button
            ref={addItemBtnRef}
            type="button"
            className={s.mini}
            onClick={() => setAdding(true)}
          >
            Add an item
          </button>
        )}
      </div>
    </section>
  );
}

export function Checklists() {
  const { card } = useCard();
  const ungrouped = card.checklist.filter((item) => !item.checklistId);

  return (
    <>
      {ungrouped.length > 0 && (
        <ChecklistBlock group={null} items={ungrouped} />
      )}
      {card.checklists.map((group) => (
        <ChecklistBlock
          key={group.id}
          group={group}
          items={card.checklist.filter((item) => item.checklistId === group.id)}
        />
      ))}
    </>
  );
}

export function Files() {
  const { card, write, patch, confirm, open, activePanel, pending } = useCard();
  if (!card.attachments.length) return null;
  return (
    <section>
      <div className={s.sectionHead}>
        <Paperclip aria-hidden="true" />
        <h3>Attachments</h3>
        <button
          type="button"
          className={s.mini}
          aria-haspopup="dialog"
          aria-expanded={activePanel === 'Attachment'}
          onClick={(e) => open('Attachment', e.currentTarget)}
        >
          <Plus aria-hidden="true" />
          Add
        </button>
      </div>
      <div className={s.indent}>
        {card.attachments.map((file) => {
          const isImage = IMAGE_MIME.has(file.contentType);
          const isCover = card.coverAttachmentId === file.id;
          return (
            <div key={file.id} className={s.file}>
              <a
                href={'/api/attachments/' + file.id + '/download'}
                download={file.filename}
                title={file.filename}
              >
                {isImage ? (
                  <img
                    className={s.fileThumb}
                    src={'/api/attachments/' + file.id + '/preview'}
                    alt=""
                  />
                ) : (
                  <FileText aria-hidden="true" />
                )}
                <span className="truncate">{file.filename}</span>
                <small className="tabular">
                  {file.size >= 1048576
                    ? (file.size / 1048576).toFixed(1) + ' MB'
                    : Math.ceil(file.size / 1024) + ' KB'}
                </small>
                <Download aria-hidden="true" />
              </a>
              {isImage && (
                <button
                  type="button"
                  className="icon"
                  title={isCover ? 'Remove cover' : 'Make cover'}
                  aria-label={`Use ${file.filename} as cover`}
                  aria-pressed={isCover}
                  disabled={pending}
                  onClick={() =>
                    void patch({
                      coverAttachmentId: isCover ? null : file.id,
                      coverColor: null,
                    })
                  }
                >
                  <ImageIcon aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                className="icon"
                aria-label={'Delete ' + file.filename}
                onClick={() =>
                  confirm(
                    'Permanently delete this attachment?',
                    () =>
                      void write({
                        path: '/attachments/' + file.id,
                        method: 'DELETE',
                      }),
                  )
                }
              >
                <Trash2 aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function CommentItem({ comment }: { comment: Comment }) {
  const { user, write, pending, confirm } = useCard();
  const [editing, setEditing] = useState<string>();
  const editBtnRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef(false);
  useRecoveryDraft('Edited comment', editing);
  const isAuthor = comment.userId === user.id;

  useEffect(() => {
    if (editing === undefined && restoreFocusRef.current) {
      restoreFocusRef.current = false;
      editBtnRef.current?.focus();
    }
  }, [editing]);

  return (
    <article className={s.comment}>
      <Avatar email={comment.email} decorative />
      <div>
        <strong>{comment.email}</strong>
        <time dateTime={comment.createdAt}>
          {new Date(comment.createdAt).toLocaleString(undefined, {
            dateStyle: 'medium',
            timeStyle: 'short',
          })}
          {comment.updatedAt ? ' · edited' : ''}
        </time>
        {editing !== undefined ? (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                editing.trim() &&
                (await write({
                  path: '/comments/' + comment.id,
                  method: 'PATCH',
                  body: { body: editing },
                }))
              ) {
                restoreFocusRef.current = true;
                setEditing(undefined);
              }
            }}
          >
            <textarea
              autoFocus
              aria-label="Edit comment"
              maxLength={5000}
              rows={3}
              value={editing}
              onChange={(e) => setEditing(e.target.value)}
            />
            <div className={s.row}>
              <button
                className="primary"
                disabled={!editing.trim() || pending}
              >
                Save
              </button>
              <button
                type="button"
                className="subtle"
                onClick={() => {
                  restoreFocusRef.current = true;
                  setEditing(undefined);
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <>
            <p>{comment.body}</p>
            {isAuthor && (
              <div className={s.commentActions}>
                <button
                  ref={editBtnRef}
                  type="button"
                  aria-label={`Edit comment by ${comment.email}`}
                  onClick={() => setEditing(comment.body)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  aria-label={`Delete comment by ${comment.email}`}
                  onClick={() =>
                    confirm(
                      'Delete this comment?',
                      () =>
                        void write({
                          path: '/comments/' + comment.id,
                          method: 'DELETE',
                        }),
                    )
                  }
                >
                  Delete
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </article>
  );
}

export function Comments({ hide }: { hide: () => void }) {
  const { card, write, pending } = useCard();
  const saving = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [body, setBody] = useState('');
  useRecoveryDraft('Comment', body);
  const [focused, setFocused] = useState(false);
  return (
    <aside className={s.discussion} aria-label="Comments">
      <div className={s.sectionHead}>
        <MessageSquare aria-hidden="true" />
        <h3>Comments</h3>
        <button
          type="button"
          className="icon"
          aria-label="Hide comments"
          onClick={hide}
        >
          <X aria-hidden="true" />
        </button>
      </div>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (pending) return;
          const saved = await saveCommentDraft(
            saving,
            body,
            () => write({
              path: '/cards/' + card.id + '/comments',
              method: 'POST',
              body: { body, requestId },
            }),
            setBody,
          );
          if (saved) {
            setRequestId(crypto.randomUUID());
            setFocused(false);
          }
        }}
      >
        <textarea
          ref={inputRef}
          aria-label="Write a comment"
          placeholder="Write a comment…"
          maxLength={5000}
          value={body}
          rows={focused || body ? 3 : 1}
          onFocus={() => setFocused(true)}
          onChange={(e) => setBody(e.target.value)}
        />
        {(focused || body) && (
          <div className={s.row}>
            <button className="primary" disabled={!body.trim() || pending}>
              Save
            </button>
            <button
              type="button"
              className="subtle"
              onClick={() => {
                setBody('');
                setFocused(false);
                inputRef.current?.focus({ preventScroll: true });
              }}
            >
              Cancel
            </button>
          </div>
        )}
      </form>
      {card.comments.map((comment) => (
        <CommentItem key={comment.id} comment={comment} />
      ))}
    </aside>
  );
}
