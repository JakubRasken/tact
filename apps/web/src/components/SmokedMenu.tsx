import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight } from 'lucide-react';
import { useGlidingHighlight } from './useGlidingHighlight';
import s from './SmokedMenu.module.css';

export interface SmokedMenuProps {
  anchor: HTMLElement;
  label: string;
  align?: 'left' | 'right';
  width?: number;
  portal?: boolean;
  onClose: () => void;
  children: (ctx: {
    onRowEnter: (el: HTMLElement | null) => void;
    clearHighlight: () => void;
  }) => ReactNode;
}

export function SmokedMenu({
  anchor,
  label,
  align = 'left',
  width = 276,
  portal = true,
  onClose,
  children,
}: SmokedMenuProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const { containerRef, indicatorStyle, moveTo, clear } =
    useGlidingHighlight<HTMLDivElement>();

  useLayoutEffect(() => {
    const el = panelRef.current;
    if (!el) return;

    function place() {
      if (!el) return;
      const a = anchor.getBoundingClientRect();
      const pad = 10;
      const panelW = el.offsetWidth;
      const panelH = el.offsetHeight;
      const desiredLeft = align === 'right' ? a.right - panelW : a.left;
      const left = Math.max(
        pad,
        Math.min(window.innerWidth - panelW - pad, desiredLeft),
      );

      const spaceBelow = window.innerHeight - a.bottom - pad;
      const spaceAbove = a.top - pad;
      const desiredTop =
        spaceBelow < panelH && spaceAbove > spaceBelow
          ? a.top - panelH - 6
          : a.bottom + 6;
      const top = Math.max(
        pad,
        Math.min(window.innerHeight - panelH - pad, desiredTop),
      );

      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
    }

    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
    };
  }, [anchor, align]);

  useEffect(() => {
    const panel = panelRef.current;
    const first = panel?.querySelector<HTMLElement>('[data-menu-row]');
    (first ?? panel)?.focus({ preventScroll: true });
    let closedByOutsidePointer = false;

    function onPointerDown(e: PointerEvent) {
      if (
        e.target instanceof Node &&
        !panelRef.current?.contains(e.target) &&
        !anchor.contains(e.target)
      ) {
        closedByOutsidePointer = true;
        onCloseRef.current();
      }
    }
    function onKeyDown(e: globalThis.KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    }
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
      if (!closedByOutsidePointer && anchor.isConnected) {
        const active = document.activeElement;
        if (!active || active === document.body || panel?.contains(active)) {
          anchor.focus({ preventScroll: true });
        }
      }
    };
  }, [anchor]);

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Tab') {
      const focusables = Array.from(
        panelRef.current?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((el) => !el.closest('[aria-hidden="true"]'));
      if (!focusables.length) return;
      const firstEl = focusables[0];
      const lastEl = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === firstEl || !panelRef.current?.contains(active)) {
          e.preventDefault();
          lastEl.focus();
        }
      } else if (active === lastEl) {
        e.preventDefault();
        firstEl.focus();
      }
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    // Allow normal arrow navigation inside inputs/textareas/calendar
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.closest('[data-submenu-body]'))
    ) {
      return;
    }
    const rows = Array.from(
      containerRef.current?.querySelectorAll<HTMLElement>('[data-menu-row]') ??
        [],
    ).filter((el) => !el.hasAttribute('disabled'));
    if (!rows.length) return;
    e.preventDefault();
    const current = rows.indexOf(document.activeElement as HTMLElement);
    let next = 0;
    if (e.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % rows.length;
    else if (e.key === 'ArrowUp')
      next = current <= 0 ? rows.length - 1 : current - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = rows.length - 1;
    rows[next]?.focus();
    moveTo(rows[next] ?? null);
  }

  const content = (
    <div
      ref={panelRef}
      className={s.panel}
      style={{ width: `min(${width}px, calc(100vw - 20px))` }}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      <div
        ref={containerRef}
        className={s.list}
        onPointerLeave={clear}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) clear();
        }}
      >
        <div
          className={s.glide}
          style={indicatorStyle}
          aria-hidden="true"
        />
        {children({ onRowEnter: moveTo, clearHighlight: clear })}
      </div>
    </div>
  );

  return portal ? createPortal(content, document.body) : content;
}

export function SmokedMenuRow({
  icon,
  label,
  value,
  chevron,
  expanded,
  destructive,
  disabled,
  onEnter,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  value?: string;
  chevron?: boolean;
  expanded?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  onEnter: (el: HTMLElement | null) => void;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-menu-row=""
      data-destructive={destructive || undefined}
      data-expanded={expanded || undefined}
      aria-expanded={chevron ? !!expanded : undefined}
      disabled={disabled}
      className={s.row}
      onPointerEnter={(e) => onEnter(expanded ? null : e.currentTarget)}
      onFocus={(e) => onEnter(expanded ? null : e.currentTarget)}
      onClick={onClick}
    >
      <span className={s.rowIcon} aria-hidden="true">
        {icon}
      </span>
      <span className={`${s.rowLabel} truncate`}>{label}</span>
      {value && <span className={`${s.rowValue} truncate tabular`}>{value}</span>}
      {chevron && (
        <ChevronRight
          className={s.rowChevron}
          data-open={expanded || undefined}
          aria-hidden="true"
        />
      )}
    </button>
  );
}

export function SmokedSubmenu({
  expanded,
  trigger,
  children,
}: {
  expanded: boolean;
  trigger: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={s.group} data-expanded={expanded || undefined}>
      {trigger}
      <div
        className={s.expandWrap}
        data-open={expanded || undefined}
        aria-hidden={!expanded}
      >
        <div className={s.expandInner}>
          {expanded && (
            <div className={s.expandBody} data-submenu-body="">
              {children}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
