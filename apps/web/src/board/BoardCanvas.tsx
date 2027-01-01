import { CardBadges, Chip } from '../card/Badges';
import { localDay } from '../card/model';
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { useQueryClient, useMutation } from '@tanstack/react-query';
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  useDraggable,
  useDroppable,
} from '@dnd-kit/core';
import {
  Archive,
  ArchiveX,
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  ArrowUpDown,
  CheckCircle2,
  Circle,
  Copy,
  EllipsisVertical,
  GripVertical,
  Pencil,
  Plus,
  X,
} from 'lucide-react';
import type { BoardDetail, Card } from '@tact/shared';
import { api, useChange } from '../lib/api';
import {
  SmokedMenu,
  SmokedMenuRow,
  SmokedSubmenu,
} from '../components/SmokedMenu';
import type { Edit } from '../components/Editor';
import { cardPreview, cardTitle } from './description';
import { boardMove } from './move';
import { boardQueryKey } from './keys';
import { useEdgeScroll } from './useEdgeScroll';
import {
  nextDragTarget,
  projectMove,
  targetFor,
  type Column,
  type DragItem,
  type Target,
} from './drag';
import { opensComments } from './selectors';
import s from './BoardCanvas.module.css';

interface Props {
  board: BoardDetail;
  visibleBoard?: BoardDetail;
  today?: string;
  openCardId?: string;
  onOpenCard: (id: string, comments?: boolean) => void;
  onError: (message: string) => void;
  onEdit: (edit: Edit) => void;
  onToggleComplete?: (card: Card) => void;
}

