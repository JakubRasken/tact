import { lazy, Suspense, useState } from 'react';
import {
  AlignLeft,
  Paperclip,
  Plus,
  Download,
  FileText,
  SquareCheckBig,
  Trash2,
  MessageSquare,
  X,
} from 'lucide-react';
import type { ChecklistItem } from '@tact/shared';
import { useCard } from './model';
import { Avatar } from './Badges';
import s from './Card.module.css';

const Markdown = lazy(() => import('react-markdown'));

export function Description() {
  const { card, patch, pending } = useCard();
  const [draft, setDraft] = useState<string>();
  const [preview, setPreview] = useState(false);
  const editing = draft !== undefined;
  const text = draft ?? card.description;
  function edit() {
    setDraft(card.description);
    setPreview(false);
  }
  return (
    <section>
      <div className={s.sectionHead}>
        <AlignLeft />
        <h3>Description</h3>
        {editing ? (
          <button className={s.mini} onClick={() => setPreview(!preview)}>
            {preview ? 'Edit' : 'Preview'}
          </button>
        ) : (
          card.description && (
            <button className={s.mini} onClick={edit}>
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
        ) : text || editing ? (
          <div className="markdown">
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
          <button className={s.emptyDescription} onClick={edit}>
            Add a more detailed description…
          </button>
        )}
        {editing && (
          <div className={s.row}>
            <button
              className="primary"
              disabled={pending}
              onClick={async () => {
                if (await patch({ description: draft })) setDraft(undefined);
              }}
            >
              Save
            </button>
            <button className="subtle" onClick={() => setDraft(undefined)}>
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
  const path = '/checklist/' + item.id;
  return (
    <div className={s.item}>
      <input
        type="checkbox"
        aria-label={'Complete ' + item.title}
        checked={item.completed}
        disabled={pending}
        onChange={() =>
          void write({ path, body: { completed: !item.completed } })
        }
      />
      {draft !== undefined ? (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (draft.trim() && (await write({ path, body: { title: draft } })))
              setDraft(undefined);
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
              onClick={() => setDraft(undefined)}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button
          className={s.itemText}
          data-done={item.completed}
          onClick={() => setDraft(item.title)}
        >
          {item.title}
        </button>
      )}
      <button
        className="icon"
        aria-label={'Delete ' + item.title}
        onClick={() =>
          confirm(
            'Delete checklist item?',
            () => void write({ path, method: 'DELETE' }),
          )
        }
      >
        <Trash2 />
      </button>
    </div>
  );
}

export function Checklist({
  adding,
  stop,
}: {
  adding: boolean;
  stop: () => void;
}) {
  const { card, pending, write, addItem } = useCard();
  const [title, setTitle] = useState('');
  const total = card.checklist.length;
  const done = card.checklist.filter((item) => item.completed).length;
  const percent = total ? Math.round((done / total) * 100) : 0;
  if (!total && !adding) return null;
  return (
    <section>
      <div className={s.sectionHead}>
        <SquareCheckBig />
        <h3>Checklist</h3>
      </div>
      <div className={`${s.progress} tabular`}>
        <span>{percent}%</span>
        <progress
          aria-label="Checklist progress"
          value={done}
          max={total || 1}
          data-done={total > 0 && total === done}
        />
      </div>
      {card.checklist.map((item) => (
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
                  body: { title },
                }))
              ) {
                setTitle('');
                stop();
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
                  stop();
                  setTitle('');
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <button className={s.mini} onClick={addItem}>
            Add an item
          </button>
        )}
      </div>
    </section>
  );
}

export function Files() {
  const { card, write, confirm, open } = useCard();
  if (!card.attachments.length) return null;
  return (
    <section>
      <div className={s.sectionHead}>
        <Paperclip />
        <h3>Attachments</h3>
        <button
          className={s.mini}
          onClick={(e) => open('Attachment', e.currentTarget)}
        >
          <Plus />
          Add
        </button>
      </div>
      <div className={s.indent}>
        {card.attachments.map((file) => (
          <div key={file.id} className={s.file}>
            <a
              href={'/api/attachments/' + file.id + '/download'}
              download={file.filename}
              title={file.filename}
            >
              <FileText />
              <span className="truncate">{file.filename}</span>
              <small>
                {file.size >= 1048576
                  ? (file.size / 1048576).toFixed(1) + ' MB'
                  : Math.ceil(file.size / 1024) + ' KB'}
              </small>
              <Download />
            </a>
            <button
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
              <Trash2 />
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

export function Comments({ hide }: { hide: () => void }) {
  const { card, user, write, pending, confirm } = useCard();
  const [body, setBody] = useState('');
  const [focused, setFocused] = useState(false);
  return (
    <aside className={s.discussion}>
      <div className={s.sectionHead}>
        <MessageSquare />
        <h3>Comments</h3>
        <button className="icon" aria-label="Hide comments" onClick={hide}>
          <X />
        </button>
      </div>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (
            body.trim() &&
            (await write({
              path: '/cards/' + card.id + '/comments',
              method: 'POST',
              body: { body },
            }))
          ) {
            setBody('');
            setFocused(false);
          }
        }}
      >
        <textarea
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
              }}
            >
              Cancel
            </button>
          </div>
        )}
      </form>
      {card.comments.map((comment) => (
        <article key={comment.id} className={s.comment}>
          <Avatar email={comment.email} />
          <div>
            <strong>{comment.email}</strong>
            <time dateTime={comment.createdAt}>
              {new Date(comment.createdAt).toLocaleString(undefined, {
                dateStyle: 'medium',
                timeStyle: 'short',
              })}
            </time>
            <p>{comment.body}</p>
            {comment.userId === user.id && (
              <button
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
            )}
          </div>
        </article>
      ))}
    </aside>
  );
}
