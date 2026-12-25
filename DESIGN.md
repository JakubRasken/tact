# Tact Design System — Frosted & Smoked Glass Architecture

This document defines the visual language, glass material system, color palette, typography, motion choreography, accessibility guarantees, and explicit ban list for Tact.

All functionality, API contracts, data models, auth, and drag-and-drop persistence remain unchanged; this specification governs visual presentation and interaction feel.

---

## 1. Glass Material Recipe

Tact uses two distinct real-glass materials built on `backdrop-filter` so surfaces visibly refract and react to what lies behind them (never flat opaque gray).

### 1.1 Frosted Sidebar & Flyout Glass (Reference 1)

Floats over a full-bleed photographic alpine forest/mountain backdrop (pale misty sky at top, rugged green-brown evergreen canopy below).

| Property | Frosted Mode (Default) | Clear Glass Mode (`data-glass="clear"`) |
| --- | --- | --- |
| Backdrop filter | `blur(36px) saturate(165%) brightness(0.92)` | `blur(14px) saturate(190%) brightness(1.02)` |
| Surface tint (rail) | `rgba(18, 20, 18, 0.42)` | `rgba(18, 20, 18, 0.24)` |
| Surface tint (sidebar) | `rgba(22, 24, 22, 0.36)` | `rgba(24, 26, 24, 0.18)` |
| Adaptive readability scrim (top bright sky) | `linear-gradient(180deg, rgba(12, 14, 16, 0.46) 0%, rgba(12, 14, 16, 0.18) 38%, rgba(12, 14, 16, 0.28) 100%)` | `linear-gradient(180deg, rgba(12, 14, 16, 0.52) 0%, rgba(12, 14, 16, 0.22) 42%, rgba(12, 14, 16, 0.30) 100%)` |
| Flyout panel tint | `rgba(20, 22, 24, 0.72)` | `rgba(20, 22, 24, 0.52)` |
| Flyout backdrop filter | `blur(36px) saturate(185%)` | `blur(16px) saturate(200%)` |
| Outer hairline border | `1px solid rgba(255, 255, 255, 0.14)` | `1px solid rgba(255, 255, 255, 0.22)` |
| Specular edge highlight (top & left) | `inset 0 1px 0 rgba(255, 255, 255, 0.22), inset 1px 0 0 rgba(255, 255, 255, 0.10)` | `inset 0 1px 0 rgba(255, 255, 255, 0.34), inset 1px 0 0 rgba(255, 255, 255, 0.16)` |
| Deep elevation shadow | `0 24px 64px rgba(0, 0, 0, 0.52), 0 4px 16px rgba(0, 0, 0, 0.32)` | `0 24px 64px rgba(0, 0, 0, 0.48), 0 4px 16px rgba(0, 0, 0, 0.28)` |

### 1.2 Dark Smoked Glass Menus, Popovers & Sheets (Reference 2)

Used for all floating menus (board/list/card actions, workspace menu, pickers for labels/members/dates/attachments) and modal sheets (card detail, search, share, editor).

| Property | Smoked Popover / Menu | Glass Sheet / Dialog |
| --- | --- | --- |
| Backdrop filter | `blur(32px) saturate(190%)` (Clear: `blur(16px) saturate(210%)`) | `blur(36px) saturate(175%)` (Clear: `blur(18px) saturate(195%)`) |
| Surface tint | `rgba(18, 18, 22, 0.78)` (Clear: `rgba(18, 18, 22, 0.58)`) | `rgba(16, 16, 19, 0.86)` (Clear: `rgba(16, 16, 19, 0.70)`) |
| Border | `1px solid rgba(255, 255, 255, 0.11)` | `1px solid rgba(255, 255, 255, 0.10)` |
| Specular edge highlight | `inset 0 1px 0 rgba(255, 255, 255, 0.16), inset 1px 0 0 rgba(255, 255, 255, 0.08)` | `inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 1px 0 0 rgba(255, 255, 255, 0.06)` |
| Shadow | `0 22px 54px rgba(0, 0, 0, 0.68), 0 2px 10px rgba(0, 0, 0, 0.42)` | `0 28px 80px rgba(0, 0, 0, 0.74), 0 4px 18px rgba(0, 0, 0, 0.46)` |
| Active/Hover highlight pill | `rgba(255, 255, 255, 0.09)` with `inset 0 1px 0 rgba(255, 255, 255, 0.08)` | `rgba(255, 255, 255, 0.08)` |

