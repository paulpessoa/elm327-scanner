**English** | [Português](design-system.pt-BR.md)

# Design system

The UI is hand-written CSS in [`app.css`](../app.css) plus Canvas 2D drawing in [`js/gauges.js`](../js/gauges.js). There is no component library or CSS framework. The look is a dark "car dashboard / LCD" theme: slate-blue panels, amber readouts and traffic-light status colors, built to be read at a glance on a phone in a car mount.

## Color tokens

Defined as CSS custom properties in `:root` (`app.css`). The Canvas renderer mirrors them in the `C` object in `gauges.js`.

| Token | Hex | Usage |
|---|---|---|
| `--bg` | `#0f151c` | Page and top bar background. Also the manifest `theme_color` / `background_color`. |
| `--panel` | `#1b2430` | Blocks, list rows, sheets and dialogs (`.tile`, `.mon`, `.dtc`). |
| `--raise` | `#243140` | Secondary button, block inside a sheet, AI answer. |
| `--panel2` | `#0b1016` | Wells: fields, gauges, simple mode cluster, bottom bar. Same as `C.face` on canvas. |
| `--line` | `#34465a` | Dividers only (below 3:1 as an outline). |
| `--edge` | `#6b7f94` | Outline of fields and secondary buttons. |
| `--text` | `#e9e6de` | Main text (warm white). |
| `--soft` | `#cfd6de` | Explanatory text. |
| `--muted` | `#93a1b1` | Secondary text, labels, inactive nav items. |
| `--lcd` | `#ffb000` | Brand amber, only for live readings, primary action, active item, focus and code. |
| `--on-amber` | `#1b1300` | Text on amber. |
| `--ok` | `#4cc38a` | Normal state, connected dot, "Tudo certo". |
| `--warn` | `#f0b429` | Attention state, warning banner border, connecting dot. |
| `--bad` | `#ef5350` | Problem state, alerts, status dots and fills, danger button border, disconnected dot. |
| `--bad-text` | `#ff7572` | Red used for text: DTC codes (`.dtc b`), danger button label, `.c-bad`, level pills and the pin number. Lighter than `--bad`, which does not reach 4.5:1 contrast on the panels (see the comment in `app.css`). In print it is `#b3261e`. |
| `--blue` | `#5aa9e6` | Links (`button.link`), speed line in replay, J1850 pins. |
| `--gray` | `#7d8b99` | Unsupported values (`.tile.na`), ground pins. |

Other fixed colors used in the CSS and canvas:

| Value | Usage |
|---|---|
| `#06210f`, `#2a1d00`, `#2a0605` | Icon inside the ok / warn / bad status circles (`.s-ok .sicon` etc.). |
| `#3a2a12` | Warning banner background. |
| `#05080b` | Lambda oscilloscope background (`.lamwrap`). |
| `#16202b` | Secondary gauge face (`C.face2`). |
| `rgba(147,161,177,.14)` | Chart grid lines (`C.grid`). |
| Translucent ok / warn / bad (`.13` to `.2` alpha) | Backgrounds of `.lvl-*` pills and `.healthbar`. |

**Widget accent palette** (`ACCENTS` in `js/config.js`, user-selectable per dashboard widget): amber `#ffb000`, green `#4cc38a`, blue `#5aa9e6`, cyan `#3dd6d0`, purple `#b48cf2`, red `#ef5350`, white `#e9e6de`.

## Typography

| Role | Font | Notes |
|---|---|---|
| UI and canvas | **Chakra Petch** 400 / 500 / 600 / 700 (Google Fonts), fallback `system-ui, sans-serif` | Squared, technical face that fits the instrument-panel look. Canvas uses the same stack (`FONT` in `gauges.js`). |
| Codes and raw data | `ui-monospace, Menlo, Consolas, monospace` | `code`, DTC codes (`.dtc b`), log. |
| "i" info buttons | `italic 700 Georgia, serif` | Classic "information" glyph on `.winfo`, `.tinfo`, `.sinfo`. |

Scale (rem, relative to the browser default):

