# Convention: Frontend

## Stack and layout

Versions and dependencies: `frontend/package.json`. Source layout: browse `frontend/src/`. Components in `components/ui/` are shadcn-generated: avoid one-off product styling in them. App-wide primitive standards are allowed; see the shadcn/ui note in the styling section.

## State management

### Server state — TanStack Query

All remote data lives in TanStack Query. Feature hooks in `features/*/hooks.ts` own query keys and fetch functions.

```typescript
// features/goals/hooks.ts
export function useGoals() {
  return useQuery({ queryKey: ['goals'], queryFn: () => api.get('/goals') })
}
```

- No Redux, no Context for server data.

### Mutations that refresh queries — `useInvalidatingMutation`

Mutations that only need to invalidate (and optionally seed) query keys use `useInvalidatingMutation`
(`frontend/src/hooks/use-invalidating-mutation.ts`, options documented there) instead of repeating
`useQueryClient()` and an `onSuccess` full of `invalidateQueries` calls. Leave `awaitRefresh` off unless
the caller needs fresh data when `mutateAsync` resolves. A mutation that invalidates with a predicate or
needs `onMutate` keeps plain `useMutation`.

### Client state — Zustand

Only for auth and app-wide UI state (e.g., demo mode toggle).

```typescript
// stores/auth-store.ts
export const useAuthStore = create<AuthState>((set) => ({
  username: sessionStorage.getItem('picsou_user'),
  isAuthenticated: !!sessionStorage.getItem('picsou_user'),
  login: (username) => { sessionStorage.setItem('picsou_user', username); set(...) },
  logout: () => { sessionStorage.removeItem('picsou_user'); set(...) },
}))
```

Auth cookies are HttpOnly — the Zustand store is the JS-readable signal, persisted in `sessionStorage`.
From a UI action, log out through `useLogout()` (`features/auth/hooks.ts`), never the store's
`logout()`: only the hook revokes the server session and clears the query cache, so `RequireAuth`'s
cached session probe cannot bring back a session the UI shows as logged out.

## Hooks and React Compiler rules

`eslint-plugin-react-hooks` v7 ships the **React Compiler** lint rules (`purity`,
`set-state-in-effect`, `set-state-in-render`, `immutability`, `refs`,
`incompatible-library`) on top of the classic `exhaustive-deps`. `bun run lint` is
expected to be **zero-warning** — these are errors, not suggestions. The canonical
fixes below are already applied across the codebase; match them when you hit a rule.

| Rule | What trips it | Canonical fix |
|------|---------------|---------------|
| `purity` | `Math.random()` / `Date.now()` / `new Date()` read during render | Lazy `useState(() => …)` initializer — runs once at mount, value stays stable. Never `useMemo` for impure once-at-mount values (`useMemo` may re-run). |
| `set-state-in-render` | `setState()` inside a `useMemo`/render body | Compute the value and return it: `const x = useMemo(() => ({…}), deps)`. Drop the paired `useState`/`setState`. |
| `immutability` | Mutating a binding during render (`let total = 0; total += …` in JSX) | `reduce` / `useMemo` that *returns* the derived value. |
| `set-state-in-effect` | Synchronous `setState()` in an effect body — populate/reset-on-open effects | **Key-remount pattern** (below). For a genuine fetch-on-mount that syncs an external system, a *documented* `// eslint-disable-next-line react-hooks/set-state-in-effect` is acceptable (see `ConnectionGuard.tsx`). |
| `incompatible-library` | react-hook-form `watch('x')` | `useWatch({ control, name: 'x' })`. |
| `exhaustive-deps` | TanStack mutation in a dep array — `[health.mutate]` makes the rule demand the whole (unstable) mutation object | Destructure the stable fn into a local: `const { mutate: probeHealth } = useXHealth()`, depend on `probeHealth`. Keep the object binding if you also read `.isPending` in render. |

### Key-remount instead of populate/reset-on-open effects

Modals that used to seed/reset form state via `useEffect(…, [open])` now mount a child
form only while open, keyed so it remounts per edited entity. Initial state comes from
props through **lazy `useState` initializers** — no effect, no `set-state-in-effect`:

