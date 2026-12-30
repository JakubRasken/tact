import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArchiveRestore, Download, LoaderCircle, Trash2 } from 'lucide-react';
import type { ArchivedItems, Board } from '@tact/shared';
import { api } from '../lib/api';
import { boardQueryKey } from '../board/keys';
import { Modal, Toast } from './Controls';
import s from './ArchiveDrawer.module.css';

function ArchiveError({ retry }: { retry: () => void }) {
  return (
    <div className={s.empty}>
      <p role="alert">Couldn’t load the archive.</p>
      <button type="button" className="primary" onClick={retry}>
        Retry
      </button>
    </div>
  );
}

export function ArchiveDrawer({
  boardId,
  close,
}: {
  boardId: string;
  close: () => void;
}) {
  const [tab, setTab] = useState<'cards' | 'lists'>('cards');
  const cardsTabRef = useRef<HTMLButtonElement>(null);
  const listsTabRef = useRef<HTMLButtonElement>(null);
  const [confirmDelete, setConfirmDelete] = useState<{
    id: string;
    title: string;
  }>();
  const cache = useQueryClient();
  const queryKey = ['archived', boardId];
  const archived = useQuery({
    queryKey,
    queryFn: () => api<ArchivedItems>('/boards/' + boardId + '/archived'),
    gcTime: 0,
  });

  const action = useMutation({
    mutationFn: ({ path, method }: { path: string; method: 'POST' | 'DELETE' }) =>
      api(path, method),
    onSuccess: async () => {
      await Promise.all([
        cache.invalidateQueries({ queryKey }),
        cache.invalidateQueries({ queryKey: boardQueryKey(boardId) }),
      ]);
    },
  });

  const cards = archived.data?.cards ?? [];
  const lists = archived.data?.lists ?? [];

  return (
    <Modal
      name={confirmDelete ? 'Delete card permanently?' : 'Archived items'}
      close={() => {
        if (action.isPending) return;
        if (confirmDelete) setConfirmDelete(undefined);
        else close();
      }}
    >
      {confirmDelete ? (
        <div>
          <h2>Delete card permanently?</h2>
          <p className="archive-title">{confirmDelete.title}</p>
          <p className={s.warn}>
            This permanently deletes the card and its comments, checklists, and
            attachments. This cannot be undone.
          </p>
          <div className="actions">
            <button
              type="button"
              className="subtle"
              autoFocus
              disabled={action.isPending}
              onClick={() => setConfirmDelete(undefined)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="danger"
              disabled={action.isPending}
              onClick={() =>
                action.mutate(
                  {
                    path: '/cards/' + confirmDelete.id,
                    method: 'DELETE',
                  },
                  { onSuccess: () => setConfirmDelete(undefined) },
                )
              }
            >
              Delete permanently
            </button>
          </div>
        </div>
      ) : (
        <>
          <h2>Archived items</h2>
          <div
            className={s.tabs}
            role="tablist"
            aria-label="Archived item type"
            onKeyDown={(e) => {
              if (
                !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)
              ) {
                return;
              }
              e.preventDefault();
              const next =
                e.key === 'Home'
                  ? 'cards'
                  : e.key === 'End'
                    ? 'lists'
                    : tab === 'cards'
                      ? 'lists'
                      : 'cards';
              setTab(next);
              (next === 'cards' ? cardsTabRef : listsTabRef).current?.focus();
            }}
          >
            <button
              ref={cardsTabRef}
              id="archived-tab-cards"
              type="button"
              role="tab"
              aria-selected={tab === 'cards'}
              aria-controls="archived-tabpanel"
              tabIndex={tab === 'cards' ? 0 : -1}
              className={s.tab}
              onClick={() => setTab('cards')}
            >
              Cards {archived.data && <span className="tabular">{cards.length}</span>}
            </button>
            <button
              ref={listsTabRef}
              id="archived-tab-lists"
              type="button"
              role="tab"
              aria-selected={tab === 'lists'}
              aria-controls="archived-tabpanel"
              tabIndex={tab === 'lists' ? 0 : -1}
              className={s.tab}
              onClick={() => setTab('lists')}
            >
              Lists {archived.data && <span className="tabular">{lists.length}</span>}
            </button>
          </div>

          {archived.isError ? (
            <ArchiveError retry={() => void archived.refetch()} />
          ) : archived.isPending ? (
            <LoaderCircle
              className="spinner"
              role="status"
              aria-label="Loading archived items"
            />
          ) : (
            <div
              id="archived-tabpanel"
              role="tabpanel"
              aria-labelledby={
                tab === 'cards' ? 'archived-tab-cards' : 'archived-tab-lists'
              }
              className={s.list}
            >
              {tab === 'cards' ? (
                cards.length === 0 ? (
                  <p className={s.empty}>No archived cards</p>
                ) : (
                  cards.map((card) => (
                    <div key={card.id} className={s.item}>
                      <div className={s.meta}>
                        <strong className="truncate">{card.title}</strong>
                        <small className="truncate">{card.listTitle}</small>
                      </div>
                      <div className={s.btns}>
                        <button
                          type="button"
                          className="subtle"
                          aria-label={'Restore ' + card.title}
                          disabled={action.isPending}
                          onClick={() =>
                            action.mutate({
                              path: '/cards/' + card.id + '/restore',
                              method: 'POST',
                            })
                          }
                        >
                          <ArchiveRestore aria-hidden="true" />
                          Restore
                        </button>
                        <button
                          type="button"
                          className="icon archive"
                          aria-label={'Delete ' + card.title}
                          disabled={action.isPending}
                          onClick={() =>
                            setConfirmDelete({ id: card.id, title: card.title })
                          }
                        >
                          <Trash2 aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))
                )
              ) : lists.length === 0 ? (
                <p className={s.empty}>No archived lists</p>
              ) : (
                lists.map((list) => (
                  <div key={list.id} className={s.item}>
                    <div className={s.meta}>
                      <strong className="truncate">{list.title}</strong>
                    </div>
                    <button
                      type="button"
                      className="subtle"
                      aria-label={'Restore ' + list.title}
                      disabled={action.isPending}
                      onClick={() =>
                        action.mutate({
                          path: '/lists/' + list.id + '/restore',
                          method: 'POST',
                        })
                      }
                    >
                      <ArchiveRestore aria-hidden="true" />
                      Restore
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
        </>
      )}

      {action.error && (
        <Toast
          message={action.error.message}
          close={() => action.reset()}
        />
      )}
    </Modal>
  );
}

export function ArchivedBoardsModal({ close, exportBoard }: {
  close: () => void;
  exportBoard: (id: string) => void;
}) {
  const cache = useQueryClient();
  const archived = useQuery({
    queryKey: ['boards', 'archived'],
    queryFn: () => api<Board[]>('/boards?archived=true'),
    gcTime: 0,
  });

  const restore = useMutation({
    mutationFn: (id: string) => api('/boards/' + id + '/restore', 'POST'),
    onSuccess: async () => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['boards'] }),
        cache.invalidateQueries({ queryKey: ['boards', 'archived'] }),
      ]);
    },
  });

  const list = archived.data ?? [];

  return (
    <Modal name="Archived boards" close={() => {
      if (!restore.isPending) close();
    }}>
      <h2>Archived boards</h2>
      {archived.isError ? (
        <ArchiveError retry={() => void archived.refetch()} />
      ) : archived.isPending ? (
        <LoaderCircle
          className="spinner"
          role="status"
          aria-label="Loading archived boards"
        />
      ) : (
        <div className={s.list}>
          {list.length === 0 ? (
            <p className={s.empty}>No archived boards</p>
          ) : (
            list.map((board) => (
              <div key={board.id} className={s.item}>
                <div className={s.meta}>
                  <strong className="truncate">{board.title}</strong>
                </div>
                <button
                  type="button"
                  className="subtle"
                  aria-label={'Export JSON for ' + board.title}
                  title="Export JSON"
                  onClick={() => exportBoard(board.id)}
                >
                  <Download aria-hidden="true" />
                </button>
                {board.role === 'owner' && (
                  <button
                    type="button"
                    className="subtle"
                    aria-label={'Restore ' + board.title}
                    disabled={restore.isPending}
                    onClick={() => restore.mutate(board.id)}
                  >
                    <ArchiveRestore aria-hidden="true" />
                    Restore
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}
      {restore.error && (
        <Toast
          message={restore.error.message}
          close={() => restore.reset()}
        />
      )}
    </Modal>
  );
}