| Element | Size |
|---|---|
| Battery voltage readout `.volt` | `clamp(3.5rem, 20vw, 6rem)`, amber with glow |
| Simple-mode value `.scard b` | 2.75rem |
| Live tile value `.tile b` | 1.7rem, amber |
| Status title `.sstatus b` | 1.75rem |
| Fault code `.dtc b` | 2.25rem, monospace |
| Sub-screen and sheet title | 1.5rem |
| Section title `h2` | 1.25rem, no border |
| `h3` | 1.0625rem in `--text` |
| Body / `.small` | 1.0625rem / 0.9375rem |
| Smallest label (bottom nav, `.tile small`) | 0.8125rem |

Numbers use `font-variant-numeric: tabular-nums` everywhere values change live, so digits do not jump. Line height is 1.5 for paragraphs.

## Spacing, radius and elevation

- **Layout width:** `main` and the top bar are capped at `1080px`; paragraphs at 68ch.
- **Layout tokens:** `--top` (76 px) reserves the height of the fixed top bar and `--bnav` (62 px) the height of the bottom nav. The `html` scroll padding uses both, and the `body` bottom padding uses `--bnav`, so focus and anchors do not hide behind either bar. On short landscape screens they drop to 52 px and 46 px.
- **Spacing rhythm:** 8, 12, 16, 24 and 32 px. Buttons are at least 48 px (52 px for the main action on a screen), chips 44 px.
- **Grids:** tiles `repeat(auto-fill, minmax(150px, 1fr))`; tools `minmax(230px, 1fr)`; dashboard grid driven by `--cols` (default 2) and `--row` (default 80px) with `grid-auto-flow: row dense`.
- **Radius scale:** `--r-ctl` 12 px (controls), `--r-card` 16 px (blocks), `--r-hero` 20 px (cluster and sheets), 999 px / 50% (chips, pills, dots).
- **Elevation:** surfaces separated by color and 1 px borders. Shadow (`--lift`) only on sheets and dialogs. Glow is a signal: connected dot, live number (`--glow`) and the pulsing red (`@keyframes wpulse`) on a widget in alert.
- **Motion:** `--t-fast` 120 ms for touch, `--t-base` 200 ms for sheets and state.

## Breakpoints and modes

| Condition | Behavior |
|---|---|
| Default (mobile first) | Single column, sticky header, fixed bottom nav (`--bnav: 62px`) and top bar (`--top: 76px`), safe-area insets respected. |
| `max-width: 420px` | 4-column stat rows and segmented controls fall back to 2 columns. |
| `orientation: landscape and max-height: 520px` | "Car mount" mode: lower bars (`--bnav: 46px`, `--top: 52px`), smaller icon buttons, nav items become icon + label in a row, more height for the dashboard. |
| `@media print` | Light palette override (white background, dark text, darker amber `#7a5200`), hides chrome and prints only the inspection report. |
| Full screen | Dashboard and lambda oscilloscope support the Fullscreen API (`.lamwrap:fullscreen`). |

**Dark mode:** the app is dark only (`color-scheme: dark` in `:root`); there is no light theme toggle. Print is the only light rendering.

## Iconography

- Inline SVG, 24x24 viewBox, stroke only (`fill: none; stroke: currentColor; stroke-width: 1.8; round caps and joins`), rendered at 22 px (20 px in landscape). Used in the bottom nav (gauge, route, warning triangle, wrench, sliders) and the share button.
- Unicode glyphs for small affordances: `‹` back, `▾` car switcher, `＋` add to dashboard, `✓` added.
- Icon-only buttons (edit and full screen) swap the drawing with the `on` class and carry an `aria-label`. A few emoji in content text, such as a pin on the GPS button, not as UI icons.
- App icon: `icon.svg` plus 192/512 PNG and a maskable 512.

## Core components

