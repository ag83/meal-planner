# Design-System Restyle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restyle every current renderer screen to the Meal Planner Design System (square corners, shadow edges, ingredient palette, Onest), on a small shadcn-style component layer, and remove the dead Theme setting.

**Architecture:** Tokens live once in `src/renderer/src/styles/index.css` as Tailwind v4 `@theme` variables, so screens use utilities (`bg-action`, `text-muted`, `shadow-edge`, `text-h4`). shadcn components are hand-copied into `src/renderer/src/components/ui/` (no `components.json`, no CLI: the repo uses relative imports and an `@renderer` alias the CLI does not understand) and restyled to the canvas. Screens are then restyled one at a time with behaviour untouched.

**Tech Stack:** React 19, Tailwind v4 (`@tailwindcss/vite`), `radix-ui`, `class-variance-authority`, `clsx`, `tailwind-merge` v3, `lucide-react`, `@fontsource-variable/onest`, Vitest + React Testing Library, Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-09-design-system-restyle-design.md` — read it first; token values are listed there and not repeated here unless a task needs a name.

## Global Constraints

- No `rounded*` and no `border*` utilities anywhere under `src/renderer/src` (Task 9 adds a test that enforces it). Edges are `shadow-*`.
- No network for rendering: fonts come from `@fontsource-variable/onest` bundled by Vite; CSP in `src/renderer/index.html` is not edited.
- Imports inside the renderer stay relative (`../components/ui/button`), matching the codebase; no `@/` alias.
- Behaviour, IPC and stores are unchanged except the Theme removal (Task 2).
- Tests may change queries/helpers when markup legitimately changes; behavioural assertions may not.
- Heading elements keep their levels; type scale is styling only.
- Keep `whitespace-pre-wrap` on the Detail text block (`detail.test.tsx` asserts it).
- Coverage ≥ 70% (statements, branches, functions, lines) — `npm run coverage`.
- `npm test -- --run` and `npm run test:e2e` green before the PR; never `--no-verify`.
- Conventional Commits, scope `ui` (Task 2 also touches `ipc`), `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` trailer.
- No comments narrating what; comment why only when non-obvious.
- Icons: `lucide-react` only, always with `strokeLinecap="square" strokeLinejoin="miter"` (spec: square caps and mitred joins match the corners). No Checkbox or Switch is added: no current screen has a checkbox or toggle.

## Token names (used by every task)

Defined in Task 1 under `@theme`; later tasks use only these names.

| Kind                               | Utility names                                                                                                                                                               |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ramps                              | `{tomato,basil,saffron,aubergine,beetroot}-{100,400,600,800}`                                                                                                               |
| Neutrals                           | `salt`, `white`, `rice`, `steel`, `ash`, `cast-iron`, `pepper`                                                                                                              |
| Roles (colour)                     | `bg`, `surface`, `surface-subtle`, `ink`, `muted`, `hint`, `action`, `action-hover`, `link` (#A82B16), `link-hover` (tomato-800), `success`, `warning`, `error`, `selected` |
| Shadows                            | `shadow-edge`, `shadow-edge-strong`, `shadow-divider`, `shadow-raised`, `shadow-floating`, `shadow-overlay`, `shadow-focus`, `shadow-selected`, `shadow-error-ring`         |
| Type (size + line-height + weight) | `text-display`, `text-h1`, `text-h2`, `text-h3`, `text-h4`, `text-body-lg`, `text-body`, `text-small`, `text-overline` (overline also needs `uppercase tracking-[0.08em]`)  |
| Font                               | `--font-sans: "Onest Variable", system-ui, sans-serif`                                                                                                                      |

Text colour role is `ink`, not `text`, so the utility is `text-ink` rather than `text-text`.

## Review Focus

1. **`cn()` silently dropping a custom class** — `tailwind-merge` does not know `text-h4` is a size and `text-muted` a colour, and would drop one of them. Expected: both survive; a later `shadow-raised` replaces an earlier `shadow-edge`. Test in Task 1.
2. **Cyrillic falling back to the system font** — the bundle must ship Onest's Cyrillic subset. Expected: the built CSS has an `@font-face` with a `U+0400` range. Verification in Task 1.
3. **Keyboard focus invisible after `outline-none`** — every interactive ui component must show `shadow-focus` on `focus-visible`. Test in Task 3.
4. **Delete dialog dismissed by Escape or Cancel still deletes, or deletes twice** — expected: nothing is deleted and the dialog closes. Test in Task 6.
5. **Old `config.json` that still holds `theme`** — expected: the vault path still loads and nothing throws. Test in Task 2.

---

### Task 1: Tokens, Onest font and `cn()`

**Files:**

- Modify: `package.json` (deps), `src/renderer/src/styles/index.css`
- Create: `src/renderer/src/lib/utils.ts`
- Test: `src/renderer/src/lib/__tests__/utils.test.ts`

**Interfaces:**

- Produces: `cn(...inputs: ClassValue[]): string` from `lib/utils.ts`; every token utility in the table above.

- [ ] **Step 1: Install deps**

Run: `npm i radix-ui class-variance-authority clsx tailwind-merge lucide-react @fontsource-variable/onest`
Expected: installs without peer errors.

- [ ] **Step 2: Write the failing test** `src/renderer/src/lib/__tests__/utils.test.ts`

```ts
import { describe, expect, it } from 'vitest'
import { cn } from '../utils'

