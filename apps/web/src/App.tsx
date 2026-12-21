import { lazy, Suspense, useEffect, useState } from 'react';
import {
  BrowserRouter,
  Link,
  NavLink,
  useParams,
  useNavigate,
  Route,
  Routes,
} from 'react-router-dom';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { Board, BoardDetail, User } from '@tact/shared';
import {
  Columns3,
  LayoutGrid,
  Menu,
  Moon,
  Plus,
  Sun,
  X,
  LoaderCircle,
  Search as SearchIcon,
  Users,
} from 'lucide-react';
import { api, client } from './lib/api';
import { Actions, Toast } from './components/Controls';
import { Editor, type Edit } from './components/Editor';
import { Share } from './components/Share';
import { Search } from './components/Search';
import { boardQueryKey } from './board/keys';
const CardDialog = lazy(() => import('./card/CardDialog'));
const BoardCanvas = lazy(() => import('./board/BoardCanvas'));
import styles from './App.module.css';

function Theme() {
  const [light, setLight] = useState(
    document.documentElement.dataset.theme === 'light',
  );
  function choose(value: boolean) {
    setLight(value);
    const theme = value ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('tact.theme', theme);
    } catch {
      /* Storage may be disabled. */
    }
  }
  return (
    <div className={styles.theme}>
      <button
        aria-pressed={light}
        onClick={() => choose(true)}
        aria-label="Light mode"
      >
        <Sun />
        <span>Light</span>
      </button>
      <button
        aria-pressed={!light}
        onClick={() => choose(false)}
        aria-label="Dark mode"
      >
        <Moon />
        <span>Dark</span>
      </button>
    </div>
  );
}

const colors = [
  '#829cff',
  '#f8c46b',
  '#d691eb',
  '#6bd7b6',
  '#ee988d',
  '#8fd6f6',
];
function color(id: string) {
  return colors[parseInt(id.slice(-4), 16) % colors.length];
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
    document.title = (board?.title ?? 'Boards') + ' · Tact';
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
    <div className={styles.workspace}>
      {drawer && (
        <button
          aria-label="Close navigation"
          className={styles.scrim}
          onClick={() => setDrawer(false)}
        />
      )}
      <aside className={styles.sidebar} data-open={drawer}>
        <div className={styles.brand}>
          <Link to="/" onClick={() => setDrawer(false)}>
            <img src="/tact.svg" width="27" alt="" />
            Tact
          </Link>
          <button
            className={'icon ' + styles.mobile}
            onClick={() => setDrawer(false)}
            aria-label="Close menu"
          >
            <X />
          </button>
        </div>
        <nav onClick={() => setDrawer(false)}>
          <NavLink to="/" end>
            <LayoutGrid />
            Boards
          </NavLink>
          {boards.data?.map((item) => (
            <NavLink key={item.id} to={'/boards/' + item.id}>
              <i style={{ background: color(item.id) }} />
              <span className="truncate">{item.title}</span>
            </NavLink>
          ))}
        </nav>
        {email && (
          <div className={styles.account}>
            <b>{email[0].toUpperCase()}</b>
            <span title={email} className="truncate">
              {email}
            </span>
          </div>
        )}
      </aside>
      <main className={styles.main} inert={drawer}>
        <header className={styles.header}>
          <button
            className={'icon ' + styles.mobile}
            aria-label="Open menu"
            onClick={() => setDrawer(true)}
          >
            <Menu />
          </button>
          <h1 className="truncate" title={board?.title}>
            {boardId ? board?.title : 'Boards'}
          </h1>
          {board && actions(board)}
          <div className={styles.tools}>
            <button
              title="Search cards"
              aria-label="Search cards"
              onClick={() => setDialog('search')}
            >
              <SearchIcon />
              <span>Search</span>
            </button>
            {board && (
              <button
                title={board.role === 'owner' ? 'Share board' : 'Board members'}
                aria-label={
                  board.role === 'owner' ? 'Share board' : 'Board members'
                }
                onClick={() => setDialog('share')}
              >
                <Users />
                <span>{board.role === 'owner' ? 'Share' : 'Members'}</span>
              </button>
            )}
          </div>
          <Theme />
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
          <Suspense
            fallback={<LoaderCircle className="spinner" aria-label="Loading" />}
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
        ) : (
          <div className={styles.grid}>
            {boards.data?.map((item) => (
              <div key={item.id} className={styles.tile}>
                <Link to={'/boards/' + item.id}>
                  <Columns3 style={{ color: color(item.id) }} />
                  <span>{item.title}</span>
                </Link>
                {actions(item)}
              </div>
            ))}
            <button
              className={styles.newBoard}
              onClick={() => setEdit({ kind: 'board' })}
            >
              <Plus />
              Create board
            </button>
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
