import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import type { Board, BoardDetail } from '@tact/shared';
import {
  ArrowRight,
  Check,
  ChevronRight,
  ChevronsUpDown,
  Columns3,
  Folder,
  Home,
  Layers,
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
  currentBoard?: BoardDetail;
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
  currentBoard,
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
  const [flyoutOpen, setFlyoutOpen] = useState(false);
  const [flyoutTop, setFlyoutTop] = useState(66);
  const flyoutRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const railBoardsRef = useRef<HTMLButtonElement>(null);

  const navHighlight = useGlidingHighlight<HTMLDivElement>();
  const flyoutHighlight = useGlidingHighlight<HTMLDivElement>();

  const isOverview = location.pathname === '/';

  // Close flyout on route changes
  useEffect(() => {
    setFlyoutOpen(false);
  }, [location.pathname]);

  // Global Cmd/Ctrl + K shortcut for search
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setFlyoutOpen(false);
        onOpenSearch();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onOpenSearch]);

  // Close flyout on Escape or outside click
  useEffect(() => {
    if (!flyoutOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setFlyoutOpen(false);
        triggerRef.current?.focus();
      }
    }
    function onPointerDown(e: PointerEvent) {
      const target = e.target;
      if (
        target instanceof Node &&
        !flyoutRef.current?.contains(target) &&
        !triggerRef.current?.contains(target) &&
        !railBoardsRef.current?.contains(target)
      ) {
        setFlyoutOpen(false);
      }
    }
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [flyoutOpen]);

  function toggleFlyout(anchorEl?: HTMLElement | null) {
    if (anchorEl) {
      const rect = anchorEl.getBoundingClientRect();
      const maxTop = Math.max(24, window.innerHeight - 400);
      setFlyoutTop(Math.min(Math.max(24, rect.top - 96), maxTop));
    }
    setFlyoutOpen((prev) => !prev);
  }

  return (
    <>
      <aside className={s.shell} data-open={drawerOpen} aria-label="Workspace navigation">
        {/* Left narrow icon rail */}
        <div className={s.rail}>
          <Link
            to="/"
            className={s.logoLink}
            aria-label="Tact home"
            onClick={() => {
              setFlyoutOpen(false);
              onCloseDrawer();
            }}
          >
            <img src="/tact.svg" width="32" height="32" alt="" />
          </Link>

          <div className={s.railStack}>
            <Link
              to="/"
              className={s.railBtn}
              data-active={isOverview && !flyoutOpen}
              aria-label="Overview"
              title="Overview"
              onClick={() => {
                setFlyoutOpen(false);
                onCloseDrawer();
              }}
            >
              <Home />
            </Link>
            <button
              ref={railBoardsRef}
              type="button"
              className={s.railBtn}
              data-active={flyoutOpen || !!activeBoardId}
              aria-label="Boards"
              aria-expanded={flyoutOpen}
              title="Boards"
              onClick={(e) => toggleFlyout(e.currentTarget)}
            >
              <Layers />
            </button>
            <button
              type="button"
              className={s.railBtn}
              aria-label="Search cards"
              title="Search (⌘K)"
              onClick={() => {
                setFlyoutOpen(false);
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
                  setFlyoutOpen(false);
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
                onClick={() => {
                  setFlyoutOpen(false);
                  navigate('/');
                }}
              >
                <Avatar email={email} size="sm" />
              </button>
            )}
          </div>
        </div>

        {/* Wide frosted-glass sidebar */}
        <div className={s.sidebar}>
          <div className={s.topRow}>
            <button
              type="button"
              className={s.searchPill}
              onClick={() => {
                setFlyoutOpen(false);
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

          <button
            type="button"
            className={s.workspaceBtn}
            onClick={(e) => toggleFlyout(e.currentTarget)}
            aria-expanded={flyoutOpen}
          >
            <span className="truncate">Tact</span>
            <ChevronsUpDown />
          </button>

          <div className={s.navArea}>
            <div className={s.sectionLabel}>Boards</div>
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
                  `${s.navRow} ${isActive && !flyoutOpen ? s.navRowActive : ''}`
                }
                onPointerEnter={(e) => {
                  if (isOverview && !flyoutOpen) navHighlight.clear();
                  else navHighlight.moveTo(e.currentTarget);
                }}
                onFocus={(e) => {
                  if (isOverview && !flyoutOpen) navHighlight.clear();
                  else navHighlight.moveTo(e.currentTarget);
                }}
                onClick={() => {
                  setFlyoutOpen(false);
                  onCloseDrawer();
                }}
              >
                <LayoutGrid />
                <span className="truncate">Overview</span>
              </NavLink>

              <button
                ref={triggerRef}
                type="button"
                className={`${s.navRow} ${flyoutOpen ? s.navRowActive : ''}`}
                aria-expanded={flyoutOpen}
                aria-haspopup="menu"
                onPointerEnter={(e) => {
                  if (flyoutOpen) navHighlight.clear();
                  else navHighlight.moveTo(e.currentTarget);
                }}
                onFocus={(e) => {
                  if (flyoutOpen) navHighlight.clear();
                  else navHighlight.moveTo(e.currentTarget);
                }}
                onClick={(e) => toggleFlyout(e.currentTarget)}
              >
                <Folder />
                <span className="truncate">Boards</span>
                {boards.length > 0 && (
                  <span className={`${s.countBadge} tabular`}>{boards.length}</span>
                )}
                <ChevronRight className={s.chevron} data-open={flyoutOpen} />
              </button>

              {boards.map((item) => {
                const isCurrent = item.id === activeBoardId && !flyoutOpen;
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
                    onClick={() => {
                      setFlyoutOpen(false);
                      onCloseDrawer();
                    }}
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

      {/* Second frosted-glass flyout panel to the right of sidebar */}
      {flyoutOpen && (
        <div
          ref={flyoutRef}
          className={s.flyout}
          style={{ top: `${flyoutTop}px` }}
          role="dialog"
          aria-label="Boards list"
        >
          <div className={s.flyoutHeader}>
            <div className={s.flyoutTitleGroup}>
              <h2>Boards</h2>
              <span className="tabular">{boards.length}</span>
            </div>
            <button
              type="button"
              className={s.flyoutAdd}
              aria-label="Create board"
              title="Create board"
              onClick={() => {
                setFlyoutOpen(false);
                onCloseDrawer();
                onCreateBoard();
              }}
            >
              <Plus />
            </button>
          </div>

          <div
            ref={flyoutHighlight.containerRef}
            className={s.flyoutList}
            onPointerLeave={flyoutHighlight.clear}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) {
                flyoutHighlight.clear();
              }
            }}
          >
            <div
              className={s.flyoutGlide}
              style={flyoutHighlight.indicatorStyle}
              aria-hidden="true"
            />
            {boards.length === 0 ? (
              <p className={s.flyoutEmpty}>No boards yet</p>
            ) : (
              boards.map((item) => {
                const isSelected = item.id === activeBoardId;
                const meta =
                  currentBoard && currentBoard.id === item.id
                    ? `${currentBoard.lists.length} ${currentBoard.lists.length === 1 ? 'list' : 'lists'} · ${currentBoard.lists.reduce((sum, l) => sum + l.cards.length, 0)} cards`
                    : item.role === 'owner'
                      ? 'Owner'
                      : 'Shared';
                return (
                  <Link
                    key={item.id}
                    to={`/boards/${item.id}`}
                    className={s.flyoutItem}
                    data-active={isSelected}
                    onPointerEnter={(e) => flyoutHighlight.moveTo(e.currentTarget)}
                    onFocus={(e) => flyoutHighlight.moveTo(e.currentTarget)}
                    onClick={() => {
                      setFlyoutOpen(false);
                      onCloseDrawer();
                    }}
                  >
                    <span
                      className={s.flyoutThumb}
                      style={{ color: boardColor(item.id) }}
                      aria-hidden="true"
                    >
                      <Columns3 />
                    </span>
                    <span className={s.flyoutMeta}>
                      <strong className="truncate">{item.title}</strong>
                      <small className="tabular">{meta}</small>
                    </span>
                    {isSelected && <Check className={s.flyoutCheck} />}
                  </Link>
                );
              })
            )}
          </div>

          <div className={s.flyoutFooter}>
            <Link
              to="/"
              className={s.flyoutFooterLink}
              onClick={() => {
                setFlyoutOpen(false);
                onCloseDrawer();
              }}
            >
              <span>View all boards</span>
              <ArrowRight />
            </Link>
          </div>
        </div>
      )}
    </>
  );
}
