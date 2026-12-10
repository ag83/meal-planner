# Design-system restyle — design

Date: 2026-12-09
Source of truth: the **Meal Planner Design System** canvas in Claude Design
(https://claude.ai/artifact/BitTc29X8PTVcJwNgaFa8h — artboards _Overview & colour_,
_Typography_, _Spacing, corners & shadow borders_, _Components_).

## Intent

The user designed a visual language for Meal Planner in Claude Design and wants
the existing app to wear it. Today the renderer uses ad-hoc Tailwind classes
(stone greys, `rounded-lg`, `border`, red-50 alerts) with no shared tokens or
components. The restyle makes the app look like the design system and gives
future screens a component library to build on, so new UI stops being
hand-assembled class strings.

## Goals

- Every current screen — Layout tab bar, `/first-run`, Search, Add, Settings,
  `/recipe/:id`, and `TagCombobox` — uses the design system's colours, type,
  spacing, square corners and shadow-drawn edges.
- The design tokens exist once, as CSS custom properties exposed through
  Tailwind v4 `@theme`, so screens use utilities like `bg-tomato-600`,
  `text-muted`, `shadow-edge` instead of raw hexes.
- A shadcn/ui component layer (`src/renderer/src/components/ui/`) restyled to
  the system, used by the screens wherever an equivalent exists.
- A Cyrillic-capable font, shipped inside the app.

## Non-goals

- No new screens or features. The canvas's example screen (week plan,
  nutrition, shopping list, pantry, meal-type labels, bottom nav) shows the
  visual language only; none of those features are built.
- No behaviour changes to search, ingest, tagging, vault handling or IPC.
  `TagCombobox` keeps its current logic and keyboard behaviour; it is restyled,
  not rewritten on shadcn `Command`/`Popover`.
- No dark theme.

## Anti-goals

- Rounded corners or `border` anywhere in the restyled UI (the system is
  radius 0, edges via `box-shadow`).
- Fetching anything from the network to render the UI (fonts, icons, CSS).
  The CSP (`default-src 'self'`, `style-src 'self' 'unsafe-inline'`) stays as is.
- Breaking existing unit/e2e tests' behavioural assertions, or dropping
  project coverage below 70%.

## Decisions made with the user

1. **Component library: shadcn/ui.** Chosen over React Aria Components (more
   hand-styling up front) and styled kits like Mantine/MUI/Chakra (own styling
   systems that fight Tailwind and the square/shadow look).
2. **Font: Onest** (SIL OFL, designed with Cyrillic), via
   `@fontsource-variable/onest`, bundled by Vite as a local woff2. Replaces the
   canvas's Figtree, which has no Cyrillic. Manrope is the fallback if Onest
   is rejected on sight.
3. **Scope: styles only, applied to current screens.**
4. **Light only; remove the Theme setting.** The Light/Dark/System picker never
   had any `dark:` styles behind it. Remove it end to end: the picker in
   `routes/settings.tsx`, `applyTheme` and `theme` in `useSettingsStore`,
   `theme` in `Settings`/`AppTheme` in `src/shared/types.ts`, the default and
   read/write in `src/main/ipc/settings.ts`, and the tests that cover it
   (`settings.test.tsx`, `stores.test.ts`). Existing config files that still
   hold `theme` must keep loading (the key is simply ignored).

## Approaches considered (component library)

| Option                 | Trade-off                                                                                                                                                                       | Outcome    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| shadcn/ui              | Code copied into the repo, Radix underneath, Tailwind v4-native, themed through CSS vars. Defaults use `border` + radius, so each added component gets its classes edited once. | **Picked** |
| React Aria Components  | Unstyled, best keyboard/a11y (incl. ComboBox/TagGroup); every style hand-written.                                                                                               | Not picked |
| Mantine / MUI / Chakra | Own styling engines, conflict with Tailwind and the look.                                                                                                                       | Ruled out  |

