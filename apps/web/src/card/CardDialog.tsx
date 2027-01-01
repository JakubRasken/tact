import { cardTitle } from '../board/description';
import { useRecoveryDraft } from '../Recovery';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  isCardOverdue,
  type Card,
  type BoardDetail,
  type User,
  type CardDetail,
} from '@tact/shared';
import { MAX_ATTACHMENT_BYTES } from '@tact/shared/constants';
import {
  CheckCircle2,
  ChevronDown,
  Circle,
  Ellipsis,
  LoaderCircle,
  MessageSquare,
  Plus,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { boardQueryKey } from '../board/keys';
import { Modal, Toast } from '../components/Controls';
import { Checklists, Comments, Description, Files } from './Sections';
import { Picker, tools, type PickerProps } from './Picker';
import { Avatar, Chip } from './Badges';
import {
  CardContext,
  cardDateLabel,
  useCard,
  useLocalDay,
  type Store,
  type Write,
} from './model';
import s from './Card.module.css';

interface Props {
  workspaceError?: Error;
  board: BoardDetail;
  card: Card;
  user: User;
  openComments?: boolean;
  close: () => void;
}
type Confirmation = { question: string; action: () => void };
type Popup = Omit<PickerProps, 'remove'>;

function Title() {
  const { card, patch, pending } = useCard();
  const [draft, setDraft] = useState<string>();
  const titleBtnRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef(false);
  useRecoveryDraft('Title', draft);
  useEffect(() => {
    if (draft === undefined && restoreFocusRef.current) {
      restoreFocusRef.current = false;
      titleBtnRef.current?.focus();
    }
  }, [draft]);
  async function save() {
    if (!draft?.trim() || draft.trim() === card.title) {
      setDraft(undefined);
      return;
    }
    if (await patch({ title: draft })) setDraft(undefined);
    else restoreFocusRef.current = false;
  }
  return (
    <div className={s.title}>
      <button
        type="button"
        className="icon"
        aria-label="Mark complete"
        aria-pressed={card.completed}
        disabled={pending}
        onClick={() => void patch({ completed: !card.completed })}
      >
        {card.completed ? (
          <CheckCircle2 aria-hidden="true" />
        ) : (
          <Circle aria-hidden="true" />
        )}
      </button>
      {draft !== undefined ? (
        <textarea
          autoFocus
          aria-label="Title"
          rows={2}
          maxLength={200}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void save()}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              restoreFocusRef.current = true;
              setDraft(undefined);
            }
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              restoreFocusRef.current = true;
              e.currentTarget.blur();
            }
          }}
        />
      ) : (
        <h2>
          <button
            ref={titleBtnRef}
            type="button"
            data-card-title=""
            onClick={() => setDraft(card.title)}
          >
            {cardTitle(card)}
          </button>
        </h2>
      )}
    </div>
  );
}

