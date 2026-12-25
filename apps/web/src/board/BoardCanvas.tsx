import { CardBadges, Chip } from '../card/Badges';
import { useEffect, useState, type KeyboardEvent } from 'react';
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
import { GripVertical, Plus, X, Pencil } from 'lucide-react';
import type { BoardDetail, Card } from '@tact/shared';
import { api, useChange } from '../lib/api';
import { Actions } from '../components/Controls';
import type { Edit } from '../components/Editor';
import { stripMarkdown } from './description';
import { boardQueryKey } from './keys';
import { useEdgeScroll } from './useEdgeScroll';
import {
  projectMove,
  targetFor,
  type Column,
  type DragItem,
  type Target,
} from './drag';
import s from './BoardCanvas.module.css';

interface Props {
  board: BoardDetail;
  openCardId?: string;
  onOpenCard: (id: string) => void;
  onError: (message: string) => void;
  onEdit: (edit: Edit) => void;
}

export default function BoardCanvas({
  board,
  openCardId,
  onOpenCard,
  onError,
  onEdit,
}: Props) {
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
  const cache = useQueryClient();
  const queryKey = boardQueryKey(board.id);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 220, tolerance: 6 },
    }),
  );
  const move = useMutation({
    mutationFn: ({ path, body }: NonNullable<ReturnType<typeof projectMove>>) =>
      api(path, 'PATCH', body),
    onMutate: async ({ next }) => {
      await cache.cancelQueries({ queryKey });
      cache.setQueryData(queryKey, next);
      return board;
    },
    onError: (error, _, snapshot) => {
      if (snapshot) cache.setQueryData(queryKey, snapshot);
      onError(error.message);
    },
    onSettled: (_, error) =>
      error instanceof TypeError
        ? undefined
        : cache.invalidateQueries({ queryKey }),
  });
  function commit(drag: DragItem, dest: Target) {
    const update = projectMove(board, drag, dest);
    if (update && !move.isPending) move.mutate(update);
  }
  function reset() {
    setActive(undefined);
    setTarget(undefined);
  }
  function keyMove(
    e: KeyboardEvent,
    item: DragItem,
    list: Column,
    index: number,
  ) {
    if (!e.altKey || !e.key.startsWith('Arrow')) return;
    e.preventDefault();
    const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const dy = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    const dest = board.lists[board.lists.indexOf(list) + dx];
    if (!dest || (item.kind === 'list' && !dx) || index + dy < 0) return;
    commit(item, { listId: dest.id, index: index + dy });
  }
  const activeColumn = board.lists.findIndex((l) => l.id === active?.item.id);
  const destColumn = board.lists.findIndex((l) => l.id === target?.listId);
  return (
    <DndContext
      autoScroll={{ threshold: { x: 0.065, y: 0.12 }, canScroll }}
      sensors={sensors}
      collisionDetection={collisionDetection}
      onDragStart={(e) => {
        setActive(e.active.data.current as DragItem);
        setTarget(undefined);
      }}
      onDragMove={(e) => setTarget(targetFor(e))}
      onDragOver={(e) => setTarget(targetFor(e))}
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
          draggable: 'Use Alt and arrow keys to move.',
        },
      }}
    >
      <div ref={canvas} className={s.canvas}>
        {board.lists.map((list, i) => (
          <Lane
            key={list.id}
            list={list}
            locked={move.isPending}
            marker={
              active?.kind === 'list' && destColumn === i && activeColumn !== i
                ? activeColumn < i
                  ? 'right'
                  : 'left'
                : undefined
            }
            insertion={
              active?.kind === 'card' && target?.listId === list.id
                ? target.index
                : undefined
            }
            draggedId={active?.item.id}
            onEdit={onEdit}
            onOpenCard={onOpenCard}
            keyMove={keyMove}
            add={() => setAdding(list.id)}
          >
            {adding === list.id && (
              <Composer
                boardId={board.id}
                listId={list.id}
                onError={onError}
                close={() => setAdding(undefined)}
              />
            )}
          </Lane>
        ))}
        <div className={s.add}>
          {adding === 'list' ? (
            <Composer
              boardId={board.id}
              onError={onError}
              close={() => setAdding(undefined)}
            />
          ) : (
            <button className={s.newList} onClick={() => setAdding('list')}>
              <Plus />
              Add list
            </button>
          )}
        </div>
      </div>
      <DragOverlay dropAnimation={null}>
        {active && (
          <div className={s.overlay}>
            {active.kind === 'card' ? (
              <CardFace card={active.item} />
            ) : (
              <>
                <div className={s.heading}>
                  <GripVertical />
                  {active.item.title}
                </div>
                {active.item.cards.slice(0, 4).map((c) => (
                  <CardFace key={c.id} card={c} />
                ))}
              </>
            )}
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

interface LaneProps extends Pick<Props, 'onEdit' | 'onOpenCard'> {
  list: Column;
  locked: boolean;
  marker?: string;
  insertion?: number;
  draggedId?: string;
  keyMove: (
    e: KeyboardEvent,
    item: DragItem,
    list: Column,
    index: number,
  ) => void;
  add: () => void;
  children: React.ReactNode;
}

function Lane({
  list,
  locked,
  marker,
  insertion,
  draggedId,
  onEdit,
  onOpenCard,
  keyMove,
  add,
  children,
}: LaneProps) {
  const item: DragItem = { kind: 'list', item: list };
  const { setNodeRef } = useDroppable({ id: list.id });
  const drag = useDraggable({ id: list.id, data: item, disabled: locked });
  const others = list.cards.filter((c) => c.id !== draggedId);
  const before = insertion !== undefined ? others[insertion]?.id : undefined;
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
        <button
          className={s.handle}
          ref={drag.setActivatorNodeRef}
          {...drag.attributes}
          {...drag.listeners}
          aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
          aria-label={'Move ' + list.title}
          onKeyDown={(e) => keyMove(e, item, list, 0)}
        >
          <GripVertical />
          <span className="truncate">{list.title}</span>
          <small className="tabular">{list.cards.length}</small>
        </button>
        <button
          className="icon"
          aria-label={'Add card to ' + list.title}
          onClick={add}
        >
          <Plus />
        </button>
        <Actions
          name={list.title}
          rename={() => onEdit({ kind: 'list', item: list })}
          archive={() => onEdit({ kind: 'list', item: list, archive: true })}
        />
      </div>
      <div className={s.stack}>
        {list.cards.map((card, index) => (
          <Task
            key={card.id}
            card={card}
            locked={locked}
            before={before === card.id}
            onOpen={() => onOpenCard(card.id)}
            onKey={(e) => keyMove(e, { kind: 'card', item: card }, list, index)}
          />
        ))}
        {insertion !== undefined && !before && <div className={s.end} />}
        {children}
      </div>
    </section>
  );
}

function Task({
  card,
  locked,
  before,
  onOpen,
  onKey,
}: {
  card: Card;
  locked: boolean;
  before: boolean;
  onOpen: () => void;
  onKey: (e: KeyboardEvent) => void;
}) {
  const drag = useDraggable({
    id: card.id,
    data: { kind: 'card', item: card },
    disabled: locked,
  });
  return (
    <button
      className={s.task}
      ref={drag.setNodeRef}
      {...drag.attributes}
      {...drag.listeners}
      aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown"
      data-card={card.id}
      data-before={before}
      data-dragging={drag.isDragging}
      onClick={onOpen}
      onKeyDown={onKey}
    >
      <CardFace card={card} />
    </button>
  );
}
function CardFace({ card }: { card: Card }) {
  const description = stripMarkdown(card.description.slice(0, 500));
  return (
    <span className={s.face}>
      {!!card.badges?.labels.length && (
        <span className={s.labelSet}>
          {card.badges.labels.map((label) => (
            <Chip key={label.id} label={label} />
          ))}
        </span>
      )}
      <span className={s.title} data-completed={card.completed}>
        {card.title}
        <Pencil />
      </span>
      {description && <span className={s.preview}>{description}</span>}
      <CardBadges card={card} />
    </span>
  );
}

function Composer({
  boardId,
  listId,
  close,
  onError,
}: {
  boardId: string;
  listId?: string;
  close: () => void;
  onError: (message: string) => void;
}) {
  const [title, setTitle] = useState('');
  const change = useChange(boardId);
  const type = listId ? 'card' : 'list';
  return (
    <form
      className={s.composer}
      onKeyDown={(e) => {
        if (e.key === 'Escape') close();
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
            body: { title },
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
          onClick={close}
        >
          <X />
        </button>
      </div>
    </form>
  );
}