## Design

### Tokens (`src/renderer/src/styles/index.css`)

Carry over the canvas's token sheet (Foundations artboard) verbatim in value:

- Neutrals: salt `#F7F7F7`, white `#FFFFFF`, rice `#EEEEEE`, steel `#DCDCDC`,
  ash `#6B6B6B`, cast-iron `#525252`, pepper `#212121`.
- Ingredient ramps (100/400/600/800): tomato `#FBE6E1/#E86A52/#C8371F/#8E2412`,
  basil `#E3EFDD/#6FA463/#3F7D3A/#2A5426`, saffron
  `#FCF1D6/#F2BE45/#E0A21A/#8A5A00`, aubergine
  `#EFE3EC/#8E5A86/#5B2A55/#3E1B3A`, beetroot
  `#F9E1E7/#E26A82/#B0173F/#7C0F2C`.
- Roles: bg = salt, surface = white, surface-subtle = rice, text = pepper,
  text-muted = cast-iron, text-hint = ash, action = tomato-600,
  action-hover = tomato-800, success = basil-600, warning = saffron-600,
  error = beetroot-600, selected = aubergine-600. Links: tomato-800 text
  (`#A82B16` normal / `#8E2412` hover on the canvas).
- Type scale: display 800 56/64, h1 700 40/48, h2 700 32/40, h3 600 24/32,
  h4 600 20/28, body-lg 400 18/28, body 400 16/24, small 500 14/20,
  overline 700 12/16 +8% caps. Numbers use `tabular-nums`. Sentence case
  everywhere except overlines.
- Space: 4 px base (4, 8, 12, 16, 24, 32, 48, 64) — Tailwind's default
  spacing scale already matches.
- Radius: 0. Set every Tailwind radius token to 0 and shadcn `--radius: 0`.
- Shadow borders: `--edge` `0 0 0 1px rgb(33 33 33/.14)`; `--edge-strong`
  `0 0 0 1px rgb(33 33 33/.55)` (inputs, checkboxes, secondary buttons — 3:1);
  `--divider` `inset 0 -1px 0 rgb(33 33 33/.10)`;
  `--raised` `0 0 0 1px rgb(33 33 33/.12), 0 1px 2px rgb(33 33 33/.10),
0 2px 6px rgb(33 33 33/.06)`; `--floating` `0 0 0 1px rgb(33 33 33/.10),
0 6px 16px rgb(33 33 33/.12)`; `--overlay` `0 0 0 1px rgb(33 33 33/.08),
0 16px 40px rgb(33 33 33/.18)`; `--focus`
  `0 0 0 2px #FFF, 0 0 0 4px tomato-600`; `--selected` `0 0 0 2px
aubergine-600`; `--error-ring` `0 0 0 2px beetroot-600`.

Expose them through Tailwind v4 `@theme` so utilities exist (`bg-tomato-600`,
`text-muted`, `shadow-edge`, `shadow-raised`, …) and map shadcn's variables
(`--primary`, `--background`, `--foreground`, `--muted`, `--destructive`,
`--ring`, `--border`, `--radius`, …) onto the roles. `--font-sans` =
`"Onest Variable", system-ui, sans-serif`.

### Components (shadcn, restyled to the Components artboard)

Add only what current screens use:

- **Button** — variants: `primary` (tomato-600, hover tomato-800),
  `secondary` (white + `--edge-strong`), `link` (tomato-800, underline,
  offset 4), `success` (basil-600), `destructive` (beetroot-600), `icon`
  (44×44, white + `--edge-strong`). Sizes: default 44 px / px-20 / 15 px 700;
  large 52 px / px-28 / 16 px; **sm 32 px / px-12 / 14 px 600** (my call: the
  canvas has no compact size, but the Settings tag library's per-row actions
  — rename, disable, delete, add alias — would make every row very tall at
  44 px). Input gets the matching `sm` (32 px, 14 px). Use `sm` only for
  dense per-row controls in lists; page-level actions stay default.
  Disabled: steel bg, ash text. Focus: `--focus`.