function Properties() {
  const { card, open, activePanel } = useCard();
  const today = useLocalDay();
  const assignedMembers = card.members.filter((m) =>
    card.assigneeIds.includes(m.id),
  );
  const overdue = isCardOverdue(card, today);
  const dateText = cardDateLabel(card, today);

  return (
    <>
      <div className={s.quick}>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={activePanel === 'Add'}
          onClick={(e) => open('Add', e.currentTarget)}
        >
          <Plus aria-hidden="true" />
          Add
        </button>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={activePanel === 'Labels'}
          onClick={(e) => open('Labels', e.currentTarget)}
        >
          <tools.Labels aria-hidden="true" />
          Labels
        </button>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={activePanel === 'Dates'}
          onClick={(e) => open('Dates', e.currentTarget)}
        >
          <tools.Dates aria-hidden="true" />
          Dates
        </button>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={activePanel === 'Checklist'}
          onClick={(e) => open('Checklist', e.currentTarget)}
        >
          <tools.Checklist aria-hidden="true" />
          Checklist
        </button>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={activePanel === 'Members'}
          onClick={(e) => open('Members', e.currentTarget)}
        >
          <tools.Members aria-hidden="true" />
          Members
        </button>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={activePanel === 'Cover'}
          onClick={(e) => open('Cover', e.currentTarget)}
        >
          <tools.Cover aria-hidden="true" />
          Cover
        </button>
        <button
          type="button"
          aria-label="Attach file"
          aria-haspopup="dialog"
          aria-expanded={activePanel === 'Attachment'}
          title="Attach file"
          onClick={(e) => open('Attachment', e.currentTarget)}
        >
          <tools.Attachment aria-hidden="true" />
        </button>
      </div>
      {(assignedMembers.length > 0 || card.labels.length > 0 || dateText) && (
        <div className={s.properties}>
          {assignedMembers.length > 0 && (
            <div>
              <small>Members</small>
              <div className={s.memberRow}>
                {assignedMembers.map((member) => (
                  <button
                    type="button"
                    key={member.id}
                    aria-label={'Assigned to ' + member.email}
                    aria-haspopup="dialog"
                    aria-expanded={activePanel === 'Members'}
                    onClick={(e) => open('Members', e.currentTarget)}
                  >
                    <Avatar email={member.email} decorative />
                  </button>
                ))}
                <button
                  type="button"
                  className={s.mini}
                  aria-label="Add member"
                  aria-haspopup="dialog"
                  aria-expanded={activePanel === 'Members'}
                  onClick={(e) => open('Members', e.currentTarget)}
                >
                  <Plus aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
          {card.labels.length > 0 && (
            <div>
              <small>Labels</small>
              <div className={s.labels}>
                {card.labels.map((label) => (
                  <button
                    type="button"
                    key={label.id}
                    aria-haspopup="dialog"
                    aria-expanded={activePanel === 'Labels'}
                    onClick={(e) => open('Labels', e.currentTarget)}
                  >
                    <Chip label={label} />
                  </button>
                ))}
                <button
                  type="button"
                  className={s.mini}
                  aria-label="Add label"
                  aria-haspopup="dialog"
                  aria-expanded={activePanel === 'Labels'}
                  onClick={(e) => open('Labels', e.currentTarget)}
                >
                  <Plus aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
          {dateText && (
            <div>
              <small>Dates</small>
              <button
                type="button"
                className={`${s.mini} tabular`}
                aria-haspopup="dialog"
                aria-expanded={activePanel === 'Dates'}
                onClick={(e) => open('Dates', e.currentTarget)}
              >
                {dateText}
                {overdue && <span className={s.overdue}>Overdue</span>}
                {card.completed && <span className={s.complete}>Complete</span>}
                <ChevronDown aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

export default function CardDialog({
  board,
  workspaceError,
  card: summary,
  openComments,
  user,
  close,
}: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const commentsBtnRef = useRef<HTMLButtonElement>(null);
  const restoreCommentsBtnRef = useRef(false);
  const didFocusReadyRef = useRef(false);
  const removedRef = useRef(false);
  const [popup, setPopup] = useState<Popup>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirming, setConfirming] = useState<Confirmation>();
  const [showComments, setShowComments] = useState(true);
  const discussion = useRef<HTMLDivElement>(null);
  const cache = useQueryClient();
  const path = '/cards/' + summary.id;
  const queryKey = ['card', summary.id];
  const detail = useQuery({
    queryKey,
    queryFn: () => api<CardDetail>(path),
    gcTime: 0,
  });
  const card = detail.data;
  const latestCardRef = useRef({ id: summary.id, listId: summary.listId });
  latestCardRef.current = {
    id: card?.id ?? summary.id,
    listId: card?.listId ?? summary.listId,
  };
  const [dismissed, setDismissed] = useState<Error>();
  const refreshError = detail.error ?? workspaceError;
  const warning = refreshError !== dismissed ? refreshError?.message : undefined;
  const change = useMutation({
    scope: { id: summary.id },
    mutationFn: async ({ path: target, method = 'PATCH', body }: Write) => {
      const created = await api<{ id: string } | undefined>(
        target,
        method,
        body,
      );
      if (
        method === 'POST' &&
        target === '/boards/' + board.id + '/labels' &&
        created
      ) {
        await api(path + '/labels/' + created.id, 'PUT');
      }
    },
    onSuccess: async (_, request) => {
      const removing =
        request.path === path &&
        (request.method === 'DELETE' ||
          (request.body as { archived?: boolean } | undefined)?.archived);
      if (removing) {
        removedRef.current = true;
        close();
      }
      await Promise.all([
        cache.invalidateQueries({ queryKey: boardQueryKey(board.id) }),
        !removing && cache.invalidateQueries({ queryKey }),
      ]);
    },
    onError: (err) => setError(err.message),
  });
  const pending = change.isPending;

  async function write(request: Write) {
    setError('');
    try {
      await change.mutateAsync(request);
      return true;
    } catch {
      return false;
    }
  }
  const dismiss = () => setPopup(undefined);
  function open(panel: Popup['panel'], anchor: HTMLElement) {
    setPopup((prev) =>
      prev?.panel === panel && prev.anchor === anchor
        ? undefined
        : { panel, anchor },
    );
  }
  async function attach(file: File) {
    dismiss();
    if (file.size > MAX_ATTACHMENT_BYTES) {
      setError('Files must be 10 MB or smaller.');
      return;
    }
    const body = new FormData();
    body.set('file', file);
    await write({ path: path + '/attachments', method: 'POST', body });
  }
  function exit() {
    if (popup) {
      dismiss();
      return;
    }
    if (!pending) close();
  }
  useEffect(() => {
    const el = ref.current!;
    const previous =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    el.showModal();
    return () => {
      el.close();
      if (
        !removedRef.current &&
        previous &&
        previous !== document.body &&
        previous.isConnected
      ) {
        previous.focus({ preventScroll: true });
        return;
      }
      const { id, listId } = latestCardRef.current;
      const escId = CSS.escape(id);
      if (!removedRef.current) {
        const cardEl =
          document.querySelector<HTMLElement>(
            `[data-card="${escId}"] [data-card-open]`,
          ) ?? document.querySelector<HTMLElement>(`[data-card="${escId}"]`);
        if (cardEl) {
          cardEl.focus({ preventScroll: true });
          return;
        }
      }
      const lane = document.querySelector<HTMLElement>(
        `[data-lane="${CSS.escape(listId)}"]`,
      );
      if (lane) {
        const fallbackCard = Array.from(
          lane.querySelectorAll<HTMLElement>('[data-card]'),
        )
          .find((node) => node.dataset.card !== id)
          ?.querySelector<HTMLElement>('[data-card-open]');
        const laneFallback =
          fallbackCard ??
          lane.querySelector<HTMLElement>('button[aria-keyshortcuts]') ??
          lane.querySelector<HTMLElement>('button:not([disabled])');
        if (laneFallback) {
          laneFallback.focus({ preventScroll: true });
          return;
        }
      }
      document.getElementById('main-content')?.focus({ preventScroll: true });
    };
  }, []);
  const ready = !!card;
  useEffect(() => {
    if (!ready || didFocusReadyRef.current) return;
    didFocusReadyRef.current = true;
    const el = ref.current;
    if (!el?.open) return;
    const active = document.activeElement;
    const inEditable =
      active instanceof HTMLElement &&
      el.contains(active) &&
      (active.tagName === 'INPUT' ||
        active.tagName === 'TEXTAREA' ||
        active.tagName === 'SELECT');
    if (!inEditable) {
      const target =
        el.querySelector<HTMLElement>('[data-card-title]') ??
        el.querySelector<HTMLElement>(
          'button:not([disabled]), select:not([disabled])',
        );
      target?.focus({ preventScroll: true });
    }
  }, [ready]);
  useEffect(() => {
    if (!showComments && restoreCommentsBtnRef.current) {
      restoreCommentsBtnRef.current = false;
      commentsBtnRef.current?.focus({ preventScroll: true });
    }
  }, [showComments]);
  useEffect(() => {
    if (openComments && ready)
      discussion.current?.scrollIntoView({ block: 'start' });
  }, [openComments, ready]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(''), 3000);
    return () => clearTimeout(t);
  }, [notice]);

  const currentList = board.lists.find((l) => l.id === summary.listId);
  const store: Store | undefined = card
    ? {
        card,
        board,
        boardId: board.id,
        user,
        pending,
        write,
        patch: (body) => write({ path, body }),
        open,
        activePanel: popup?.panel,
        dismiss,
        attach,
        notify: (msg) => setNotice(msg),
        confirm: (question, action) => {
          dismiss();
          setConfirming({ question, action });
        },
      }
    : undefined;

  return (
    <dialog
      ref={ref}
      className={s.dialog}
      data-comments={showComments}
      aria-label={`Card details: ${cardTitle(card ?? summary)}`}
      onCancel={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault();
          exit();
        }
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) exit();
      }}
    >
      {store ? (
        <CardContext.Provider value={store}>
          <div className={s.sheet}>
            {card?.coverAttachmentId ? (
              <div className={s.sheetCoverImage}>
                <img
                  src={`/api/attachments/${card.coverAttachmentId}/preview`}
                  alt=""
                />
              </div>
            ) : card?.coverColor ? (
              <div
                className={s.sheetCoverBar}
                style={{ backgroundColor: card.coverColor }}
                aria-hidden="true"
              />
            ) : null}
            <header className={s.top}>
              <label title="Move to list" className={s.list}>
                <span className="truncate" aria-hidden="true">
                  {currentList?.title}
                </span>
                <ChevronDown aria-hidden="true" />
                <select
                  aria-label="Move to list"
                  value={summary.listId}
                  disabled={pending}
                  onChange={(e) => {
                    const list = board.lists.find(
                      (l) => l.id === e.target.value,
                    );
                    if (list && list.id !== summary.listId)
                      void write({
                        path: path + '/move',
                        body: {
                          listId: list.id,
                          previousCardId: list.cards.at(-1)?.id ?? null,
                          nextCardId: null,
                        },
                      });
                  }}
                >
                  {board.lists.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.title}
                    </option>
                  ))}
                </select>
              </label>
              {pending && (
                <LoaderCircle
                  className="spinner"
                  role="status"
                  aria-label="Saving"
                />
              )}
              <button
                ref={commentsBtnRef}
                type="button"
                className="icon"
                title="Comments"
                aria-label="Comments"
                aria-pressed={showComments}
                onClick={() => {
                  const stacked =
                    window.matchMedia('(max-width: 850px)').matches;
                  setShowComments(stacked || !showComments);
                  // On phones, leave the keyboard closed until the user taps the input.
                  if (stacked || !showComments)
                    requestAnimationFrame(() =>
                      discussion.current?.scrollIntoView({
                        block: stacked ? 'start' : 'nearest',
                      }),
                    );
                }}
              >
                <MessageSquare aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon"
                aria-label="Card actions"
                aria-haspopup="dialog"
                aria-expanded={popup?.panel === 'Actions'}
                disabled={!card}
                onClick={(e) => open('Actions', e.currentTarget)}
              >
                <Ellipsis aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon"
                aria-label="Close card"
                disabled={pending}
                onClick={close}
              >
                <X aria-hidden="true" />
              </button>
            </header>
            <div className={s.layout}>
              <div
                className={s.details}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('Files'))
                    e.preventDefault();
                }}
                onDrop={(e) => {
                  if (!e.dataTransfer.types.includes('Files')) return;
                  e.preventDefault();
                  if (e.dataTransfer.files[0] && !pending)
                    void attach(e.dataTransfer.files[0]);
                }}
              >
                <Title />
                <small>
                  {card?.completed ? 'Complete' : 'Open'}
                  {card?.updatedAt && <> · Updated <time dateTime={card.updatedAt}>{new Date(card.updatedAt).toLocaleString()}</time></>}
                </small>
                <Properties />
                <Description />
                <Files />
                <Checklists />
              </div>
              <div
                ref={discussion}
                hidden={!showComments}
                className={s.commentsPane}
              >
                <Comments
                  hide={() => {
                    restoreCommentsBtnRef.current = true;
                    setShowComments(false);
                  }}
                />
              </div>
            </div>
            {(error || warning || notice) && (
              <Toast
                tone={error || warning ? 'error' : 'status'}
                message={error || warning || notice}
                close={() => {
                  if (error) setError('');
                  else if (warning) setDismissed(refreshError ?? undefined);
                  else setNotice('');
                }}
              />
            )}
          </div>
          {popup && (
            <Picker
              {...popup}
              remove={(permanent) =>
                void write(
                  permanent
                    ? { path, method: 'DELETE' }
                    : { path, body: { archived: true } },
                )
              }
            />
          )}
          {confirming && (
            <Modal
              close={() => setConfirming(undefined)}
              name={confirming.question}
            >
              <h2>{confirming.question}</h2>
              <div className="actions">
                <button
                  type="button"
                  className="subtle"
                  autoFocus
                  onClick={() => setConfirming(undefined)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="danger"
                  disabled={pending}
                  onClick={() => {
                    setConfirming(undefined);
                    confirming.action();
                  }}
                >
                  {confirming.question.startsWith('Archive')
                    ? 'Archive'
                    : 'Delete'}
                </button>
              </div>
            </Modal>
          )}
        </CardContext.Provider>
      ) : (
        <div className={s.sheet}>
          <header className={s.top}>
            <span className={s.list}>
              <span className="truncate">{currentList?.title}</span>
            </span>
            <button
              type="button"
              className="icon"
              aria-label="Close card"
              disabled={pending}
              onClick={close}
            >
              <X aria-hidden="true" />
            </button>
          </header>
          {detail.error ? (
            <button
              type="button"
              className="subtle"
              onClick={() => void detail.refetch()}
            >
              Retry
            </button>
          ) : (
            <LoaderCircle
              className="spinner"
              role="status"
              aria-label="Loading card"
            />
          )}
          {(error || detail.error) && (
            <Toast
              message={error || detail.error?.message || ''}
              close={() => {
                if (error) setError('');
                else close();
              }}
            />
          )}
        </div>
      )}
    </dialog>
  );
}