describe('cn', () => {
  it('keeps a type-scale size and a role colour together', () => {
    expect(cn('text-h4', 'text-muted').split(' ').sort()).toEqual(['text-h4', 'text-muted'])
  })
  it('lets a later custom shadow win', () => {
    expect(cn('shadow-edge', 'shadow-raised')).toBe('shadow-raised')
  })
  it('lets a later type size win', () => {
    expect(cn('text-body', 'text-small')).toBe('text-small')
  })
  it('lets a later role colour win', () => {
    expect(cn('bg-surface', 'bg-action')).toBe('bg-action')
  })
})
```

- [ ] **Step 3: Run it — `npx vitest run src/renderer/src/lib` — expect FAIL (module not found).**

- [ ] **Step 4: Implement `cn` in `lib/utils.ts`**

`twMerge` built with `extendTailwindMerge({ extend: { theme: { text: [<the 9 type names>], shadow: [<the 9 shadow names>], color: [<every ramp, neutral and role name>] } } })`, wrapped as `cn = (...inputs) => merge(clsx(inputs))`.

- [ ] **Step 5: Run it — expect PASS.**

- [ ] **Step 6: Write `index.css`**

`@import "tailwindcss";` then `@import "@fontsource-variable/onest";`, then one `@theme` block with every token from the spec, named as in the table (`--color-tomato-600`, `--color-ink`, `--shadow-edge`, `--text-h4` with `--text-h4--line-height` and `--text-h4--font-weight`, `--font-sans`). Set `--radius-*: initial;` so no radius scale exists. In `@layer base`: `body` gets `bg-bg text-ink font-sans text-body antialiased`; `a` gets `text-link hover:text-link-hover`; numerals in `.tabular` use `font-variant-numeric: tabular-nums`.

- [ ] **Step 7: Verify the build ships tokens and Cyrillic**

Run: `npm run build` then `grep -l "U+0400" out/renderer/assets/*.css && grep -c "tomato-600" out/renderer/assets/*.css && ls out/renderer/assets/*.woff2`
Expected: one CSS file matches `U+0400`, a non-zero tomato count, at least one `onest-*.woff2`.

- [ ] **Step 8: Commit** — `feat(ui): add design tokens, Onest font and cn helper`

---

### Task 2: Remove the Theme setting

The settings IPC exists only for `theme`, so it goes entirely; `vault:openFolder` moves to the vault handlers.

**Files:**

- Delete: `src/main/ipc/settings.ts`, `src/renderer/src/stores/useSettingsStore.ts`
- Modify: `src/main/ipc/vault.ts` (gain `vault:openFolder`), `src/main/index.ts` (remove the `registerSettingsHandlers` call), `src/shared/types.ts` (drop `AppTheme`, `Settings`, `AppConfig.theme`), `src/shared/api.d.ts`, `src/preload/index.ts`, `src/renderer/src/lib/ipc.ts` (drop `settings`), `src/renderer/src/routes/settings.tsx` (drop the Preferences section, `useSettingsStore`, `handleThemeChange`)
- Test: `src/main/ipc/__tests__/settings-vault.handlers.test.ts` (rename to `vault.handlers.test.ts` if it only covers vault now), `src/renderer/src/__tests__/settings.test.tsx`, `src/renderer/src/__tests__/stores.test.ts`, `src/main/vault/__tests__/manager.test.ts`

**Interfaces:**

- Produces: `window.api` without `settings`; `vault:openFolder` registered by `registerVaultHandlers()`.

- [ ] **Step 1: Write the failing test** in the vault manager tests: a `config.json` of `{ "vaultPath": <temp vault>, "theme": "dark" }` opens that vault on load (Review Focus 5). Also move the existing `vault:openFolder` test so it runs with only `registerVaultHandlers()` registered.
- [ ] **Step 2: Run — the openFolder test FAILS (no handler); the stale-config test may already pass, which is fine (it pins the behaviour).**
- [ ] **Step 3: Move the handler, delete the settings IPC, store, types and UI section listed above.** Delete the theme tests (`'changes the theme'`, `'applies explicit themes on update'`, `'defaults to the system theme…'`, `'ignores invalid patches…'`) and the `useSettingsStore` resets in test setup.
- [ ] **Step 4: Run `npm run typecheck && npm test -- --run` — expect PASS, and `grep -rn "theme\|useSettingsStore\|settings:get" src` finds nothing.**
- [ ] **Step 5: Commit** — `refactor(ipc): remove the unused theme setting` (body: the picker never had dark styles behind it; the design system is light-only).

---

### Task 3: ui components

**Files:**

- Create in `src/renderer/src/components/ui/`: `button.tsx`, `input.tsx`, `native-select.tsx`, `label.tsx`, `badge.tsx`, `card.tsx`, `alert.tsx`, `alert-dialog.tsx`
- Test: `src/renderer/src/components/ui/__tests__/ui.test.tsx` (`// @vitest-environment jsdom`)

**Interfaces:**

- Consumes: `cn` (Task 1).
- Produces:
  - `Button` + `buttonVariants`: `variant: 'primary' | 'secondary' | 'link' | 'success' | 'destructive' | 'ghost'`, `size: 'default' | 'lg' | 'sm' | 'icon'`; defaults `primary`/`default`; `asChild?: boolean` (Radix `Slot`, for router `Link`).
  - `Input` (`size?: 'default' | 'sm'`), `NativeSelect` (`size?: 'default' | 'sm'`, renders a real `<select>`), `Label`.
  - `Badge`: `tone: 'basil' | 'saffron' | 'aubergine' | 'tomato' | 'beetroot' | 'neutral'`; and `tagKindTone: Record<TagKind, BadgeTone>` = ingredient→basil, dish_type→saffron, cuisine→aubergine, user→tomato.
  - `Card`, `CardHeader`, `CardTitle`, `CardContent` with `elevation?: 'edge' | 'raised'` (default `edge`).
  - `Alert` (`variant: 'error' | 'info'`; caller passes `role`).
  - `AlertDialog`, `AlertDialogContent`, `AlertDialogTitle`, `AlertDialogDescription`, `AlertDialogCancel`, `AlertDialogAction` — Radix `AlertDialog` from `radix-ui`, content `bg-surface shadow-overlay`, scrim `bg-pepper/40`.

Sizes/colours are in the spec's Components section: default 44 px / `px-5` / 15 px bold; `lg` 52 px / `px-7` / 16 px; `sm` 32 px / `px-3` / 14 px semibold; `icon` 44×44. `secondary` and `icon` = `bg-surface shadow-edge-strong`; disabled = `bg-steel text-ash`; `ghost` = transparent, `text-muted hover:bg-surface-subtle` (for tabs-like and low-emphasis actions). Inputs `shadow-edge-strong`, `aria-invalid:shadow-error-ring`. Badge 28 px, `px-2.5`, 13 px semibold, `{tone}-100` bg / `{tone}-800` text, `max-w-full truncate`.

- [ ] **Step 1: Write the failing tests**

```tsx
it.each(['primary', 'secondary', 'link', 'success', 'destructive', 'ghost'] as const)(
  '%s button shows a focus ring and drops outline',
  (variant) => {
    render(<Button variant={variant}>Go</Button>)
    const cls = screen.getByRole('button', { name: 'Go' }).className
    expect(cls).toContain('focus-visible:shadow-focus')
    expect(cls).toContain('outline-none')
  }
)
it('Input and NativeSelect show a focus ring', () => {
  /* same two asserts on textbox and combobox */
})
it('Input marks invalid with the error ring', () => {
  render(<Input aria-invalid="true" aria-label="n" />)
  expect(screen.getByLabelText('n').className).toContain('aria-invalid:shadow-error-ring')
})
it('maps tag kinds to tones', () => {
  expect(tagKindTone).toEqual({
    ingredient: 'basil',
    dish_type: 'saffron',
    cuisine: 'aubergine',
    user: 'tomato'
  })
})
it('Button asChild renders the child element', () => {
  render(
    <Button asChild>
      <a href="#x">Link</a>
    </Button>
  )
  expect(screen.getByRole('link', { name: 'Link' }).className).toContain('bg-action')
})
it('AlertDialog opens as an alertdialog and Cancel closes it', async () => {
  /* controlled open=true, onOpenChange spy called with false on Cancel */
})
```

- [ ] **Step 2: Run `npx vitest run src/renderer/src/components/ui` — expect FAIL.**
- [ ] **Step 3: Implement the eight files** from shadcn's current Tailwind v4 sources, swapping `@/lib/utils` for `../../lib/utils`, removing every `rounded*`/`border*`/`ring*` class, and applying the variants above.
- [ ] **Step 4: Run — expect PASS. Run `npm run typecheck:web` — expect clean.**
- [ ] **Step 5: Commit** — `feat(ui): add design-system ui components`

---

### Task 4: Layout and first-run

**Files:** Modify `src/renderer/src/routes/layout.tsx`, `src/renderer/src/routes/first-run.tsx`. Test: `layout.test.tsx`, `app.test.tsx` (existing).

**Interfaces:** Consumes `Button` (Task 3).

- [ ] **Step 1: Add to `layout.test.tsx`:** the active tab link has `aria-current="page"` and class `shadow-[inset_0_-3px_0_var(--color-action)]` or the named utility you define for it; inactive tabs lack it. Run — FAIL.
- [ ] **Step 2: Restyle.** Shell `bg-bg`; header `h-12 bg-surface shadow-divider`; tabs `text-small text-muted`, active `aria-[current=page]:text-action` with the 3 px inset underline. First-run: centred `Card` (`elevation="raised"`), `text-h3` heading styling on the existing element, primary `Button size="lg"`, error as `Alert`.
- [ ] **Step 3: Run `npx vitest run src/renderer/src/__tests__/{layout,app}.test.tsx` — PASS.**
- [ ] **Step 4: Commit** — `feat(ui): restyle the tab bar and first-run screen`

---

### Task 5: Search and TagCombobox

**Files:** Modify `src/renderer/src/routes/search.tsx`, `src/renderer/src/components/TagCombobox.tsx`. Test: `search.test.tsx`, `TagCombobox.test.tsx`.

**Interfaces:** Consumes `Badge`, `tagKindTone`, `Card`, `Input`, `Button`. `TagCombobox` drops its own `KIND_COLOR` in favour of `tagKindTone`; keeps `KIND_LABEL`.

- [ ] **Step 1: Add tests:** in `search.test.tsx`, after picking two tags the AND button has `aria-pressed="true"` and OR `"false"`; clicking OR flips them. In `TagCombobox.test.tsx`, a suggestion's kind label renders inside an element with class `bg-basil-100` for an ingredient. Run — FAIL.
- [ ] **Step 2: Restyle.** AND/OR become a segmented pair of `<button aria-pressed>`: selected `bg-selected text-white`, unselected `bg-surface text-ink`, group `shadow-edge-strong`. Selected tag pills = `Badge` by kind with an icon-only remove button (`aria-label` kept as today). Recipe cards = `Card elevation="raised"`, square thumb, title `text-h4 line-clamp-2`. Combobox input = `Input`; dropdown `bg-surface shadow-floating`, active option `bg-surface-subtle`. No logic changes.
- [ ] **Step 3: Run the two test files — PASS.**
- [ ] **Step 4: Commit** — `feat(ui): restyle search and the tag combobox`

---

### Task 6: Detail and the delete dialog

**Files:** Modify `src/renderer/src/routes/detail.tsx`. Test: `detail.test.tsx`.

**Interfaces:** Consumes `AlertDialog*`, `Badge`, `tagKindTone`, `Button`, `Alert`.

- [ ] **Step 1: Update the helper and add tests**

```ts
const confirmDelete = async (): Promise<void> => {
  await click('Delete')
  const dialog = await screen.findByRole('alertdialog')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
}