### 1.3 Corner Radii (Continuous Squircle Scale)

| Token | Value | Usage |
| --- | --- | --- |
| `--radius-xs` | `8px` | Kbd hint pills, small checkboxes, compact tags |
| `--radius-sm` | `10px` | Buttons, inputs, list items, menu hover pills |
| `--radius-md` | `12px` | Sidebar row pills, search pill, inline submenu container |
| `--radius-lg` | `16px` | Kanban cards, list containers, board overview tiles |
| `--radius-xl` | `20px` | Flyout panel, smoked-glass popovers/menus, card detail sheet |
| `--radius-frame` | `22px` | Outer application shell frame over the nature backdrop |
| `--radius-pill` | `9999px` | Primary action buttons, toggles, avatars, count badges |

---

## 2. Color Palette

### 2.1 Core Surfaces & Text

| Token | Value | Purpose |
| --- | --- | --- |
| `--bg-canvas` | `#0E0E10` | Main board canvas near-black ground |
| `--surface-card` | `#161619` | Flat dark card & overview tile surface |
| `--surface-card-hover` | `#1C1C20` | Elevated card hover surface |
| `--surface-lane` | `#121215` | Subtle column ground (1px hairline border) |
| `--surface-input` | `rgba(255, 255, 255, 0.05)` | Recessed dark inputs inside sheets/forms |
| `--border-hairline` | `rgba(255, 255, 255, 0.08)` | Standard 1px card/lane/divider hairline |
| `--border-strong` | `rgba(255, 255, 255, 0.15)` | Hover/focused borders, glass edges |
| `--text-primary` | `#F5F5F7` | Primary grotesque copy & titles (AAA on dark) |
| `--text-secondary` | `#9E9DA4` | Warm neutral gray subtitles, metadata, icons |
| `--text-muted` | `#6E6D74` | Quiet placeholders, disabled labels, chevrons |
| `--pill-active-bg` | `#F5F5F7` | Active sidebar row solid white pill |
| `--pill-active-fg` | `#111114` | Active sidebar row dark text & icon |
| `--accent-toggle` | `#74A3FF` | Active preference toggle track (cool calm blue) |
| `--danger` | `#FF7A7A` | Destructive action text & border |
| `--danger-soft` | `rgba(255, 107, 107, 0.14)` | Destructive hover background |
| `--success-soft` | `rgba(92, 214, 159, 0.16)` | Completed state badge surface |
| `--success` | `#74E0AE` | Completed state icon & text |

### 2.2 Flat Member Avatar Palette

Deterministic flat colored circles with dark ink (`#141418`) initials — never gradients.

- Warm apricot: `#F4A261`
- Soft sky: `#8AB4F8`
- Muted periwinkle: `#A8B5FF`
- Sage mint: `#7FD1AE`
- Warm coral: `#F28B82`
- Sand gold: `#E9C46A`

### 2.3 Background Refraction Layer

Behind the `#0E0E10` board canvas and smoked-glass popovers, a restrained fixed background layer carries ultra-subtle chromatic/iridescent caustic streaks near the far right/bottom edges (`opacity: 0.22` in normal mode, `0.08` in Focus mode, `pointer-events: none`). It lives strictly in the background layer so smoked-glass menus visibly refract color when floating over it — never applied as gradient fills on cards, buttons, or controls.

---

## 3. Typography Scale

Primary family: `'Inter Variable', 'Inter', -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Segoe UI', sans-serif`.
Tabular figures (`font-variant-numeric: tabular-nums`) are applied wherever real counts or timestamps appear (board/list/card counts, checklist ratios, comment counts, dates, progress percentages).