export default function BoardCanvas({
  board,
  visibleBoard = board,
  today,
  openCardId,
  onOpenCard,
  onError,
  onEdit,
  onToggleComplete,
}: Props) {
  const resolvedToday = today ?? localDay();
  const [active, setActive] = useState<DragItem>();
  const { canvas, canScroll, revealDrop, collisionDetection } = useEdgeScroll(
    active?.kind === 'card',
  );
  // A search result or direct link can open a card outside the current view.
  useEffect(() => {
    if (!openCardId) return;
    canvas.current
      ?.querySelector(`[data-card="${CSS.escape(openCardId)}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [canvas, openCardId]);
  const [target, setTarget] = useState<Target>();
  const [adding, setAdding] = useState<string>();
  const [announcement, setAnnouncement] = useState('');
  const pendingFocusRef = useRef<{
    kind: 'card' | 'list' | 'list-menu';
    id: string;
  } | null>(null);
  const newListBtnRef = useRef<HTMLButtonElement>(null);
  const restoreNewListFocusRef = useRef(false);
  const restoreAddCardListRef = useRef<string | null>(null);
  const addCardBtnRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const cache = useQueryClient();
  const queryKey = boardQueryKey(board.id);

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending || !canvas.current) return;
    const selector =
      pending.kind === 'card'
        ? `[data-card="${CSS.escape(pending.id)}"] [data-card-open]`
        : pending.kind === 'list-menu'
          ? `[data-lane="${CSS.escape(pending.id)}"] button[data-list-menu]`
          : `[data-lane="${CSS.escape(pending.id)}"] button[aria-keyshortcuts]`;
    const el = canvas.current.querySelector<HTMLElement>(selector);
    if (el) {
      pendingFocusRef.current = null;
      if (document.activeElement !== el) el.focus();
    }
  }, [canvas, visibleBoard]);

  useEffect(() => {
    if (adding !== 'list' && restoreNewListFocusRef.current) {
      restoreNewListFocusRef.current = false;
      newListBtnRef.current?.focus();
    }
    if (!adding && restoreAddCardListRef.current) {
      const targetListId = restoreAddCardListRef.current;
      restoreAddCardListRef.current = null;
      addCardBtnRefs.current.get(targetListId)?.focus();
    }
  }, [adding]);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 220, tolerance: 6 },
    }),
  );
  const moves = boardMove(cache, board, onError);
  const move = useMutation(moves.options);

  const listOp = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) =>
      api(path, 'POST', body),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey });
    },
    onError: (err: Error) => onError(err.message),
  });

  function commit(drag: DragItem, dest: Target) {
    const update = projectMove(board, drag, dest, visibleBoard);
    if (!update) return false;
    let submitted = false;
    moves.submit(update, (next) => {
      submitted = true;
      move.mutate(next);
    });
    return submitted;
  }
  const latestRef = useRef({ visibleBoard, commit, mutateListOp: listOp.mutate });
  latestRef.current = { visibleBoard, commit, mutateListOp: listOp.mutate };

  const handleListOp = useCallback((path: string, body?: unknown) => {
    latestRef.current.mutateListOp({ path, body });
  }, []);

  const handleStartAdd = useCallback((listId: string) => {
    setAdding(listId);
  }, []);

  const handleAddButtonRef = useCallback(
    (listId: string, el: HTMLButtonElement | null) => {
      if (el) addCardBtnRefs.current.set(listId, el);
      else addCardBtnRefs.current.delete(listId);
    },
    [],
  );

  function reset() {
    setActive(undefined);
    setTarget(undefined);
  }
  const moveListBy = useCallback((list: Column, direction: -1 | 1) => {
    const { visibleBoard: vb, commit: runCommit } = latestRef.current;
    const source = vb.lists.findIndex((l) => l.id === list.id);
    const destIndex = source + direction;
    const dest = vb.lists[destIndex];
    if (source < 0 || !dest) return;
    if (!runCommit({ kind: 'list', item: list }, { listId: dest.id, index: 0 }))
      return;
    pendingFocusRef.current = { kind: 'list-menu', id: list.id };
    setAnnouncement(
      `Moved list ${list.title} to position ${destIndex + 1} of ${vb.lists.length}.`,
    );
  }, []);

  const keyMove = useCallback(
    (e: KeyboardEvent, item: DragItem, list: Column, index: number) => {
      if (!e.altKey || !e.key.startsWith('Arrow')) return;
      e.preventDefault();
      const { visibleBoard: vb, commit: runCommit } = latestRef.current;
      const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      const dy = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      const destListIndex = vb.lists.indexOf(list) + dx;
      const dest = vb.lists[destListIndex];
      if (!dest || (item.kind === 'list' && !dx) || index + dy < 0) return;
      const nextIndex = index + dy;
      if (!runCommit(item, { listId: dest.id, index: nextIndex })) return;
      pendingFocusRef.current = { kind: item.kind, id: item.item.id };
      if (item.kind === 'list') {
        setAnnouncement(
          `Moved list ${item.item.title} to position ${destListIndex + 1} of ${vb.lists.length}.`,
        );
      } else {
        const maxIndex = dest.cards.filter((c) => c.id !== item.item.id).length;
        const clamped = Math.max(0, Math.min(nextIndex, maxIndex));
        setAnnouncement(
          `Moved card ${item.item.title} to position ${clamped + 1} in ${dest.title}.`,
        );
      }
    },
    [],
  );
  const activeColumn = visibleBoard.lists.findIndex(
    (l) => l.id === active?.item.id,
  );
  const destColumn = visibleBoard.lists.findIndex(
    (l) => l.id === target?.listId,
  );
  return (
    <DndContext
      autoScroll={{ threshold: { x: 0.065, y: 0.12 }, canScroll }}
      sensors={sensors}
      collisionDetection={collisionDetection}
      onDragStart={(e) => {
        setActive(e.active.data.current as DragItem);
        setTarget(undefined);
      }}
      onDragMove={(e) =>
        setTarget((prev) => nextDragTarget(prev, targetFor(e)))
      }
      onDragOver={(e) =>
        setTarget((prev) => nextDragTarget(prev, targetFor(e)))
      }
      onDragCancel={reset}
      onDragEnd={(e) => {
        const dest = targetFor(e);
        if (active && dest) {
          if (active.kind === 'card') revealDrop(dest.listId);
          commit(active, dest);
        }
        reset();
      }}
      accessibility={{
        screenReaderInstructions: {
          draggable: 'Use Alt (or Option on macOS) and arrow keys to move.',
        },
      }}
    >
      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {announcement}
      </div>
      <div ref={canvas} className={s.canvas}>
        {visibleBoard.lists.map((list, i) => {
          const cardTarget =
            active?.kind === 'card' && target?.listId === list.id
              ? { index: target.index, id: active.item.id }
              : undefined;
          return (
            <Lane
              key={list.id}
              list={list}
              fullList={board.lists[i] ?? list}
              allLists={board.lists}
              locked={move.isPending}
              today={resolvedToday}
              marker={
                active?.kind === 'list' && destColumn === i && activeColumn !== i
                  ? activeColumn < i
                    ? 'right'
                    : 'left'
                  : undefined
              }
              insertion={cardTarget?.index}
              draggedId={cardTarget?.id}
              onEdit={onEdit}
              onOpenCard={onOpenCard}
              onToggleComplete={onToggleComplete}
              onListOp={handleListOp}
              canMoveLeft={i > 0}
              canMoveRight={i < visibleBoard.lists.length - 1}
              onMoveList={moveListBy}
              keyMove={keyMove}
              onStartAdd={handleStartAdd}
              onAddButtonRef={handleAddButtonRef}
            >
              {adding === list.id ? (
                <Composer
                  boardId={board.id}
                  listId={list.id}
                  onError={onError}
                  close={() => {
                    restoreAddCardListRef.current = list.id;
                    setAdding(undefined);
                  }}
                  onCancel={() => {
                    restoreAddCardListRef.current = list.id;
                    setAdding(undefined);
                  }}
                />
              ) : null}
            </Lane>
          );
        })}
        <div className={s.add}>
          {adding === 'list' ? (
            <Composer
              boardId={board.id}
              onError={onError}
              close={() => {
                restoreNewListFocusRef.current = true;
                setAdding(undefined);
              }}
              onCancel={() => {
                restoreNewListFocusRef.current = true;
                setAdding(undefined);
              }}
            />
          ) : (
            <button
              ref={newListBtnRef}
              type="button"
              className={s.newList}
              onClick={() => setAdding('list')}
            >
              <Plus aria-hidden="true" />
              Add list
            </button>
          )}
        </div>
      </div>
      <DragOverlay dropAnimation={null}>
        {active && (
          <div className={s.overlay}>
            {active.kind === 'card' ? (
              <CardFace card={active.item} today={resolvedToday} />
            ) : (
              <>
                <div className={s.heading}>
                  <GripVertical />
                  {active.item.title}
                </div>
                {active.item.cards.slice(0, 4).map((c) => (
                  <CardFace key={c.id} card={c} today={resolvedToday} />
                ))}
              </>
            )}
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

function ListMenu({
  list,
  allLists,
  locked,
  canMoveLeft,
  canMoveRight,
  onMoveList,
  onRename,
  onArchive,
  onListOp,
}: {
  list: Column;
  allLists: Column[];
  locked: boolean;
  canMoveLeft: boolean;
  canMoveRight: boolean;
  onMoveList: (direction: -1 | 1) => void;
  onRename: () => void;
  onArchive: () => void;
  onListOp: (path: string, body?: unknown) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<'sort' | 'move' | null>(null);
  const otherLists = open ? allLists.filter((l) => l.id !== list.id) : [];

  function close() {
    setOpen(false);
    setExpanded(null);
  }

  return (
    <>
      <button
        type="button"
        className="icon"
        ref={trigger}
        data-list-menu=""
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={list.title + ' actions'}
        onClick={() => {
          setOpen((prev) => !prev);
          setExpanded(null);
        }}
      >
        <EllipsisVertical aria-hidden="true" />
      </button>
      {open && trigger.current && (
        <SmokedMenu
          anchor={trigger.current}
          label={list.title + ' actions'}
          align="right"
          width={248}
          onClose={close}
        >
          {({ onRowEnter, clearHighlight }) => (
            <>
              <SmokedMenuRow
                icon={<Pencil />}
                label="Rename"
                onEnter={onRowEnter}
                onClick={() => {
                  trigger.current?.focus({ preventScroll: true });
                  close();
                  onRename();
                }}
              />
              <SmokedMenuRow
                icon={<Copy />}
                label="Copy list"
                onEnter={onRowEnter}
                onClick={() => {
                  close();
                  onListOp('/lists/' + list.id + '/copy');
                }}
              />
              {canMoveLeft && (
                <SmokedMenuRow
                  icon={<ArrowLeft />}
                  label="Move left"
                  disabled={locked}
                  onEnter={onRowEnter}
                  onClick={() => {
                    close();
                    onMoveList(-1);
                  }}
                />
              )}
              {canMoveRight && (
                <SmokedMenuRow
                  icon={<ArrowRight />}
                  label="Move right"
                  disabled={locked}
                  onEnter={onRowEnter}
                  onClick={() => {
                    close();
                    onMoveList(1);
                  }}
                />
              )}
              {list.cards.length > 1 && (
                <SmokedSubmenu
                  expanded={expanded === 'sort'}
                  trigger={
                    <SmokedMenuRow
                      icon={<ArrowUpDown />}
                      label="Sort by"
                      chevron
                      expanded={expanded === 'sort'}
                      onEnter={onRowEnter}
                      onClick={() => {
                        clearHighlight();
                        setExpanded((p) => (p === 'sort' ? null : 'sort'));
                      }}
                    />
                  }
                >
                  <div className={s.menuChoices}>
                    {(
                      [
                        ['dueDate', 'Due date'],
                        ['title', 'Title (A–Z)'],
                        ['newest', 'Newest first'],
                        ['oldest', 'Oldest first'],
                      ] as const
                    ).map(([by, label]) => (
                      <button
                        key={by}
                        type="button"
                        onClick={() => {
                          close();
                          onListOp('/lists/' + list.id + '/sort', { by });
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </SmokedSubmenu>
              )}
              {list.cards.length > 0 && otherLists.length > 0 && (
                <SmokedSubmenu
                  expanded={expanded === 'move'}
                  trigger={
                    <SmokedMenuRow
                      icon={<ArrowRightLeft />}
                      label="Move all cards"
                      chevron
                      expanded={expanded === 'move'}
                      onEnter={onRowEnter}
                      onClick={() => {
                        clearHighlight();
                        setExpanded((p) => (p === 'move' ? null : 'move'));
                      }}
                    />
                  }
                >
                  <div className={s.menuChoices}>
                    {otherLists.map((dest) => (
                      <button
                        key={dest.id}
                        type="button"
                        onClick={() => {
                          close();
                          onListOp('/lists/' + list.id + '/move-cards', {
                            targetListId: dest.id,
                          });
                        }}
                      >
                        <span className="truncate">{dest.title}</span>
                      </button>
                    ))}
                  </div>
                </SmokedSubmenu>
              )}
              {list.cards.length > 0 && (
                <SmokedMenuRow
                  icon={<ArchiveX />}
                  label="Archive all cards"
                  onEnter={onRowEnter}
                  onClick={() => {
                    close();
                    onListOp('/lists/' + list.id + '/archive-cards');
                  }}
                />
              )}
              <SmokedMenuRow
                icon={<Archive />}
                label="Archive list"
                destructive
                onEnter={onRowEnter}
                onClick={() => {
                  trigger.current?.focus({ preventScroll: true });
                  close();
                  onArchive();
                }}
              />
            </>
          )}
        </SmokedMenu>
      )}
    </>
  );
}

interface LaneProps
  extends Pick<Props, 'onEdit' | 'onOpenCard' | 'onToggleComplete'> {
  list: Column;
  fullList: Column;
  allLists: Column[];
  locked: boolean;
  today: string;
  marker?: string;
  insertion?: number;
  draggedId?: string;
  onListOp: (path: string, body?: unknown) => void;
  canMoveLeft: boolean;
  canMoveRight: boolean;
  onMoveList: (list: Column, direction: -1 | 1) => void;
  keyMove: (
    e: KeyboardEvent,
    item: DragItem,
    list: Column,
    index: number,
  ) => void;
  onStartAdd: (listId: string) => void;
  onAddButtonRef?: (listId: string, el: HTMLButtonElement | null) => void;
  children: React.ReactNode;
}

const Lane = memo(function Lane({
  list,
  fullList,
  allLists,
  locked,
  today,
  marker,
  insertion,
  draggedId,
  onEdit,
  onOpenCard,
  onToggleComplete,
  onListOp,
  canMoveLeft,
  canMoveRight,
  onMoveList,
  keyMove,
  onStartAdd,
  onAddButtonRef,
  children,
}: LaneProps) {
  const item = useMemo<DragItem>(() => ({ kind: 'list', item: list }), [list]);
  const { setNodeRef } = useDroppable({ id: list.id });
  const drag = useDraggable({ id: list.id, data: item, disabled: locked });
  const add = useCallback(() => onStartAdd(list.id), [onStartAdd, list.id]);
  const addButtonRef = useCallback(
    (el: HTMLButtonElement | null) => onAddButtonRef?.(list.id, el),
    [onAddButtonRef, list.id],
  );
  const before = useMemo(() => {
    if (insertion === undefined) return undefined;
    let visibleIndex = 0;
    for (const c of list.cards) {
      if (c.id === draggedId) continue;
      if (visibleIndex === insertion) return c.id;
      visibleIndex++;
    }
    return undefined;
  }, [insertion, list.cards, draggedId]);
  return (
    <section
      className={s.lane}
      data-lane={list.id}
      ref={setNodeRef}
      aria-label={list.title}
      data-marker={marker}
      data-dragging={drag.isDragging}
    >
      <div className={s.heading} ref={drag.setNodeRef}>
        <h2 className="sr-only">{list.title}</h2>
        <button
          type="button"
          className={s.handle}
          ref={drag.setActivatorNodeRef}
          {...drag.attributes}
          {...drag.listeners}
          aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight N"
          aria-label={'Move ' + list.title}
          onKeyDown={(e) => {
            if (
              e.key.toLowerCase() === 'n' &&
              !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
              !e.repeat && !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              add();
              return;
            }
            keyMove(e, item, list, 0);
          }}
        >
          <GripVertical aria-hidden="true" />
          <span className="truncate">{list.title}</span>
          <small className="tabular">{list.cards.length}</small>
        </button>
        <button
          ref={addButtonRef}
          type="button"
          className="icon"
          aria-label={'Add card to ' + list.title}
          onClick={add}
        >
          <Plus aria-hidden="true" />
        </button>
        <ListMenu
          list={fullList}
          allLists={allLists}
          locked={locked}
          canMoveLeft={canMoveLeft}
          canMoveRight={canMoveRight}
          onMoveList={(dir) => onMoveList(list, dir)}
          onRename={() => onEdit({ kind: 'list', item: fullList })}
          onArchive={() =>
            onEdit({ kind: 'list', item: fullList, archive: true })
          }
          onListOp={onListOp}
        />
      </div>
      <div className={s.stack}>
        {list.cards.map((card, index) => (
          <Task
            key={card.id}
            card={card}
            list={list}
            index={index}
            locked={locked}
            before={before === card.id}
            today={today}
            onOpenCard={onOpenCard}
            onToggleComplete={onToggleComplete}
            keyMove={keyMove}
          />
        ))}
        {insertion !== undefined && !before && <div className={s.end} />}
        {children}
      </div>
    </section>
  );
});

const Task = memo(function Task({
  card,
  list,
  index,
  locked,
  before,
  today,
  onOpenCard,
  onToggleComplete,
  keyMove,
}: {
  card: Card;
  list: Column;
  index: number;
  locked: boolean;
  before: boolean;
  today: string;
  onOpenCard: (id: string, comments?: boolean) => void;
  onToggleComplete?: (card: Card) => void;
  keyMove: (
    e: KeyboardEvent,
    item: DragItem,
    list: Column,
    index: number,
  ) => void;
}) {
  const dragData = useMemo<DragItem>(
    () => ({ kind: 'card', item: card }),
    [card],
  );
  const drag = useDraggable({
    id: card.id,
    data: dragData,
    disabled: locked,
  });
  return (
    <article
      className={s.task}
      ref={drag.setNodeRef}
      {...drag.listeners}
      data-card={card.id}
      data-before={before}
      data-dragging={drag.isDragging}
      onClick={(event) => {
        const target = event.target as Element;
        if (target.closest('button')) return;
        onOpenCard(
          card.id,
          opensComments(
            target,
            window.matchMedia('(max-width: 850px)').matches,
          ),
        );
      }}
      onKeyDown={(e) => keyMove(e, dragData, list, index)}
    >
      <CardFace
        card={card}
        today={today}
        onOpen={() => onOpenCard(card.id)}
        onToggleComplete={
          onToggleComplete ? () => onToggleComplete(card) : undefined
        }
        dragDescribedBy={drag.attributes['aria-describedby']}
        disabled={locked}
      />
    </article>
  );
});

function CardFace({
  card,
  today,
  onOpen,
  onToggleComplete,
  dragDescribedBy,
  disabled,
}: {
  card: Card;
  today?: string;
  onOpen?: () => void;
  onToggleComplete?: () => void;
  dragDescribedBy?: string;
  disabled?: boolean;
}) {
  const baseId = useId();
  const description = useMemo(
    () => cardPreview(card.description),
    [card.description],
  );
  const hasCover = !!(card.coverAttachmentId || card.coverColor);
  const hasLabels = !!card.badges?.labels.length;
  const meta = card.badges;
  const hasBadges = !!(
    meta &&
    (meta.total ||
      meta.comments ||
      meta.attachments ||
      meta.assignees?.length ||
      meta.assigneeEmail ||
      card.completed ||
      card.startDate ||
      card.dueDate)
  );
  const labelsId = hasLabels ? `${baseId}-labels` : undefined;
  const previewId = description ? `${baseId}-preview` : undefined;
  const badgesId = hasBadges ? `${baseId}-badges` : undefined;
  const describedBy =
    [labelsId, previewId, badgesId, dragDescribedBy].filter(Boolean).join(' ') ||
    undefined;

  return (
    <span className={s.face} data-cover={hasCover || undefined}>
      {card.coverAttachmentId ? (
        <span className={s.coverImage}>
          <img
            src={`/api/attachments/${card.coverAttachmentId}/preview`}
            alt=""
            loading="lazy"
          />
        </span>
      ) : card.coverColor ? (
        <span
          className={s.coverBar}
          style={{ backgroundColor: card.coverColor }}
          aria-hidden="true"
        />
      ) : null}
      <span className={s.faceBody}>
        {hasLabels && (
          <span id={labelsId} className={s.labelSet}>
            {card.badges!.labels.map((label) => (
              <Chip key={label.id} label={label} />
            ))}
          </span>
        )}
        <span className={s.title} data-completed={card.completed}>
          {onToggleComplete && (
            <button
              type="button"
              className={s.quickCheck}
              data-done={card.completed || undefined}
              aria-label={`Mark ${cardTitle(card)} complete`}
              aria-pressed={card.completed}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onToggleComplete();
              }}
            >
              {card.completed ? (
                <CheckCircle2 aria-hidden="true" />
              ) : (
                <Circle aria-hidden="true" />
              )}
            </button>
          )}
          {onOpen ? (
            <button
              type="button"
              className={s.cardOpen}
              data-card-open=""
              aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown"
              aria-describedby={describedBy}
              aria-disabled={disabled || undefined}
              onClick={() => onOpen()}
            >
              {cardTitle(card)}
            </button>
          ) : (
            <span className={s.titleText}>{cardTitle(card)}</span>
          )}
          <Pencil className={s.editHint} aria-hidden="true" />
        </span>
        {description && (
          <span id={previewId} className={s.preview}>
            {description}
          </span>
        )}
        {hasBadges && (
          <span id={badgesId}>
            <CardBadges card={card} today={today} />
          </span>
        )}
      </span>
    </span>
  );
}

function Composer({
  boardId,
  listId,
  close,
  onCancel,
  onError,
}: {
  boardId: string;
  listId?: string;
  close: () => void;
  onCancel?: () => void;
  onError: (message: string) => void;
}) {
  const [title, setTitle] = useState('');
  const [requestId] = useState(() => crypto.randomUUID());
  const change = useChange(boardId);
  const type = listId ? 'card' : 'list';
  const cancel = onCancel ?? close;
  return (
    <form
      className={s.composer}
      onKeyDown={(e) => {
        if (e.key === 'Escape') cancel();
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (!title.trim() || change.isPending) return;
        change.mutate(
          {
            path: listId
              ? '/lists/' + listId + '/cards'
              : '/boards/' + boardId + '/lists',
            method: 'POST',
            body: { title, requestId },
          },
          { onSuccess: close, onError: (error) => onError(error.message) },
        );
      }}
    >
      <input
        autoFocus
        aria-label={listId ? 'Card title' : 'List name'}
        placeholder={listId ? 'Card title' : 'List name'}
        maxLength={200}
        required
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <div>
        <button
          className="primary"
          disabled={!title.trim() || change.isPending}
        >
          Add {type}
        </button>
        <button
          type="button"
          className="icon"
          aria-label="Cancel"
          onClick={cancel}
        >
          <X aria-hidden="true" />
        </button>
      </div>
    </form>
  );
}