it('closes the delete dialog on Escape without deleting', async () => {
  /* render recipe r1 */
  await click('Delete')
  await screen.findByRole('alertdialog')
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  expect(api.recipes.delete).not.toHaveBeenCalled()
})

it('closes the delete dialog on Cancel without deleting', async () => {
  /* same via Cancel button */
})
```

Run — the new tests FAIL (no `alertdialog` role).

- [ ] **Step 2: Replace the hand-made modal with `AlertDialog`** controlled by the existing `deleteConfirm` state (`open={deleteConfirm}`, `onOpenChange={setDeleteConfirm}`); description text unchanged; action `variant="destructive"`, label `Deleting…` while `deleting`, disabled then. The action must not auto-close before `handleDelete` resolves: call `event.preventDefault()` in its `onClick` and close via state. Restyle the rest: title styled `text-h2` on the existing `<h1>`, text block `text-body-lg whitespace-pre-wrap`, tag chips `Badge`, errors `Alert role="alert"`, "Open original" `Button variant="link"`.
- [ ] **Step 3: Run `npx vitest run src/renderer/src/__tests__/detail.test.tsx` — PASS.**
- [ ] **Step 4: Commit** — `feat(ui): restyle the recipe view and use an alert dialog for delete`

---

### Task 7: Add

**Files:** Modify `src/renderer/src/routes/add.tsx`. Test: `add.test.tsx`.

**Interfaces:** Consumes `Button`, `Input`, `Label`, `Card`, `Alert`.

- [ ] **Step 1: Add a test:** the URL input is labelled (findable with `getByLabelText`) and, after a failed add, the error is a `role="alert"` element. Run — FAIL if the input has no `<Label>` today; otherwise it pins behaviour.
- [ ] **Step 2: Restyle.** Sections as `Card`; "Add files" / "Add folder" `secondary`, "Add from URL" `primary`; URL field `Input` + `Label`; progress list rows `shadow-divider`, status text `text-small text-muted`, `role="status"` kept; error `Alert`.
- [ ] **Step 3: Run `add.test.tsx` — PASS.**
- [ ] **Step 4: Commit** — `feat(ui): restyle the add screen`

---

### Task 8: Settings

**Files:** Modify `src/renderer/src/routes/settings.tsx`. Test: `settings.test.tsx`.

**Interfaces:** Consumes `Button` (`sm` for per-row tag actions), `Input` (`sm` for inline rename/alias), `NativeSelect`, `Label`, `Card`, `Badge`, `tagKindTone`, `Alert`.

- [ ] **Step 1: Add a test:** the kind filter's selected option has `aria-pressed="true"` (or the select's value, whichever control it is today) and the tag rows still expose rename/disable/delete by accessible name. Run — confirm it pins current behaviour.
- [ ] **Step 2: Restyle.** Section headings `text-overline uppercase tracking-[0.08em] text-muted`; panels `Card`; tag rows `shadow-divider`, kind as `Badge`; per-row actions `Button size="sm" variant="ghost"` (delete `destructive`); new-tag form `Input`/`NativeSelect` default size + `primary` Button; "Switch vault…" keeps its `disabled` while adding; retag result as `Alert variant="info" role="status"`.
- [ ] **Step 3: Run `settings.test.tsx` — PASS.**
- [ ] **Step 4: Commit** — `feat(ui): restyle settings and the tag library`

---

### Task 9: Guard and final verification

**Files:** Create `src/renderer/src/__tests__/design-rules.test.ts`.

- [ ] **Step 1: Write the test** — read every `.tsx` under `src/renderer/src` except `__tests__`, and assert no match for `/(?<![\w-])(rounded|border)(-[\w./[\]-]+)?(?![\w-])/` inside `className` strings or `cva`/`cn` arguments; the failure message names file and match.
- [ ] **Step 2: Run it — PASS (fix any leftover class it finds, in the screen's own commit style).**
- [ ] **Step 3: Run `npm run lint && npm run typecheck && npm test -- --run && npm run coverage` — all green, coverage ≥ 70% on all four metrics.**
- [ ] **Step 4: Run `npm run test:e2e` — PASS.**
- [ ] **Step 5: Screenshot each screen** (first-run, Search with tags picked, Detail with delete dialog open, Add, Settings) with the `run` skill against a temp vault and temp `userData`, never the real ones; save to the scratchpad and show the user.
- [ ] **Step 6: Commit** — `test(ui): forbid rounded corners and borders in the renderer`