| Role | Size / Line-Height | Weight | Tracking | Notes |
| --- | --- | --- | --- | --- |
| Board / Greeting H1 | `30px` / `1.18` (mobile `24px`) | `650` | `-0.032em` | Bold primary heading in main area |
| Top bar title | `14px` / `1.3` | `560` | `-0.015em` | Paired with 16px thin line icon |
| Workspace title | `16px` / `1.25` | `580` | `-0.02em` | Sidebar workspace switcher |
| Section label | `10.5px` / `1.2` | `600` | `0.085em` | Uppercase grotesque (`BOARDS`, `PREFERENCES`) — sans-serif, never monospace |
| Sidebar / Menu row | `14px` / `1.35` | `480` | `-0.01em` | Clean, single-line with 16px thin stroke icon |
| Card title | `14px` / `1.42` | `540` | `-0.012em` | Primary white text |
| Body / Preview / Subtitle | `13px` / `1.5` | `420` | `-0.008em` | Warm gray (`--text-secondary`) |
| Metadata / Count badge | `12px` / `1.2` | `500` | `0` | `tabular-nums`, real data only |

---

## 4. Motion Choreography

| Interaction | Curve | Duration | Mechanics |
| --- | --- | --- | --- |
| Gliding hover highlight pill | `cubic-bezier(0.22, 1, 0.36, 1)` | `240ms` | Single indicator positioned via `transform: translate3d(0, y, 0)` and height transition; never teleports or cross-fades between rows |
| Panel / Flyout / Popover enter | `cubic-bezier(0.22, 1, 0.36, 1)` | `220ms` | Opacity `0 → 1` + `translate3d(±8px, 0, 0) → 0` (flyout) or `translate3d(0, -8px, 0) → 0` (popover) |
| Submenu in-place height expansion | `cubic-bezier(0.22, 1, 0.36, 1)` | `260ms` | Animated CSS grid row expansion (`0fr → 1fr`) + opacity so the smoked-glass popover grows organically instead of spawning a second box |
| Toggle switch thumb | `cubic-bezier(0.22, 1, 0.36, 1)` | `220ms` | `transform: translateX(16px)` |
| Clear glass / Focus transition | `cubic-bezier(0.22, 1, 0.36, 1)` | `280ms` | Live transition of `backdrop-filter`, background opacity, border luminance, and Focus dimming |
| Card drag lift | `cubic-bezier(0.22, 1, 0.36, 1)` | `180ms` | `scale(1.025) rotate(1deg)` with smoked glass edge shadow; source slot renders as translucent frosted glass placeholder |

### Hover Hygiene & Accessibility
- Hover highlight clears immediately on `pointerleave`, drag start, menu close, and scroll to prevent stuck highlights.
- `@media (prefers-reduced-motion: reduce)` collapses transitions and keyframe animations to `1ms` and removes slide/scale offsets.
- All interactive elements retain full keyboard navigation (Tab, Arrow keys in menus/flyout, Enter/Space, Escape, `⌘K`/`Ctrl+K` for search, `Alt+Arrows` for card/list reordering) and visible `2px` high-contrast `:focus-visible` rings.
- Glass text contrast is enforced to WCAG AA (`>= 4.5:1`) via an adaptive top-to-bottom dark gradient scrim inside the frosted glass layer over bright upper sky regions of the photograph.

---

## 5. Responsive Layout

- **Desktop (`> 760px`)**: Full-bleed nature backdrop fills the viewport; a rounded floating shell frame sits with subtle perimeter framing (revealing a sliver of the alpine photograph along the left/top edges, or full-bleed on smaller viewports) containing a `54px` icon rail + `236px` frosted-glass sidebar on the left and the `#0E0E10` main board workspace on the right.
- **Mobile (`<= 760px`, verified at `390px`)**: Sidebar collapses cleanly to an overlay frosted-glass sheet triggered from the top bar, leaving the full viewport width for the board canvas with zero horizontal page overflow. Smoked-glass popovers and card detail sheets adapt cleanly to narrow viewports.

---

## 6. Explicit Ban List

The following are strictly prohibited across the entire UI:
1. **No purple gradients** (no violet/magenta/indigo decorative gradients anywhere on components or backgrounds).
2. **No emoji icons** (exclusively crisp thin-stroke `lucide-react` icons at `stroke-width: 1.6–1.75`).
3. **No fake live dots** (no decorative green/pulsing "online" or "live" dots).
4. **No made-up numbers or invented stats** (no KPI/stat tiles, sparklines, or fake notification counts; every number displayed comes directly from real API data).
5. **No mono uppercase eyebrow labels** (section headers like `BOARDS` and `PREFERENCES` use clean sans-serif grotesque, never monospace).
6. **No redundant sublabels explaining obvious buttons** (buttons speak for themselves with concise labels).