```tsx
// Parent: mount the form only while open, remount per entity
{open && entity && <EntityForm key={entity.id} entity={entity} … />}

// Child: seed every field from props via lazy initializers
function EntityForm({ entity }) {
  const [qty, setQty] = useState(() => String(entity.quantity))
  // …handlers do the work; no useEffect
}
```

Applied in `AddTransactionModal`, `EditHoldingModal`, `MonthEndBalanceModal`. Auto-fill
that previously lived in an effect (e.g. ticker → holding name) moves into the change
handler so it stays out of render.

### shadcn `ui/` and `react-refresh/only-export-components`

shadcn components dual-export a component plus its `*Variants` cva object, which trips
`react-refresh/only-export-components`. These files are **vendor-generated** (a future
`shadcn add` overwrites them), so the rule is scoped **off** for `src/components/ui/**`
in `eslint.config.js` rather than hand-edited. Do not add disables inside those files.

## Adding a browser-sidecar provider

Browser-sidecar providers share one set of session hooks and one panel. Adding a provider does not mean
copying hooks. For a standard provider:

1. Add `export const <id>Api = sidecarApi<<Id>SessionStatus, <Id>AuthInitResponse>('/<id>')` in
   `frontend/src/features/sync/api.ts`. `sidecarApi` has no default type parameters. Declare both types
   in `frontend/src/types/api.ts` from `SidecarSessionStatusOf` and `SidecarAuthInitResponse`, as the
   neighbouring providers do. A provider that deviates from the standard contract writes its own API
   object instead.
2. Add a query key to `syncKeys` in `frontend/src/features/sync/keys.ts`.
3. Add an entry to `sidecarProviders` in `frontend/src/features/sync/providers.ts` (copy `amundi`,
   which spreads `loginFlow(amundiApi)`). `cic` adds `reconnect` and a third `initiateAuth`
   argument: copy it only for a provider with the same API.
4. Add the slug to `BANK_CONNECTOR_IDS` and a key to `SIDECAR_PROVIDER_TO_CONNECTOR_ID` in
   `frontend/src/lib/connector-report.ts`. Type-checking fails until both exist.
5. Mount `SidecarSessionPanel` with `translationPrefix="sync.<id>"`. Set the
   `panelFields` entry in `providers.ts` from the backend validators. For example,
   Fortuneo uses `otp: [6, 6]` and Natixis uses `otp: [4, 12]`. Provide the translations
   in all four locales. For a custom challenge, reuse `ConnectorField`, `ConnectorSubmit`
   and `ConnectorSessionActions` from `components/sync/ConnectorControls.tsx` around it.
   Keep the bank's keypad positions and pending challenge in the component.
6. In `components/sync/SyncAllModal.tsx`, add the icon and one unconditional
   `useSidecarRow('<id>', 'Display name')` call. Supply a third argument if the
   account provider differs from the display name. The connector slug is the tab id.
   The hook handles status, polling, retries and batch dispatch.
7. For a new error, check the code allowlist in `lib/connector-report.ts` and the
   message and recovery action in `features/sync/sidecar-errors.ts`. Use
   `useSidecarErrors` and `ConnectorErrorCard` for custom sidecar panels. Test a
   queued import that later fails, recovery and an unexpected response on synthetic data.
   The Sync all batch test checks that each registered provider gets exactly one request.

`SidecarProviderId` is derived from the `sidecarProviders` keys: do not declare a separate ID type.

### Provider panel anatomy

Every provider body (`components/sync/*Panel.tsx`, `pages/sync/*Tab.tsx`) is built from the blocks of
`components/sync/ProviderPanel.tsx`, so the Sync page's provider view, the add-account modal and the
setup wizard show one family. Top to bottom:

- **Status** — `PanelStatus`: a dot (a spinner while syncing) and a word, the facts under it
  (`sync.panel.lastSync`, relative time; masked token or e-mail), and the actions on the right,
  secondary first and primary last (`Disconnect`, then `Sync now`); stacked full width on a phone.
  Shown once connected, or for a state to act on (DEGIRO's reconnect); "not connected" is the
  provider view header's job. Row states in lists use `ConnectionState` (dot + word, never a
  filled badge) with `connectionTone()` from `panel-styles.ts`.
