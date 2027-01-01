import { TrelloImport } from './components/TrelloImport';
import { Login, Logout } from './Login';
import { localDay, subscribeLocalDay } from './card/model';
import { findBoardCard } from './board/selectors';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  BrowserRouter,
  Link,
  useParams,
  useNavigate,
  useLocation,
  Route,
  Routes,
} from 'react-router-dom';
import {
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type { Board, BoardDetail, BoardMember, Card, User } from '@tact/shared';
import {
  ArchiveRestore,
  Calendar as CalendarIcon,
  Columns3,
  Download,
  Globe,
  Kanban,
  LayoutGrid,
  LoaderCircle,
  Menu,
  Plus,
  Star,
  Table2,
  Users,
  Upload,
} from 'lucide-react';
import { AccessError, api, client } from './lib/api';
import { Actions, Modal, Toast } from './components/Controls';
import { Editor, type Edit } from './components/Editor';
import { Share } from './components/Share';
import { Search } from './components/Search';
import { Sidebar, boardColor } from './components/Sidebar';
import { Preferences } from './components/Preferences';
import { FilterMenu } from './board/FilterMenu';
import { BoardCalendarView, BoardTableView } from './board/BoardViews';
import {
  activeFilterCount,
  emptyFilter,
  filterBoard,
  type BoardFilter,
} from './board/filters';
import { Avatar } from './card/Badges';
import { boardQueryKey } from './board/keys';
const ArchiveDrawer = lazy(() =>
  import('./components/ArchiveDrawer').then(m => ({ default: m.ArchiveDrawer })),
);
const ArchivedBoardsModal = lazy(() =>
  import('./components/ArchiveDrawer').then(m => ({ default: m.ArchivedBoardsModal })),
);
const Agents = lazy(() => import('./Agents'));
const CardDialog = lazy(() => import('./card/CardDialog'));
const BoardCanvas = lazy(() => import('./board/BoardCanvas'));
import styles from './App.module.css';

type ViewMode = 'board' | 'table' | 'calendar';
const viewOrder: readonly ViewMode[] = ['board', 'table', 'calendar'];

function greetingFor(email?: string) {
  const hour = new Date().getHours();
  const part =
    hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  if (!email) return part;
  const raw = email.split('@')[0].split(/[._-]/)[0] || '';
  const name = raw ? raw[0].toUpperCase() + raw.slice(1) : '';
  return name ? `${part}, ${name}` : part;
}

async function downloadBoardJson(id: string) {
  const board = await api<BoardDetail>(`/boards/${id}/export`);
  const blob = new Blob([JSON.stringify(board, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${board.title.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'board'}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

function Workspace() {
  const { boardId, cardId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const cache = useQueryClient();
  const [drawer, setDrawer] = useState(false);
  const [dialog, setDialog] = useState<
    'share' | 'search' | 'archive' | 'archivedBoards' | 'trello'
  >();
  const [edit, setEdit] = useState<Edit>();
  const [error, setError] = useState('');
  function exportBoard(id: string) {
    void downloadBoardJson(id).catch((err: Error) => setError(err.message));
  }
  const [view, setView] = useState<ViewMode>('board');
  const [filter, setFilter] = useState<BoardFilter>(emptyFilter);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const wasDrawerOpenRef = useRef(false);
  const viewTabRefs = useRef<Record<ViewMode, HTMLButtonElement | null>>({
    board: null,
    table: null,
    calendar: null,
  });

  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api<User>('/me'),
    staleTime: Infinity,
  });
  const boards = useQuery({
    queryKey: ['boards'],
    queryFn: () => api<Board[]>('/boards'),
    refetchOnWindowFocus: true,
  });
  const current = useQuery({
    queryKey: boardQueryKey(boardId ?? ''),
    queryFn: () => api<BoardDetail>('/boards/' + boardId),
    enabled: !!boardId,
    refetchOnWindowFocus: true,
    gcTime: 0,
  });
  const members = useQuery({
    queryKey: ['members', boardId],
    queryFn: () => api<BoardMember[]>('/boards/' + boardId + '/members'),
    enabled: !!boardId,
    staleTime: 30_000,
  });

  const starMutation = useMutation({
    mutationFn: ({ id, starred }: { id: string; starred: boolean }) =>
      api('/boards/' + id + '/star', 'PATCH', { starred }),
    onSuccess: async (_, { id }) => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['boards'] }),
        cache.invalidateQueries({ queryKey: boardQueryKey(id) }),
      ]);
    },
    onError: (err: Error) => setError(err.message),
  });

  const quickComplete = useMutation({
    mutationFn: (item: Card) =>
      api('/cards/' + item.id, 'PATCH', { completed: !item.completed }),
    onSuccess: async () => {
      if (boardId) {
        await cache.invalidateQueries({ queryKey: boardQueryKey(boardId) });
      }
    },
    onError: (err: Error) => setError(err.message),
  });
  const handleToggleComplete = useCallback(
    (item: Card) => quickComplete.mutate(item),
    [quickComplete.mutate],
  );
  const handleOpenCard = useCallback(
    (id: string, comments?: boolean) => {
      if (!boardId) return;
      navigate('/boards/' + boardId + '/cards/' + id, {
        state: comments ? { comments: true } : null,
      });
    },
    [boardId, navigate],
  );

  const board = current.error instanceof AccessError ? undefined : current.data;
  const today = useSyncExternalStore(subscribeLocalDay, localDay);
  const visibleBoard = useMemo(
    () => (board ? filterBoard(board, filter, today) : undefined),
    [board, filter, today],
  );
  // Keep the dialog mounted after any failed refresh so local drafts survive.
  const dialogBoard = current.data;
  const card = useMemo(
    () => (dialogBoard && cardId ? findBoardCard(dialogBoard, cardId) : undefined),
    [dialogBoard, cardId],
  );
  // A transient refetch failure must not unmount editors on a cached board.
  const failure = [me, boards, current].find(
    query => query.error instanceof AccessError || (query.error && !query.data),
  )?.error;
  const refreshError = me.error ?? boards.error ?? current.error ?? members.error;
  const [dismissedRefresh, dismissRefresh] = useState<Error>();

  useEffect(() => {
    setDialog(undefined);
  }, [boardId, cardId]);

  useEffect(() => {
    setDrawer(false);
    setEdit(undefined);
    setError('');
    setView('board');
    setFilter(emptyFilter);
  }, [boardId]);

  useEffect(() => {
    document.title = (board?.title ?? 'Overview') + ' · Tact';
  }, [board?.title]);

  useEffect(() => {
    if (!drawer) return;
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') setDrawer(false);
    }
    const media = window.matchMedia('(max-width:760px)');
    const hide = () => setDrawer(false);
    media.addEventListener('change', hide);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('keydown', key);
      media.removeEventListener('change', hide);
    };
  }, [drawer]);

  useEffect(() => {
    if (drawer) {
      wasDrawerOpenRef.current = true;
      const nav = document.getElementById('workspace-nav');
      const target = nav?.querySelector<HTMLElement>(
        'button[aria-label="Close navigation"], a[href], button:not([disabled])',
      );
      target?.focus({ preventScroll: true });
    } else if (wasDrawerOpenRef.current) {
      wasDrawerOpenRef.current = false;
      if (!dialog && !edit && !card && menuBtnRef.current?.isConnected) {
        menuBtnRef.current.focus({ preventScroll: true });
      }
    }
  }, [drawer, dialog, edit, card]);

  useEffect(() => {
    if (!error) return;
    const timeout = setTimeout(() => setError(''), 5000);
    return () => clearTimeout(timeout);
  }, [error]);

  const email = me.data?.email;
  const boardList = boards.data ?? [];
  const memberList = members.data ?? [];
  const totalCards = board
    ? board.lists.reduce((sum, list) => sum + list.cards.length, 0)
    : 0;
  const visibleCards = visibleBoard
    ? visibleBoard.lists.reduce((sum, list) => sum + list.cards.length, 0)
    : 0;
  const isFiltered = activeFilterCount(filter) > 0;

  function overviewActions(item: Board) {
    if (item.role !== 'owner') return null;
    return (
      <Actions
        name={item.title}
        rename={() => setEdit({ kind: 'board', item })}
        archive={() => setEdit({ kind: 'board', item, archive: true })}
      />
    );
  }

  function boardHeaderActions(item: BoardDetail) {
    const owner = item.role === 'owner';
    return (
      <Actions
        name={item.title}
        rename={owner ? () => setEdit({ kind: 'board', item }) : undefined}
        archive={
          owner
            ? () => setEdit({ kind: 'board', item, archive: true })
            : undefined
        }
        extras={[
          {
            icon: <ArchiveRestore />,
            label: 'Archived items',
            onClick: () => setDialog('archive'),
          },
          {
            icon: <Download />,
            label: 'Export JSON',
            onClick: () => exportBoard(item.id),
          },
        ]}
      />
    );
  }

  return (
    <div className={styles.workspace}>
      <a
        href="#main-content" className="skip-link"
        tabIndex={drawer ? -1 : undefined}
        aria-hidden={drawer || undefined}
      >
        Skip to main content
      </a>
      {drawer && (
        <button
          type="button"
          tabIndex={-1}
          aria-label="Close navigation"
          className={styles.scrim}
          onClick={() => setDrawer(false)}
        />
      )}

      <Sidebar
        boards={boardList}
        activeBoardId={boardId}
        email={email}
        drawerOpen={drawer}
        onCloseDrawer={() => setDrawer(false)}
        onOpenSearch={() => setDialog('search')}
        onOpenShare={board ? () => setDialog('share') : undefined}
        onCreateBoard={() => setEdit({ kind: 'board' })}
        preferencesSlot={<><Preferences /><Logout /></>}
      />

      <main id="main-content" tabIndex={-1} className={styles.main} inert={drawer}>
        <div className={styles.refraction} aria-hidden="true" />
        <header className={styles.header}>
          <button
            ref={menuBtnRef}
            type="button"
            className={`icon ${styles.mobile}`}
            aria-label="Open menu"
            aria-expanded={drawer}
            aria-controls="workspace-nav"
            onClick={() => setDrawer(true)}
          >
            <Menu aria-hidden="true" />
          </button>
          <span className={styles.headerCrumb}>
            {board ? (
              <Columns3 aria-hidden="true" />
            ) : (
              <LayoutGrid aria-hidden="true" />
            )}
            <span className="truncate" title={board?.title}>
              {boardId ? (board?.title ?? '') : 'Overview'}
            </span>
          </span>
          {board && (
            <>
              <button
                type="button"
                className={`icon ${styles.starBtn}`}
                data-starred={board.starred || undefined}
                aria-label="Star board"
                aria-pressed={!!board.starred}
                onClick={() =>
                  starMutation.mutate({
                    id: board.id,
                    starred: !board.starred,
                  })
                }
              >
                <Star aria-hidden="true" />
              </button>
              {boardHeaderActions(board)}
            </>
          )}

          <div className={styles.headerRight}>
            {board && (
              <FilterMenu
                board={board}
                members={memberList}
                filter={filter}
                onChange={setFilter}
              />
            )}

            {board && memberList.length > 0 && (
              <button
                type="button"
                className={styles.avatarStack}
                aria-label="Board members"
                onClick={() => setDialog('share')}
              >
                {memberList.slice(0, 4).map((m) => (
                  <Avatar key={m.id} email={m.email} size="sm" decorative />
                ))}
                {memberList.length > 4 && (
                  <span
                    className={`${styles.avatarMore} tabular`}
                    aria-hidden="true"
                  >
                    +{memberList.length - 4}
                  </span>
                )}
              </button>
            )}

            {board ? (
              <button
                type="button"
                className={styles.actionPill}
                aria-label={board.role === 'owner' ? 'Share board' : 'Members'}
                onClick={() => setDialog('share')}
              >
                {board.role === 'owner' ? (
                  <Globe aria-hidden="true" />
                ) : (
                  <Users aria-hidden="true" />
                )}
                <span>
                  {board.role === 'owner' ? 'Share board' : 'Members'}
                </span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className={styles.actionPill}
                  aria-label="Archived boards"
                  onClick={() => setDialog('archivedBoards')}
                >
                  <ArchiveRestore aria-hidden="true" />
                  <span>Archived</span>
                </button>
                <button
                  type="button"
                  className={styles.actionPill}
                  aria-label="New board"
                  onClick={() => setEdit({ kind: 'board' })}
                >
                  <Plus aria-hidden="true" />
                  <span>New board</span>
                </button>
              </>
            )}
          </div>
        </header>

        {failure ? (
          <div className={styles.failure} role="alert">
            {failure.message}
            <button
              type="button"
              className="primary"
              onClick={() => void client.refetchQueries({ type: 'active' })}
            >
              Retry
            </button>
          </div>
        ) : boards.isPending || (boardId && current.isPending) ? (
          <LoaderCircle className="spinner" role="status" aria-label="Loading" />
        ) : board && visibleBoard ? (
          <div className={styles.boardView}>
            <div className={styles.heroRow}>
              <div className={styles.hero}>
                <h1 className="truncate">{board.title}</h1>
                <p className="tabular">
                  {board.lists.length}{' '}
                  {board.lists.length === 1 ? 'list' : 'lists'} ·{' '}
                  {isFiltered
                    ? `${visibleCards} of ${totalCards} cards`
                    : `${totalCards} ${totalCards === 1 ? 'card' : 'cards'}`}
                </p>
                {board.description && (
                  <p className={styles.boardDesc}>{board.description}</p>
                )}
              </div>

              <div
                className={styles.viewSwitch}
                role="tablist"
                aria-label="Board view"
                onKeyDown={(e) => {
                  if (
                    !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)
                  ) {
                    return;
                  }
                  e.preventDefault();
                  const idx = viewOrder.indexOf(view);
                  const next =
                    e.key === 'Home'
                      ? viewOrder[0]
                      : e.key === 'End'
                        ? viewOrder[viewOrder.length - 1]
                        : viewOrder[
                            (idx +
                              (e.key === 'ArrowRight' ? 1 : -1) +
                              viewOrder.length) %
                              viewOrder.length
                          ];
                  setView(next);
                  viewTabRefs.current[next]?.focus();
                }}
              >
                <button
                  ref={(el) => {
                    viewTabRefs.current.board = el;
                  }}
                  id="tab-board"
                  type="button"
                  role="tab"
                  aria-label="Board"
                  aria-selected={view === 'board'}
                  aria-controls="board-view-panel"
                  tabIndex={view === 'board' ? 0 : -1}
                  onClick={() => setView('board')}
                >
                  <Kanban aria-hidden="true" />
                  <span>Board</span>
                </button>
                <button
                  ref={(el) => {
                    viewTabRefs.current.table = el;
                  }}
                  id="tab-table"
                  type="button"
                  role="tab"
                  aria-label="Table"
                  aria-selected={view === 'table'}
                  aria-controls="board-view-panel"
                  tabIndex={view === 'table' ? 0 : -1}
                  onClick={() => setView('table')}
                >
                  <Table2 aria-hidden="true" />
                  <span>Table</span>
                </button>
                <button
                  ref={(el) => {
                    viewTabRefs.current.calendar = el;
                  }}
                  id="tab-calendar"
                  type="button"
                  role="tab"
                  aria-label="Calendar"
                  aria-selected={view === 'calendar'}
                  aria-controls="board-view-panel"
                  tabIndex={view === 'calendar' ? 0 : -1}
                  onClick={() => setView('calendar')}
                >
                  <CalendarIcon aria-hidden="true" />
                  <span>Calendar</span>
                </button>
              </div>
            </div>

            <div
              id="board-view-panel"
              role="tabpanel"
              aria-labelledby={`tab-${view}`}
              className={styles.viewPanel}
            >
              {view === 'board' ? (
                <Suspense
                  fallback={
                    <LoaderCircle
                      className="spinner"
                      role="status"
                      aria-label="Loading"
                    />
                  }
                >
                  <BoardCanvas
                    key={board.id}
                    board={board}
                    visibleBoard={visibleBoard}
                    today={today}
                    openCardId={card?.id}
                    onEdit={setEdit}
                    onError={setError}
                    onToggleComplete={handleToggleComplete}
                    onOpenCard={handleOpenCard}
                  />
                </Suspense>
              ) : view === 'table' ? (
                <BoardTableView
                  board={visibleBoard}
                  onToggleComplete={(c) => quickComplete.mutate(c)}
                  onOpenCard={(id) =>
                    navigate('/boards/' + board.id + '/cards/' + id)
                  }
                />
              ) : (
                <BoardCalendarView
                  board={visibleBoard}
                  onOpenCard={(id) =>
                    navigate('/boards/' + board.id + '/cards/' + id)
                  }
                />
              )}
            </div>
          </div>
        ) : (
          <div className={styles.overview}>
            <div className={styles.overviewInner}>
              <div className={styles.overviewHero}>
                <h1>{greetingFor(email)}</h1>
                <p className="tabular">
                  {boardList.length}{' '}
                  {boardList.length === 1 ? 'board' : 'boards'}
                </p>
              </div>
              <div className={styles.grid}>
                {boardList.map((item) => (
                  <div key={item.id} className={styles.tile}>
                    <Link to={'/boards/' + item.id}>
                      <span
                        className={styles.tileIcon}
                        style={{ color: boardColor(item.id) }}
                        aria-hidden="true"
                      >
                        <Columns3 />
                      </span>
                      <span className={styles.tileText}>
                        <strong className="truncate">{item.title}</strong>
                        {item.role !== 'owner' && <small>Member</small>}
                      </span>
                    </Link>
                    <button
                      type="button"
                      className={`icon ${styles.starBtn}`}
                      data-starred={item.starred || undefined}
                      aria-label={'Star ' + item.title}
                      aria-pressed={!!item.starred}
                      onClick={() =>
                        starMutation.mutate({
                          id: item.id,
                          starred: !item.starred,
                        })
                      }
                    >
                      <Star aria-hidden="true" />
                    </button>
                    {overviewActions(item)}
                  </div>
                ))}
                <button
                  type="button"
                  className={styles.newBoard}
                  onClick={() => setEdit({ kind: 'board' })}
                >
                  <Plus aria-hidden="true" />
                  <span>Create board</span>
                </button>
                <button type="button" className={styles.newBoard} onClick={() => setDialog('trello')}>
                  <Upload aria-hidden="true" />
                  <span>Import from Trello</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
      {dialog === 'trello' && (
        <TrelloImport close={() => setDialog(undefined)} archive={() => setDialog('archivedBoards')} />
      )}

      {dialog === 'search' && <Search close={() => setDialog(undefined)} />}
      <Suspense
        fallback={
          <Modal name="Loading archive" close={() => setDialog(undefined)}>
            <LoaderCircle className="spinner" role="status" aria-label="Loading archive" />
          </Modal>
        }
      >
        {dialog === 'archive' && board && (
          <ArchiveDrawer boardId={board.id} close={() => setDialog(undefined)} />
        )}
        {dialog === 'archivedBoards' && (
          <ArchivedBoardsModal exportBoard={exportBoard} close={() => setDialog(undefined)} />
        )}
      </Suspense>
      {dialog === 'share' && board && me.data && (
        <Share
          board={board}
          userId={me.data.id}
          close={() => setDialog(undefined)}
          leave={() => {
            setDialog(undefined);
            navigate('/', { replace: true });
          }}
        />
      )}
      {card && dialogBoard && me.data && (
        <Suspense fallback={null}>
          <CardDialog
            key={card.id}
            board={dialogBoard}
            workspaceError={failure ?? refreshError ?? undefined}
            card={card}
            openComments={location.state?.comments === true}
            user={me.data}
            close={() => navigate('/boards/' + dialogBoard.id, { replace: true })}
          />
        </Suspense>
      )}
      {edit && (
        <Editor
          key={edit.item?.id}
          edit={edit}
          boardId={boardId}
          close={() => {
            setEdit(undefined);
          }}
          go={navigate}
        />
      )}
      {cardId && board && !card && !current.isFetching && !edit && (
        <Toast
          message="Card unavailable."
          close={() => navigate('/boards/' + boardId, { replace: true })}
        />
      )}
      {!error && !failure && !card && dialog !== 'share' && refreshError &&
        refreshError !== dismissedRefresh && (
          <Toast
            message={refreshError === members.error
              ? 'Couldn’t load board members. ' + refreshError.message
              : 'Couldn’t refresh. ' + refreshError.message}
            close={() => dismissRefresh(refreshError)}
          />
        )}
      {error && <Toast message={error} close={() => setError('')} />}
    </div>
  );
}

export default function App() {
  const [signedOut, setSignedOut] = useState(false);
  useEffect(() => {
    const lock = () => setSignedOut(true);
    window.addEventListener('tact:unauthorized', lock);
    return () => window.removeEventListener('tact:unauthorized', lock);
  }, []);
  if (signedOut) return <Login />;
  return (
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <Routes>
          <Route
            path="/agents"
            element={
              <Suspense fallback="Loading agents…">
                <Agents />
              </Suspense>
            }
          />
          <Route path="/" element={<Workspace />} />
          <Route path="/boards/:boardId" element={<Workspace />} />
          <Route
            path="/boards/:boardId/cards/:cardId"
            element={<Workspace />}
          />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
