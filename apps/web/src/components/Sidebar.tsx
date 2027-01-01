import { useEffect, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import type { Board } from '@tact/shared';
import {
  Columns3,
  Home,
  Bot,
  LayoutGrid,
  Plus,
  Search as SearchIcon,
  Star,
  Users,
  X,
} from 'lucide-react';
import { useGlidingHighlight } from './useGlidingHighlight';
import { Avatar } from '../card/Badges';
import s from './Sidebar.module.css';

const boardSwatches = [
  '#f4a261',
  '#7fd1ae',
  '#e9c46a',
  '#f28b82',
  '#d4a373',
  '#c9c9d1',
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
  const navHighlight = useGlidingHighlight<HTMLDivElement>();

  const isOverview = location.pathname === '/';
  const isAgents = location.pathname === '/agents';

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
      id="workspace-nav"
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
            aria-current={isOverview ? 'page' : undefined}
            aria-label="Overview"
            title="Overview"
            onClick={onCloseDrawer}
          >
            <Home aria-hidden="true" />
          </Link>
          <Link
            to="/agents"
            className={s.railBtn}
            data-active={isAgents}
            aria-current={isAgents ? 'page' : undefined}
            aria-label="Agents"
            title="Agents"
            onClick={onCloseDrawer}
          >
            <Bot aria-hidden="true" />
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
            <Plus aria-hidden="true" />
          </button>
          <button
            type="button"
            className={s.railBtn}
            aria-label="Search cards"
            title="Search (⌘K / Ctrl+K)"
            onClick={() => {
              onCloseDrawer();
              onOpenSearch();
            }}
          >
            <SearchIcon aria-hidden="true" />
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
              <Users aria-hidden="true" />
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
            title="Search (⌘K / Ctrl+K)"
          >
            <SearchIcon aria-hidden="true" />
            <span>Search</span>
            <kbd>⌘K</kbd>
          </button>
          <button
            type="button"
            className={`icon ${s.mobileClose}`}
            onClick={onCloseDrawer}
            aria-label="Close navigation"
          >
            <X aria-hidden="true" />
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
            <Plus aria-hidden="true" />
          </button>
        </div>

        <nav className={s.navArea} aria-label="Workspace">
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
              <LayoutGrid aria-hidden="true" />
              <span className="truncate">Overview</span>
            </NavLink>
            <NavLink
              to="/agents"
              className={({ isActive }) =>
                `${s.navRow} ${isActive ? s.navRowActive : ''}`
              }
              onPointerEnter={(e) => {
                if (isAgents) navHighlight.clear();
                else navHighlight.moveTo(e.currentTarget);
              }}
              onFocus={(e) => {
                if (isAgents) navHighlight.clear();
                else navHighlight.moveTo(e.currentTarget);
              }}
              onClick={onCloseDrawer}
            >
              <Bot aria-hidden="true" />
              <span className="truncate">Agents</span>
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
                  <Columns3 aria-hidden="true" />
                  <span className="truncate">{item.title}</span>
                  {item.starred && (
                    <Star
                      className={s.starIcon}
                      role="img"
                      aria-label="Starred"
                    />
                  )}
                </NavLink>
              );
            })}
          </div>
        </nav>

        {preferencesSlot}

        {email && (
          <div className={s.account}>
            <Avatar email={email} size="sm" decorative />
            <span title={email} className="truncate">
              {email}
            </span>
          </div>
        )}
      </div>
    </aside>
  );
}