- **Input** — 44 px, white, `--edge-strong`, 16 px; focus `--focus`; invalid
  (`aria-invalid`) `--error-ring` plus a 13 px beetroot message below.
- **Native select** — same box as Input. Keep native `<select>` (existing
  tests drive it with `selectOptions`).
- **Label** — 14/20, 600.
- **Checkbox / Switch** if Settings uses toggles — 20 px square checkbox,
  tomato-600 when checked; switch 48×28 square, basil-600 on.
- **Badge** (tag chips) — 28 px, px-10, 13 px 600, tinted 100-bg/800-text.
- **Card** — white surface, `--raised` for recipe cards, `--edge` for plain
  panels.
- **AlertDialog** — replaces the hand-made delete-confirm modal in
  `routes/detail.tsx`; `--overlay` elevation.
- **Alert** — replaces the `role="alert"` red-50 boxes: beetroot-100 bg,
  beetroot-800 text, square. Keep `role="alert"` / `role="status"`.

Segmented control (AND/OR toggle in Search) and filter chips follow the
canvas: unselected white + `--edge-strong`, selected aubergine-600 bg, white
text, `aria-pressed`.

### Screens

- **Layout** — bar on `--color-surface` with `--divider`; tabs as text links,
  ash/cast-iron at rest, active tab tomato-600 text with a 3 px tomato
  underline (`inset 0 -3px 0`), keeping `aria-current="page"`.
- **Search / recipe cards** — Card with `--raised`, square thumb, h4 title,
  tag badges. Selected tags in `TagCombobox` render as Badges; dropdown uses
  `--floating`.
- **Detail** — h2 title, body-lg for `text` (keep `whitespace-pre-wrap`),
  badges for tags, AlertDialog for delete.
- **Add / Settings / First-run** — Buttons, Inputs, Labels, Alerts as above;
  section panels as Cards with `--edge`.

Tag badge colour by `kind` (builder's proposal, adjustable): ingredient → basil,
dish_type → saffron, cuisine → aubergine, user → tomato.

## Constraints

- Renderer stays free of `fs`/`path`/native modules (shadcn adds only
  `@radix-ui/*`, `class-variance-authority`, `clsx`, `tailwind-merge`,
  `lucide-react` — all renderer-safe).
- Path alias is `@renderer/*`, not `@/`. `components.json` must point
  shadcn's aliases at `@renderer/components`, `@renderer/lib/utils`, etc.
- Icons: lucide-react, rendered with square caps / mitred joins
  (`strokeLinecap="square"`, `strokeLinejoin="miter"`) to match the system.
- Existing class assertions in tests: `detail.test.tsx` checks
  `whitespace-pre-wrap` — keep that class.
- Tests (my call): queries and helpers may change when the markup
  legitimately changes (e.g. Radix AlertDialog hides the page behind it, so
  `confirmDelete` in `detail.test.tsx` must query inside the dialog); what
  each test asserts about behaviour must not change.
- Heading elements keep their current levels (my call): the type scale is
  applied as styling, e.g. the Detail page's `<h1>` takes the h2 style. No
  element or accessibility-tree changes for looks.
- Coverage ≥ 70% project-wide; vendored `components/ui` files count, so
  cover their variants or rely on screen tests that render them.
- Conventional Commits, one logical change per commit (tokens+font, shadcn
  setup, each screen, theme removal as its own `refactor`/`feat!`-free commit).
- Work on `feat/design-system`, branched from `develop` at d7e9d47 (after
  the web-recipes merge).

## Left to the builder

- Exact shadcn CLI vs. hand-copy setup under electron-vite.
- Which Settings controls map to Checkbox/Switch vs. staying as they are.
- Commit granularity within the rules above.