| Component | Class / element | Variants and states |
|---|---|---|
| Button | `button` | default (panel), `.primary` (amber fill), `.danger` (red outline), `.mini`, `.link` (text link), `:disabled` at 40% opacity |
| Icon button | `.ibtn` | 44x44 touch target (38 in landscape) |
| Chip / tab | `.chip` | `[aria-selected=true]` or `[aria-pressed=true]` amber fill, `.add` dashed |
| Segmented control | `.seg button` | `[aria-pressed=true]` amber border and inset ring |
| Color swatch | `.swatches button` | round 36 px, selected gets a double ring |
| Status dot | `.dot` | red (default), `.busy` amber, `.on` green with glow |
| Banner | `.banner` | amber-bordered warning for browser/environment problems; hidden when empty |
| Health bar | `.healthbar` | `.warn`, `.bad` translucent backgrounds |
| Status card | `.sstatus` + `.sicon` | `.s-ok`, `.s-warn`, `.s-bad` (border and filled circle icon) |
| Simple card | `.scards` / `.scard` | one block with dividers (the "cluster"); big number + unit, `.lvl` pill, "i" button; warn and bad tint the cell |
| Level pill | `.lvl` | `.lvl-ok`, `.lvl-warn`, `.lvl-bad`, `.lvl-info`, `.lvl-na` |
| Live tile | `.tile` | `.na` (gray, unsupported), `.txt` (text value), info and add buttons |
| Dashboard widget | `.wg` + canvas | 6 types from `WTYPES`: `dial` (needle), `arc`, `digital`, `hbar`, `vbar`, `graph`; options for color, size (w x h), peak marker, min/avg/max, history window; `.alerting` pulse |
| Fault row | `.dtc` | large red code, plain-language text (`.dtc-main`), type (`.dtc-type`), search link |
| Monitor row | `.mon` | label + `ok` / `warn` value |
| Diagnosis line | `.dg` | left border colored by level |
| Dialog / bottom sheet | `dialog`, `dialog.sheet` | centered dialog or bottom sheet (`max-height: 85dvh`), closes on backdrop tap |
| Bottom nav | `.bnav` | `[aria-current=page]` amber with top indicator bar, `.badge` red dot (new faults) |
| Sub-screen header | `.subhead` | back button `‹` + title, injected for screens with `data-parent` |
| Row list | `.rows` + `button` | 58 px rows with a title, a `--muted` `small` subtitle and `›`; each row opens a subscreen (`data-go`). Used in Settings, Trips and My account |
| Trip row | `details.run` | expandable summary with stats list |
| First-run guide | `.driver-popover.guide` (driver.js) | `--panel` with a `--line` border, 44 px buttons, amber "Próximo"; no animation under `prefers-reduced-motion` |
| Replay controls | `.rpbar`, `.rpline`, `.rpmap` | play button, range slider with amber accent, canvas timeline and track |

## Accessibility notes

- `lang="pt-BR"` on the document; a visually hidden `h1` (`.sr`) names the app.
- Visible focus: `:focus-visible` draws a 3 px amber outline with 2 px offset on buttons, inputs, selects and widgets.
- Live regions: status texts that change while reading (`sStatus`, `dashInfo`, `liveInfo`, `inspStep`, `fichaStep`, GPS and motion messages) use `aria-live="polite"`; banners and the alert bar use `role="alert"`.
- State is exposed with ARIA, not only color: `aria-current="page"` on the active nav item, `aria-pressed` on toggles and chips, `aria-label` on icon-only buttons (share, info "i", add to dashboard, back).
- Status always pairs color with text ("Tudo certo", "Atenção", "Procure um mecânico", "pronto" / "incompleto"), and the status circles also show a symbol.
- Touch targets: primary icon buttons are 44 px; the small "i" buttons extend their hit area with a `::after` inset of -9 px.
- Dialogs use native `<dialog>` with `aria-labelledby`.
- `prefers-reduced-motion: reduce` stops the alert pulse (`.alertbar`, `.wg.alerting`) and the transitions of the lambda and catalyst bars (`.lbar`, `.catbar`). The alert keeps its static red outline and glow, so the state stays visible. Canvas drawing is not changed by this rule.
- Not found in the code: a light or high-contrast theme. Print has its own light palette.

## Voice and tone

From `CONTRIBUTING.md` and the UI copy: Brazilian Portuguese, short and plain, written **for people who are not mechanics**. Explain what a value means and what to do ("Procure um mecânico", "Fique de olho na temperatura"), never claim certainty the data does not support (the inspection calls its findings "indícios", not proof), and keep safety caveats explicit (clearing codes asks for confirmation and explains the consequences). Code comments are also in Portuguese and explain the *why*.
