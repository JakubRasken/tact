import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ink } from '../apps/web/src/card/model';

const root = fileURLToPath(new URL('..', import.meta.url));
const readWeb = (relPath: string) =>
  readFileSync(join(root, 'apps', 'web', 'src', relPath), 'utf8');

type Rgb = [number, number, number];

function parseHex(hex: string): Rgb {
  const raw = hex.trim().replace(/^#/, '');
  const full =
    raw.length === 3
      ? raw
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : raw;
  if (full.length !== 6) {
    throw new Error(`Invalid hex color: ${hex}`);
  }
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function relativeLuminance([r, g, b]: Rgb): number {
  const [rl, gl, bl] = [r, g, b].map((channel) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rl + 0.7152 * gl + 0.0722 * bl;
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function compositeWhite(base: Rgb, alpha: number): Rgb {
  return [
    Math.round(255 * alpha + base[0] * (1 - alpha)),
    Math.round(255 * alpha + base[1] * (1 - alpha)),
    Math.round(255 * alpha + base[2] * (1 - alpha)),
  ];
}

function compositeRgba(
  fg: Rgb,
  fgAlpha: number,
  bg: Rgb,
): Rgb {
  return [
    Math.round(fg[0] * fgAlpha + bg[0] * (1 - fgAlpha)),
    Math.round(fg[1] * fgAlpha + bg[1] * (1 - fgAlpha)),
    Math.round(fg[2] * fgAlpha + bg[2] * (1 - fgAlpha)),
  ];
}

function parseRgba(value: string): { rgb: Rgb; alpha: number } {
  const match = value.match(
    /rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)/,
  );
  if (!match) {
    throw new Error(`Invalid rgba color: ${value}`);
  }
  return {
    rgb: [Number(match[1]), Number(match[2]), Number(match[3])],
    alpha: Number(match[4]),
  };
}

function readToken(css: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`${escaped}:\\s*([^;]+);`));
  if (!match) {
    throw new Error(`Missing CSS token ${name}`);
  }
  return match[1].trim();
}

describe('Accessibility contrast tokens', () => {
  it('meets WCAG 2.1 AA (4.5:1) for primary, secondary, and muted text on dark surfaces', () => {
    const tokens = readWeb('styles/tokens.css');
    const surfaces: Rgb[] = [
      parseHex(readToken(tokens, '--bg-canvas')),
      parseHex(readToken(tokens, '--surface-lane')),
      parseHex(readToken(tokens, '--surface-card')),
      compositeWhite(parseHex(readToken(tokens, '--surface-card')), 0.055),
    ];

    const textColors = [
      readToken(tokens, '--text-primary'),
      readToken(tokens, '--text-secondary'),
      readToken(tokens, '--text-muted'),
    ].map(parseHex);

    for (const fg of textColors) {
      for (const bg of surfaces) {
        expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
      }
    }

    const danger = parseHex(readToken(tokens, '--danger'));
    const dangerText = parseHex(readToken(tokens, '--danger-text'));
    expect(contrastRatio(danger, dangerText)).toBeGreaterThanOrEqual(4.5);
  });

  it('meets contrast targets for muted text on smoked/clear glass and active sidebar indicators', () => {
    const tokens = readWeb('styles/tokens.css');
    const sidebarCss = readWeb('components/Sidebar.module.css');
    const menuCss = readWeb('components/SmokedMenu.module.css');

    // Active sidebar focus ring and starred icon on --pill-active-bg (#f5f5f7)
    const activeBg = parseHex(readToken(tokens, '--pill-active-bg'));
    const activeFg = parseHex(readToken(tokens, '--pill-active-fg'));
    expect(sidebarCss).toContain('.navRowActive:focus-visible');
    expect(sidebarCss).toContain('outline-color: var(--pill-active-fg);');
    expect(contrastRatio(activeFg, activeBg)).toBeGreaterThanOrEqual(4.5);

    const activeStarMatch = sidebarCss.match(
      /\.navRowActive \.starIcon\s*\{[^}]*color:\s*(#[\da-fA-F]{6})/,
    );
    expect(activeStarMatch).not.toBeNull();
    expect(
      contrastRatio(parseHex(activeStarMatch![1]), activeBg),
    ).toBeGreaterThanOrEqual(3.0);

    // SmokedMenu .rowValue over Frosted & Clear glass menu backgrounds over dark/mid backdrops
    const rowValueMatch = menuCss.match(
      /\.rowValue\s*\{[^}]*color:\s*(rgba\([^)]+\))/,
    );
    expect(rowValueMatch).not.toBeNull();
    const rowValue = parseRgba(rowValueMatch![1]);
    const clearBlock = tokens.split(":root[data-glass='clear']")[1];
    const clearMenuBg = parseRgba(readToken(clearBlock, '--glass-menu-bg'));
    const midBackdrop: Rgb = [96, 96, 102];
    const clearMenuSurface = compositeRgba(
      clearMenuBg.rgb,
      clearMenuBg.alpha,
      midBackdrop,
    );
    const compositedRowValue = compositeRgba(
      rowValue.rgb,
      rowValue.alpha,
      clearMenuSurface,
    );
    expect(
      contrastRatio(compositedRowValue, clearMenuSurface),
    ).toBeGreaterThanOrEqual(4.5);

    // Reduced transparency and high contrast media query overrides exist
    expect(tokens).toContain('@media (prefers-reduced-transparency: reduce)');
    expect(tokens).toContain('@media (prefers-contrast: more)');
  });

  it('meets WCAG 2.1 AA (4.5:1) for all built-in label palette colors using ink()', () => {
    const picker = readWeb('card/Picker.tsx');
    const block = picker.match(/const palette = \[([\s\S]*?)\];/);
    expect(block).not.toBeNull();
    const hexes = Array.from(block![1].matchAll(/hex:\s*'(#[\da-fA-F]{6})'/g)).map(
      (m) => m[1],
    );
    expect(hexes).toHaveLength(20);
    for (const hex of hexes) {
      const fg = parseHex(ink(hex));
      const bg = parseHex(hex);
      expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('Accessibility roles, labels, and focus styles', () => {
  it('preserves keyboard focus outlines on inputs and stops spinner motion under reduced motion', () => {
    const css = readWeb('styles/global.css');
    expect(css).toContain('.skip-link');
    expect(css).toContain('input:focus-visible,\ntextarea:focus-visible');
    expect(css).toContain('input:focus:not(:focus-visible)');
    expect(css).toContain('animation-iteration-count: 1 !important;');
    expect(css).toContain('.spinner {\n    animation: none;');
  });

  it('exposes skip link, mobile-safe button labels, and drawer attributes in App.tsx', () => {
    const app = readWeb('App.tsx');
    expect(app).toContain('href="#main-content" className="skip-link"');
    expect(app).toContain('id="main-content" tabIndex={-1}');
    expect(app).toContain('aria-expanded={drawer}');
    expect(app).toContain('aria-controls="workspace-nav"');
    expect(app).toContain('aria-label="Board"');
    expect(app).toContain('aria-label="Table"');
    expect(app).toContain('aria-label="Calendar"');
    expect(app).toContain('aria-label="Archived boards"');
    expect(app).toContain('aria-label="New board"');
    expect(app).toContain('aria-label="Star board"');
    expect(app).toContain('role="status"');
  });

  it('provides keyboard card opening and table semantics in BoardViews.tsx', () => {
    const views = readWeb('board/BoardViews.tsx');
    expect(views).toContain('aria-label={`${board.title} cards`}');
    expect(views).toContain('<th scope="col">Card</th>');
    expect(views).toContain('className={`${s.cardTitleBtn} truncate`}');
    expect(views).toContain('aria-label={`Mark ${cardTitle(card)} complete`}');
    expect(views).toContain('<h2 aria-live="polite">');
  });

  it('exposes pressed state on FilterMenu options', () => {
    const filterMenu = readWeb('board/FilterMenu.tsx');
    expect(filterMenu).toContain('aria-pressed={filter.noLabels}');
    expect(filterMenu).toContain('aria-pressed={filter.unassigned}');
    expect(filterMenu).toContain('aria-pressed={selected}');
  });

  it('aligns dialog popover roles and live-region semantics in dialogs and menus', () => {
    const controls = readWeb('components/Controls.tsx');
    const canvas = readWeb('board/BoardCanvas.tsx');
    const sidebar = readWeb('components/Sidebar.tsx');
    const archive = readWeb('components/ArchiveDrawer.tsx');
    const search = readWeb('components/Search.tsx');
    const menuCss = readWeb('components/SmokedMenu.module.css');
    const editor = readWeb('components/Editor.tsx');
    const share = readWeb('components/Share.tsx');

    expect(controls).toContain('aria-haspopup="dialog"');
    expect(controls).toContain("role={tone === 'status' ? 'status' : 'alert'}");
    expect(canvas).toContain('aria-haspopup="dialog"');
    expect(canvas).toContain('<h2 className="sr-only">{list.title}</h2>');
    expect(canvas).toContain('label="Move left"');
    expect(canvas).toContain('label="Move right"');
    expect(sidebar).toContain('id="workspace-nav"');
    expect(sidebar).toContain('<nav className={s.navArea} aria-label="Workspace">');
    expect(sidebar).toContain("aria-current={isOverview ? 'page' : undefined}");
    expect(sidebar).toContain("aria-current={isAgents ? 'page' : undefined}");
    expect(sidebar).toContain('role="img"\n                      aria-label="Starred"');
    expect(archive).toContain('aria-label="Archived item type"');
    expect(search).toContain('aria-label="Search cards"');
    expect(search).toContain('<p role="status" aria-live="polite">');
    expect(menuCss).toContain('.panel:focus-visible');
    expect(editor).toContain('className="field-label"');
    expect(share).toContain('className="field-label"');
  });

  it('labels card detail controls, checklists, and color swatches clearly', () => {
    const dialog = readWeb('card/CardDialog.tsx');
    const sections = readWeb('card/Sections.tsx');
    const picker = readWeb('card/Picker.tsx');
    const dates = readWeb('card/Dates.tsx');

    expect(dialog).toContain('aria-label={`Card details: ${cardTitle(card ?? summary)}`}');
    expect(dialog).toContain('aria-label="Loading card"');
    expect(dialog).toContain('aria-haspopup="dialog"');
    expect(dialog).toContain("aria-expanded={popup?.panel === 'Actions'}");
    expect(dialog).toContain("aria-expanded={activePanel === 'Members'}");
    expect(dialog).toContain("aria-expanded={activePanel === 'Labels'}");
    expect(dialog).toContain("aria-expanded={activePanel === 'Dates'}");
    expect(dialog).toContain("tone={error || warning ? 'error' : 'status'}");
    expect(sections).toContain('aria-label="Comments"');
    expect(sections).toContain('aria-pressed={hideChecked}');
    expect(sections).toContain("aria-expanded={activePanel === 'Attachment'}");
    expect(sections).toContain(
      "aria-label={group ? `${group.title} progress` : 'Checklist progress'}",
    );
    expect(sections).toContain('aria-label={`Delete ${group.title} checklist`}');
    expect(sections).toContain('aria-label={`Edit comment by ${comment.email}`}');
    expect(sections).toContain('aria-label={`Delete comment by ${comment.email}`}');
    expect(picker).toContain('label="Move card"');
    expect(picker).toContain("aria-label={'Color ' + swatch.name}");
    expect(picker).toContain("aria-label={'Cover ' + swatch.name}");
    expect(dates).toContain('<strong aria-live="polite">');
  });

  it('exposes progressbar roles, h4 card headings, and contextual labels on /agents', () => {
    const agents = readWeb('Agents.tsx');
    expect(agents).toContain('role="progressbar"');
    expect(agents).toContain('aria-valuenow={pct}');
    expect(agents).toContain('aria-valuemin={0}');
    expect(agents).toContain('aria-valuemax={100}');
    expect(agents).toContain('<h4>{title}</h4>');
    expect(agents).toContain('aria-label={r.name}');
    expect(agents).toContain('aria-label={label}');
    expect(agents).toContain('aria-label={`Approve ${title}`}');
    expect(agents).toContain(
      'aria-label={`Show ${nextBatch} more in ${label}`}',
    );
    expect(agents).toContain(
      'aria-label={`Collapse ${label} to ${COLUMN_TASK_LIMIT} tasks`}',
    );
    expect(agents).toContain(
      'aria-label={`View PR for ${title} (opens in new tab)`}',
    );
  });
});