- **Intro** — `PanelIntro`: one or two muted lines on what the provider syncs (the `scope` key).
- **Error** — `PanelError`: destructive banner, `role="alert"`, with its way out (retry, close).
- **Form / step** — `PanelForm` (a card; `bare` inside a dialog): `PanelField` (visible label,
  optional small icon, helper text under the control), inputs `PANEL_INPUT` (36px, 40px on touch),
  one-time codes `PANEL_CODE_INPUT`, then `PanelActions` (primary right, full width on a phone,
  secondary ghost). A second-factor step passes `step={{ icon, title }}`; a step with nothing to type
  (app push, Sécur'Pass) is `PanelWaiting`.
- **Disconnect** — `PanelDisconnect`: destructive button behind a `ConfirmDialog`.
- **File imports** — `FileDropZone` (Finary, Actual Budget, HomeBank), previews in `PanelSection`
  cards (title, count, rows split by hairlines), mapping choices in a `SegmentedControl`
  (`PANEL_SEGMENTED_WRAP` lets long labels wrap on a phone), outcomes in `PanelStat` tiles.

## API client

The app's Axios instance and its 401 auto-refresh interceptor live in `frontend/src/lib/api-client.ts`
(the public setup wizard has its own interceptor-free client in `features/setup/api.ts`); the path
skip rules are the `UNAUTHENTICATED_AUTH_PATH` and `CREDENTIAL_CHECK_AUTH_PATH` constants in that file,
and the 401 branch of the interceptor also skips any response whose error code is `REAUTH_FAILED`.
Unauthenticated `/auth/*` endpoints and `POST /auth/change-password` must never trigger a silent
refresh: a 401 there means refused credentials (or a failed refresh itself), and replaying it would
loop or resend bad credentials.

Demo mode (`VITE_DEMO_MODE=true`): see `frontend/src/demo/index.ts`.

## Routing and code splitting

Routes are declared in `frontend/src/app/routes.tsx`, lazy page components in `frontend/src/app/lazy-pages.tsx`.

- The browser entry point imports `RouterProvider` from `react-router/dom`, which wires in `ReactDOM.flushSync`
  automatically. Use it instead of a custom callback adapter so synchronous router updates preserve the
  callback's return value required by v8.
- Routes outside the app shell (guards, setup wizard) use `<RouteSpinner />`, not `<RouteFallback />`.
  `LoadingSkeleton` is the dashboard's own data-loading placeholder, not a route fallback.
- Error routes sit under `ErrorLayout`, which probes the cookie session like `RequireAuth`, so a Remember Me
  user keeps the shell. On `/error/*` the API client never redirects to another error page, because the
  shell's own queries could fail there and reload the page forever.

## Styling

### Tailwind CSS v4

- Imported via `@import "tailwindcss"` in `index.css`.
- oklch color tokens for both light and dark themes (defined in `:root` and `.dark`).
- Font: **Geist Variable** (`@fontsource-variable/geist`).
- Radius scale from `--radius` base. Cards are `rounded-2xl` (the `Card` primitive), tiles and rows `rounded-xl`, controls `rounded-md`.
- Dark is the default theme ("Coffre Nocturne", see `DESIGN.md`); both themes share the same roles.

### shadcn/ui

Components in `components/ui/` are **generated** — avoid one-off product styling inside them. App-wide primitive standards such as button or tab sizing may live there when the change deliberately applies across the whole application; document those standards in this file.

#### Controls — input, button, menu, and segment sizing

Text inputs, text buttons, tabs, dropdown menus, segmented controls, and pill filters should use the same readable CTA rhythm as the setup wizard:

- Height: `h-10`
- Horizontal padding: `px-8` for normal buttons, `px-4` for inputs/selects, `px-6` for dense segmented controls
- Font size: `text-sm`
- Shape: **follow the shadcn theme radius, all derived from `--radius` in `index.css`.** Interactive text controls are `rounded-md` (buttons, filter chips, tabs/segmented items, menu items); their containers (segmented control, dropdown menu, popover) are `rounded-lg`. Never hardcode `rounded-full`, `rounded-xl`, or `rounded-2xl` on a text control or its container — a pill button next to `rounded-lg` cards reads as a foreign design system. `rounded-full` is reserved for avatars, switches, badges, and status dots; larger radii (`rounded-xl`/`rounded-2xl`/`rounded-4xl`) belong to cards and large surfaces only.

**Exception — compact card controls:** the switch inside a card header (period, view, grouping) is `SegmentedControl` (`components/shared/SegmentedControl.tsx`): 32px segments in a `bg-muted` track, the selected one on `bg-card` with a ring. Use it instead of a row of 40px buttons; `TimeRangeSelector` is built on it. A part-to-whole is drawn with `Breakdown` (`components/shared/Breakdown.tsx`), which lets the user pick stacked bar, donut or treemap and always keeps the legend; indicators use `KpiTile`.

Avoid local `h-6`, `h-7`, `h-8`, `h-9`, `text-xs`, or narrow `px-2` overrides for text controls, and never re-pill a control with a `rounded-full` className that overrides the shadcn `Button`/`Tabs` primitive. OTP slots should follow the same readable `h-10` control rhythm unless a dense, space-constrained surface has a documented reason to shrink them. Reserve smaller sizing for pure icon buttons, badges, dense table data, chart labels, and non-interactive metadata.

On phones (below `sm`), nothing may be wider than the card that holds it; `e2e/mobile-layout.spec.ts` checks the main pages at 360px. A setting row drops its control under its label on a phone (`pages/settings/SettingRow.tsx`), and the compact `SegmentedControl` keeps its natural width. Key such a switch to the card's width with a container query (`@container` + `@xl:` variants), not to the viewport: from 768px the sidebar takes a third of the screen. A card header with toggles or buttons uses `flex-wrap` so they drop under the title. A tab or filter strip that does not fit stays on one row inside `ScrollStrip` (`components/shared/ScrollStrip.tsx`), which fades the edge that hides more items and scrolls the active one (`aria-selected`, `aria-current` or `aria-pressed`) into view. Pass it the live selection as `activeKey` (control the `Tabs` value; a `defaultValue` never changes), and do not strip its built-in `-m-1 p-1`: that is the room the 4px focus ring needs inside the overflow. The strip re-reveals the active item when it changes width, but not after a swipe when only its content grows. Titles wrap (`line-clamp-2`) rather than `truncate` when the name is what the user came to read.

`Label` and `CardDescription` are app-wide readable primitives (`text-sm`). Do not shrink form labels or section descriptions locally unless the element is truly dense metadata rather than an input label.

Color swatches should use a stable visible size and selection ring. Avoid
`scale-*` transforms on selected or hovered swatches because cards and dialogs
often clip overflow, which makes round swatches look cut off.

Code-copy rows and settings navigation rows follow the same readable scale:
their visible value container should be at least `min-h-10`, use `rounded-xl`
and `px-4`, and the associated action button should be full-width on mobile
then at least `min-w-36` on desktop. Avoid local `p-2`, `px-2 py-1.5`, and
`text-xs` on these rows.

Transitions name the animated properties (`layer-guardrails.test.ts` refuses `transition-all`).

#### Focus styling

Keyboard focus is the central `:focus-visible` ring of `index.css`; `layout-guardrails.test.ts`
refuses one-off focus classes outside skip links.

#### Page layout

Top-level app pages should start flush with the main content column, not centered inside `mx-auto` wrappers. Use `PageHeader` so every page title carries the same date surtitle and action alignment as the dashboard. Sub-pages pass `back={{ to: '<logical-parent>' }}` to `PageHeader` (or render `<BackLink to="..." />` directly when mounted inside a parent section layout or standalone auth card) in every state (loading, error, not found) so the Back link stays top-left above the title and separate from right-hand actions. Cross-section callers can pass `{ state: buildBackState(location) }` from `@/lib/back-navigation`; `BackLink` validates `location.state.from` as an internal relative path before overriding the logical parent. Empty pages that are the primary page state should center their `EmptyState` in the remaining viewport height; nested empty states inside cards or modals should stay compact.

No scrollbar is ever drawn: `index.css` hides them all, and `layout-guardrails.test.ts` refuses scrollbar styling, `scrollbar-gutter` and the shadcn `ScrollArea` elsewhere. Scroll with `overflow-*-auto` only. The page scrolls in `AppLayout`'s content column, never the document: content that must sit outside the flow (`absolute`, `sr-only`) stays inside that column, and a hidden `<table>` goes in a `div.sr-only` wrapper because a table ignores the 1px size ([sidebar-navigation.md](../features/sidebar-navigation.md#scrolling)).

#### Color tokens — always semantic, never raw palette

All theme color tokens are defined in the `@theme` block of `frontend/src/index.css`. **Never use raw palette classes** (`text-gray-*`, `bg-gray-*`, etc.) — they bypass the theme tokens and do not adapt to dark mode.

| Intent | Use |
|--------|-----|
| Primary text, every amount | `text-foreground` |
| Muted / secondary text | `text-muted-foreground` |
| Subtle background, tiles inside a card | `bg-muted` |
| Card background | `bg-card` |
| Primary action color, selected tint | `text-primary` / `bg-primary` / `bg-primary/12` |
| Gain / positive movement | `text-gain`, `bg-gain/10` |
| Loss / negative movement, overspent | `text-loss`, `bg-loss/10` |
| Warning (stale, to check, ≥ 80 %) | `text-warning`, `bg-warning/10` |
| Asset class (one fixed colour each) | `bg-class-cash` … `bg-class-other`, or `var(--class-*)` in charts; labels on a fill `text-on-class` |
| Destructive action / error | `text-destructive` |

Gain and loss always come with a sign and an arrow (`components/shared/Delta.tsx`). Raw palette classes (`text-emerald-*`, `bg-red-*`, `text-amber-*`…) are not used anywhere any more: the semantic tokens switch with the theme, so no `dark:` duplicate is needed. Map an account type to its class with `lib/asset-classes.ts`.

### Icons

Use icons from `lucide-react` as direct JSX components (e.g., `<Pencil className="size-4" />`), decorative ones with `aria-hidden`; an icon that carries meaning on its own gets an accessible label, and an icon-only button keeps its `aria-label`. No other icon library: the maxencepzt fork keeps `lucide-react` (see `docs/decisions/2026-11-23-fork-merges-upstream-function-keeps-its-design.md`).

## Internationalization

- Locales and translation files: `docs/features/i18n.md`. Key sets must be identical across files (`frontend/src/i18n/locales-parity.test.ts`).
- Supported languages live in the `SUPPORTED_LOCALES` registry (`frontend/src/i18n/locales.ts`); selectors and `Intl` formatting derive from it — never hardcode language lists in components. Normalize raw tags with `resolveLocale()`.
- All user-visible text must use `useTranslation()` — no hardcoded strings in any language.
- A label followed by a value renders through `t('common.labelColon', { label: t('…') })`, never `{t('…')}:`. French needs a space before the colon.
- Counts use i18next plurals with explicit suffixes (`_one`, `_other`, plus `_many` where the locale has it), and the caller passes `count`. Never use the base key as the singular: when a form is missing, i18next falls back to the base key, so French `count: 1000000` (category `many`) would show the singular. With `_one` and `_other` only, the missing `_many` falls back to `_other`.
- French copy uses "vous", including imperatives ("Saisissez", "Réessayez").
- Date/number formatting via `Intl.*` through the `frontend/src/lib/utils.ts` helpers (`formatDate`…), which resolve the active locale via `getLocale()`.
- **Amounts go through `<CurrencyDisplay>` or `useMoney()` (`frontend/src/hooks/use-money.ts`), never through `Intl` directly.** Privacy mode blanks every amount on screen, so a figure formatted outside that path stays legible during a demo. The raw formatter is private for that reason, and `frontend/src/lib/money-guard.test.ts` fails the build on a hand-built currency format, a `€` in JSX, or an amount-shaped value printed bare. See [`docs/features/privacy-mode.md`](../features/privacy-mode.md).
- Full details: [`docs/features/i18n.md`](../features/i18n.md).

## Types

`frontend/src/types/api.ts` mirrors backend DTO records exactly. When a backend DTO changes, update this file to match.

## Charts

Recharts v3 for all data visualizations. Chart color tokens (`--chart-1` through `--chart-5`) are defined in the Tailwind theme.

Size a new or touched money Y axis with `yAxisWidth(values, money.tick)` (`lib/chart-axis.ts`), passing the same `money.tick` formatter the axis uses, rather than a fixed `width`. A fixed width clips the longer labels, such as "-250.000 €" (German). `AccountsStackedChart` uses it.

A value-over-time chart fits its Y axis to the range on screen (#1165): `fittedYTicks(values)` pads the span by 10% on each side, rounds to nice ticks, and never lets the padding cross zero: a positive series keeps a zero floor once it comes close to it, a negative one a zero ceiling. The axis goes below zero only when a value does. Pass the ticks as `ticks`, their ends as `domain`, and size the axis with `ticksWidth(ticks, format)`, where `format = fittedTickFormatter(ticks, money)` is also the `tickFormatter` (`money-guard.test.ts` accepts it only when bound to `fittedTickFormatter(ticks, money)` in the same file): it is `money.tick` unless adjacent ticks would read the same, then full amounts. `NetWorthChart` and `BalanceHistoryChart` use it. A stacked chart keeps Recharts' zero baseline: its layers are heights, and a cut axis misreports them. `LoanAmortizationChart`, `PropertyValuationChart` and `ProjectionSection` use the fixed `MONEY_AXIS_WIDTH`; `AllocationTrajectory` is a percent axis.

## Form controls

Chart axes spread `AXIS_PROPS` (`lib/chart-axis.ts`: `tickLine={false} axisLine={false} tickMargin={8}`) instead of repeating the three props; `AXIS_PROPS_FLUSH` omits the margin. Keep `XAxis`/`YAxis` as direct children of the chart.

A failed query on a tab renders `ErrorState`, and a destructive error banner goes through `AlertBanner` (`frontend/src/components/shared/ErrorState.tsx`, `frontend/src/components/shared/AlertBanner.tsx`), not hand-rolled markup.

A new native `<select>` goes through `NativeSelect` (`components/shared/NativeSelect.tsx`), which shares `Input`'s 40px height, border and fill. A date field goes through `DateInput`, which displays the user's date format. A range input takes the `range-input` class and sets `--range-fill` to its value's percentage.

## Scripts

The `shadcn` CLI has no make target: run it with `bunx shadcn` from `frontend/`.

Develop, test and format through `make dev`, `make test-frontend`, `make test-e2e` and `make format`
(Prettier), listed in [`CONTRIBUTING.md`](../../CONTRIBUTING.md#commands). Vitest picks up
`src/**/*.{test,spec}.{ts,tsx}`, Playwright `e2e/*.spec.ts`.

Vitest and Playwright both claim the `.spec.ts` extension, so `vitest.config.ts`
scopes `include` to `src/` — otherwise `vitest run` would try to execute the Playwright
e2e specs (which need a browser) and fail. Keep unit tests under `src/`, e2e under `e2e/`.

## Don'ts

- **Never create API functions in components** — all API calls go in `features/*/api.ts`.
- **Never create hooks outside `features/`** — domain hooks live in `features/*/hooks.ts`. Only generic UI hooks (like `use-mobile`) go in `hooks/`.
- **Never use Redux, Context, or global state for server data** — TanStack Query only.
- **Never edit files in `components/ui/`** — these are shadcn/ui generated. Customize via theme tokens or the shadcn CLI. In particular, never inflate a primitive's radius away from the shadcn scale (e.g. `rounded-md`→`rounded-full` on `Button`, `rounded-lg`→`rounded-2xl` on `DropdownMenu`).
- **Never hardcode `rounded-full` / `rounded-xl` / `rounded-2xl` on interactive text controls** (buttons, filter chips, tabs, segmented items, menu items) or use a `rounded-full` className to override a shadcn primitive. Shape follows the `--radius` theme: `rounded-md` for controls, `rounded-lg` for their containers. `rounded-full` is only for avatars, switches, badges, and status dots.
- **Never use icon libraries other than `lucide-react`.**
- **Never hardcode user-visible strings** — always use `useTranslation()`.
- Tailwind only: `style-guardrails.test.ts` refuses CSS modules, CSS-in-JS and constant style objects; `style` is for values computed at render.
- **Never call `Math.random()`/`Date.now()` in render** — lazy `useState(() => …)` initializer (React Compiler `purity`).
- **Never seed/reset form state in a `useEffect(…, [open])`** — use the key-remount + lazy-init pattern (`set-state-in-effect`).
- **Never use RHF `watch('x')`** — use `useWatch({ control, name: 'x' })` (`incompatible-library`).
- **Never silence a React Compiler rule with an undocumented `eslint-disable`** — only `ConnectionGuard`'s fetch-on-mount carries a commented one. `bun run lint` must stay at zero.
