import { lazy, Suspense, useEffect, useState } from 'react';
import {
  BrowserRouter,
  Link,
  useParams,
  useNavigate,
  Route,
  Routes,
} from 'react-router-dom';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { Board, BoardDetail, BoardMember, User } from '@tact/shared';
import {
  Columns3,
  Globe,
  LayoutGrid,
  Menu,
  Plus,
  LoaderCircle,
  Users,
} from 'lucide-react';
import { api, client } from './lib/api';
import { Actions, Toast } from './components/Controls';
import { Editor, type Edit } from './components/Editor';
import { Share } from './components/Share';
import { Search } from './components/Search';
import { Sidebar, boardColor } from './components/Sidebar';
import { Preferences } from './components/Preferences';
import { Avatar } from './card/Badges';
import { boardQueryKey } from './board/keys';
const CardDialog = lazy(() => import('./card/CardDialog'));
const BoardCanvas = lazy(() => import('./board/BoardCanvas'));
import styles from './App.module.css';

function greetingFor(email?: string) {
  const hour = new Date().getHours();
  const part =
    hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  if (!email) return part;
  const raw = email.split('@')[0].split(/[._-]/)[0] || '';
  const name = raw ? raw[0].toUpperCase() + raw.slice(1) : '';
  return name ? `${part}, ${name}` : part;
}

function Workspace() {
  const { boardId, cardId } = useParams();
  const navigate = useNavigate();
  const [drawer, setDrawer] = useState(false);
  const [dialog, setDialog] = useState<'share' | 'search'>();
  const [edit, setEdit] = useState<Edit>();
  const [error, setError] = useState('');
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
  const board = current.error ? undefined : current.data;
  const card = cardId
    ? board?.lists.flatMap((l) => l.cards).find((c) => c.id === cardId)
    : undefined;
  const modal = edit;
  const failure = me.error ?? boards.error ?? current.error;

  useEffect(() => {
    setDialog(undefined);
  }, [boardId, cardId]);

  useEffect(() => {
    setDrawer(false);
    setEdit(undefined);
    setError('');
    document.title = (board?.title ?? 'Overview') + ' · Tact';
  }, [boardId, board?.title]);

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

  function actions(item: Board) {
    if (item.role !== 'owner') return null;
    return (
      <Actions
        name={item.title}
        rename={() => setEdit({ kind: 'board', item })}
        archive={() => setEdit({ kind: 'board', item, archive: true })}
      />
    );
  }

  return (
    <div className={styles.stage}>
      <div className={styles.backdrop} aria-hidden="true" />
      <div className={styles.workspace}>
        {drawer && (
          <button
            aria-label="Close navigation"
            className={styles.scrim}
            onClick={() => setDrawer(false)}
          />
        )}

        <Sidebar
          boards={boardList}
          currentBoard={board}
          activeBoardId={boardId}
          email={email}
          drawerOpen={drawer}
          onCloseDrawer={() => setDrawer(false)}
          onOpenSearch={() => setDialog('search')}
          onOpenShare={board ? () => setDialog('share') : undefined}
          onCreateBoard={() => setEdit({ kind: 'board' })}
          preferencesSlot={<Preferences />}
        />

        <main className={styles.main} inert={drawer}>
          <div className={styles.refraction} aria-hidden="true" />
          <header className={styles.header}>
            <button
              className={`icon ${styles.mobile}`}
              aria-label="Open menu"
              onClick={() => setDrawer(true)}
            >
              <Menu />
            </button>
            <span className={styles.headerCrumb}>
              {board ? <Columns3 /> : <LayoutGrid />}
              <span className="truncate" title={board?.title}>
                {boardId ? (board?.title ?? '') : 'Overview'}
              </span>
            </span>
            {board && actions(board)}

            <div className={styles.headerRight}>
              {board && memberList.length > 0 && (
                <button
                  type="button"
                  className={styles.avatarStack}
                  aria-label="Board members"
                  onClick={() => setDialog('share')}
                >
                  {memberList.slice(0, 4).map((m) => (
                    <Avatar key={m.id} email={m.email} size="sm" />
                  ))}
                  {memberList.length > 4 && (
                    <span className={`${styles.avatarMore} tabular`}>
                      +{memberList.length - 4}
                    </span>
                  )}
                </button>
              )}

              {board ? (
                <button
                  type="button"
                  className={styles.actionPill}
                  onClick={() => setDialog('share')}
                >
                  {board.role === 'owner' ? <Globe /> : <Users />}
                  <span>
                    {board.role === 'owner' ? 'Share board' : 'Members'}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  className={styles.actionPill}
                  onClick={() => setEdit({ kind: 'board' })}
                >
                  <Plus />
                  <span>New board</span>
                </button>
              )}
            </div>
          </header>

          {failure ? (
            <div className={styles.failure} role="alert">
              {failure.message}
              <button
                className="primary"
                onClick={() => void client.refetchQueries({ type: 'active' })}
              >
                Retry
              </button>
            </div>
          ) : boards.isPending || (boardId && current.isPending) ? (
            <LoaderCircle className="spinner" aria-label="Loading" />
          ) : board ? (
            <div className={styles.boardView}>
              <div className={styles.hero}>
                <h1 className="truncate">{board.title}</h1>
                <p className="tabular">
                  {board.lists.length}{' '}
                  {board.lists.length === 1 ? 'list' : 'lists'} · {totalCards}{' '}
                  {totalCards === 1 ? 'card' : 'cards'}
                </p>
              </div>
              <Suspense
                fallback={
                  <LoaderCircle className="spinner" aria-label="Loading" />
                }
              >
                <BoardCanvas
                  key={board.id}
                  board={board}
                  openCardId={card?.id}
                  onEdit={setEdit}
                  onError={setError}
                  onOpenCard={(id) =>
                    navigate('/boards/' + board.id + '/cards/' + id)
                  }
                />
              </Suspense>
            </div>
          ) : (
            <div className={styles.overview}>
              <div className={styles.hero}>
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
                        <small>{item.role === 'owner' ? 'Owner' : 'Shared'}</small>
                      </span>
                    </Link>
                    {actions(item)}
                  </div>
                ))}
                <button
                  className={styles.newBoard}
                  onClick={() => setEdit({ kind: 'board' })}
                >
                  <Plus />
                  <span>Create board</span>
                </button>
              </div>
            </div>
          )}
        </main>

        {dialog === 'search' && <Search close={() => setDialog(undefined)} />}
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
        {card && board && me.data && (
          <Suspense fallback={null}>
            <CardDialog
              key={card.id}
              board={board}
              card={card}
              user={me.data}
              close={() => navigate('/boards/' + board.id, { replace: true })}
            />
          </Suspense>
        )}
        {modal && (
          <Editor
            key={modal.item?.id}
            edit={modal}
            boardId={boardId}
            close={() => {
              setEdit(undefined);
            }}
            go={navigate}
          />
        )}
        {cardId && board && !card && !current.isFetching && !modal && (
          <Toast
            message="Card unavailable."
            close={() => navigate('/boards/' + boardId, { replace: true })}
          />
        )}
        {error && <Toast message={error} close={() => setError('')} />}
      </div>
    </div>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <Routes>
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
