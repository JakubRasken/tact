import { useEffect, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import type { Board } from '@tact/shared';
import {
  Columns3,
  Home,
  LayoutGrid,
  Plus,
  Search as SearchIcon,
  Users,
  X,
} from 'lucide-react';
import { useGlidingHighlight } from './useGlidingHighlight';
import { Avatar } from '../card/Badges';
import s from './Sidebar.module.css';

const boardSwatches = [
  '#8ab4f8',
  '#f4a261',
  '#7fd1ae',
  '#e9c46a',
  '#f28b82',
  '#a8b5ff',
];

export function boardColor(id: string) {
  const n = parseInt(id.slice(-4), 16);
  return boardSwatches[(Number.isNaN(n) ? 0 : n) % boardSwatches.length];
}

interface SidebarProps {
  boards: Board[];
  activeBoardId?: string;
  email?: string;
  drawerOpen: boolean;
  onCloseDrawer: () => void;
  onOpenSearch: () => void;
  onOpenShare?: () => void;
  onCreateBoard: () => void;
  preferencesSlot?: ReactNode;
}

export function Sidebar({
  boards,
  activeBoardId,
  email,
  drawerOpen,
  onCloseDrawer,
  onOpenSearch,
  onOpenShare,
  onCreateBoard,
  preferencesSlot,
}: SidebarProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const navHighlight = useGlidingHighlight<HTMLDivElement>();

  const isOverview = location.pathname === '/';

  // Global Cmd/Ctrl + K shortcut for search
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenSearch();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onOpenSearch]);

  return (
    <aside
      className={s.shell}
      data-open={drawerOpen}
      aria-label="Workspace navigation"
    >
      {/* Left narrow icon rail */}
      <div className={s.rail}>
        <Link
          to="/"
          className={s.logoLink}
          aria-label="Tact home"
          onClick={onCloseDrawer}
        >
          <img src="/tact.svg" width="32" height="32" alt="" />
        </Link>

        <div className={s.railStack}>
          <Link
            to="/"
            className={s.railBtn}
            data-active={isOverview}
            aria-label="Overview"
            title="Overview"
            onClick={onCloseDrawer}
          >
            <Home />
          </Link>
          <button
            type="button"
            className={s.railBtn}
            aria-label="Create board"
            title="Create board"
            onClick={() => {
              onCloseDrawer();
              onCreateBoard();
            }}
          >
            <Plus />
          </button>
          <button
            type="button"
            className={s.railBtn}
            aria-label="Search cards"
            title="Search (⌘K)"
            onClick={() => {
              onCloseDrawer();
              onOpenSearch();
            }}
          >
            <SearchIcon />
          </button>
          {onOpenShare && (
            <button
              type="button"
              className={s.railBtn}
              aria-label="Board members"
              title="Members"
              onClick={() => {
                onCloseDrawer();
                onOpenShare();
              }}
            >
              <Users />
            </button>
          )}
        </div>

        <div className={s.railBottom}>
          {email && (
            <button
              type="button"
              className={s.railAvatarBtn}
              title={email}
              aria-label={`Signed in as ${email}`}
              onClick={() => navigate('/')}
            >
              <Avatar email={email} size="sm" />
            </button>
          )}
        </div>
      </div>

      {/* Wide frosted-glass sidebar over full-height nature backdrop */}
      <div className={s.sidebar}>
        <div className={s.topRow}>
          <button
            type="button"
            className={s.searchPill}
            onClick={() => {
              onCloseDrawer();
              onOpenSearch();
            }}
            aria-label="Search cards"
          >
            <SearchIcon />
            <span>Search</span>
            <kbd>⌘K</kbd>
          </button>
          <button
            type="button"
            className={`icon ${s.mobileClose}`}
            onClick={onCloseDrawer}
            aria-label="Close navigation"
          >
            <X />
          </button>
        </div>

        <div className={s.workspaceHeader}>
          <span className="truncate">Tact</span>
          <button
            type="button"
            className={s.addBoardBtn}
            aria-label="Create board"
            title="Create board"
            onClick={() => {
              onCloseDrawer();
              onCreateBoard();
            }}
          >
            <Plus />
          </button>
        </div>

        <div className={s.navArea}>
          <div
            ref={navHighlight.containerRef}
            className={s.navList}
            onPointerLeave={navHighlight.clear}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) {
                navHighlight.clear();
              }
            }}
          >
            <div
              className={s.glidePill}
              style={navHighlight.indicatorStyle}
              aria-hidden="true"
            />

            <NavLink
              to="/"
              end
              className={({ isActive }) =>
                `${s.navRow} ${isActive ? s.navRowActive : ''}`
              }
              onPointerEnter={(e) => {
                if (isOverview) navHighlight.clear();
                else navHighlight.moveTo(e.currentTarget);
              }}
              onFocus={(e) => {
                if (isOverview) navHighlight.clear();
                else navHighlight.moveTo(e.currentTarget);
              }}
              onClick={onCloseDrawer}
            >
              <LayoutGrid />
              <span className="truncate">Overview</span>
            </NavLink>

            {boards.length > 0 && (
              <div className={s.sectionLabel}>Boards</div>
            )}

            {boards.map((item) => {
              const isCurrent = item.id === activeBoardId;
              return (
                <NavLink
                  key={item.id}
                  to={`/boards/${item.id}`}
                  className={`${s.navRow} ${isCurrent ? s.navRowActive : ''}`}
                  onPointerEnter={(e) => {
                    if (isCurrent) navHighlight.clear();
                    else navHighlight.moveTo(e.currentTarget);
                  }}
                  onFocus={(e) => {
                    if (isCurrent) navHighlight.clear();
                    else navHighlight.moveTo(e.currentTarget);
                  }}
                  onClick={onCloseDrawer}
                >
                  <Columns3 />
                  <span className="truncate">{item.title}</span>
                </NavLink>
              );
            })}
          </div>
        </div>

        {preferencesSlot}

        {email && (
          <div className={s.account}>
            <Avatar email={email} size="sm" />
            <span title={email} className="truncate">
              {email}
            </span>
          </div>
        )}
      </div>
    </aside>
  );
}
