# Feature: Navigation (sidebar, top bar, mobile bar)

> Last updated: 2026-12-13

## Context

Navigation adapts to screen size: a sidebar plus a top bar on desktop (≥ 768px), a floating bottom bar on mobile. Since the "Coffre Nocturne" redesign (ADR `2026-11-03-coffre-nocturne-dark-first-redesign.md`) the sidebar has eight destinations in compact rows, the top bar carries the search, the Me/Household scope, the sync status, the privacy eye and the Sync button on every page, and the mobile bar has five labelled entries.

## How it works

### Destinations: `sidebar-nav-items.ts`

One registry for both bars: `NAV_ITEMS` (Overview `/`, Accounts, Investments, Passive income, Budget, Property & loans, Goals, Analysis), `FAMILY_NAV_ITEM`, `SYNC_NAV_ITEM`, `CLASSIC_SETTINGS_NAV_ITEM`, and `isNavActive(pathname, path)` (the root matches only itself, others match themselves and their sub-paths). The search palette lists the same entries.

### Desktop sidebar: `AppSidebar` (`hidden md:flex`)

A full-height 232px column (`bg-sidebar`, hairline right border): the horizontal logo, then one 40px row per destination (icon + label; the active row is `bg-primary/12` with a blue icon and `aria-current="page"`). Two styles remain (Settings → sidebar style):
- **current** (default): Sync and Settings rows, then the profile row, pinned to the bottom. The profile menu opens above (`side="top"`).
- **classic**: Settings is the last route and the profile row sits right under the list; its menu opens below (`side="bottom"`) and starts with the member's name.

The profile dropdown keeps the admin profile switcher (`useFamilyMembers({ enabled: canSwitchProfile })`, admins only, never in demo), Sync (`/sync`, `aria-current` on that route), Administration (admins) and Sign out (`AccountMenuFooterItems`).

The admin switcher is backed by `profile-store.activeMemberId`. Selecting a managed profile calls `setActiveMember(member.id)` and invalidates TanStack Query so the current page refetches under the new `?memberId=` scope. Selecting the admin's own account clears the override with `setActiveMember(null)`.

The switcher loads family members through `useFamilyMembers({ enabled: canSwitchProfile })`, where `canSwitchProfile = !demoMode && user?.role === 'ADMIN'`. It must stay disabled for non-admin and demo sessions because `/family/members` is admin-only and a regular member would otherwise be redirected to the global 403 page.

`SidebarStylePromptModal` still asks once which style to use; its miniatures sketch single-line rows and the two profile-row placements.

The other permanent entry point is **Settings → Sync** (#910), on desktop and mobile alike: a link card to `/sync` (with a back state, so its Back link returns to the tab), a Sync all card and, for admins, the daily sync times. The dashboard `SyncAllModal` also links to `/sync?tab=…` for providers whose flow lives in the dedicated tab: a provider that needs re-authentication, Revolut, and Finary. Those links are contextual.

### Top bar: `AppTopBar`

- **Logo** (mobile only): the horizontal wordmark at 24px, as in the sidebar (the square mark shrank it to an unreadable 28px box).
- **Search field** (desktop) / search icon (mobile): opens the search palette (see `search-palette.md`). The field shows the platform shortcut, ⌘ K on Apple platforms and Ctrl K elsewhere (`lib/platform.ts`).
- **Me / Household**: two links, `/` and `/family`; Household is current on the family view.
- **Sync status** (≥ 1024px): time since the latest automatic sync, or "sync needs attention" when a bank connection failed.
- **Privacy eye** (`PrivacyToggle`): blanks every amount (see `privacy-mode.md`). It moved here from the sidebar.
- **Sync**: opens `SyncAllModal`, now reachable from every page. `AppLayout` mounts the modal only while it is open, because it reads the status of every connector.

### Mobile bar: `MobileBottomNav` (`md:hidden`)

A floating bar (`fixed bottom-4 inset-x-4`) with five entries of at least 44px, icon over label: Overview, Accounts, Invest (`nav.investShort`), Budget, and **More**, which opens a bottom sheet with Passive income, Property & loans, Goals, Analysis, Family, Sync and Settings. More is marked current when the page is one of those.

`AppLayout` still reserves `pb-[calc(5rem+env(safe-area-inset-bottom))]` on `<main>`; `frontend/e2e/mobile-layout.spec.ts` checks the content clears the bar, including with a 34px safe area.

### First visit to a page

The dashboard and Budget routes share their JavaScript loaders with the sidebar, mobile bar
and Budget tabs. Hover, focus or touch can prepare a page without mounting it or querying
financial data. Save-Data skips these preloads. The dashboard keeps its existing boot preload.
Other top-level routes keep their normal React.lazy transitions.

`app/preloadable.tsx` shares one import per page. A prepared page renders on its first commit.
On a direct visit, the page displays the delayed `RouteFallback` while the import resolves.
This keeps a fast import from waiting for a Suspense retry before the page can request data.
Budget can preload its layout and the selected tab together. The session, setup and admin
guards still control mounting. Leaving a route while it loads allows its code to finish loading
without mounting the abandoned page. A failed preload can be retried on the next visit.

### Scrolling

The app shell scrolls one element: the content column inside `<main>` (`AppLayout`). The document
never scrolls, so the layout cannot slide under the sidebar. Three rules keep it that way:

- **No scrollbar is drawn.** `frontend/src/index.css` sets `scrollbar-width: none` on every
  element and hides `::-webkit-scrollbar` for older WebKit and WebView2. `overflow` is untouched,
  so every area still scrolls with the wheel, the trackpad, the keyboard and touch, and nothing
  reserves room for a bar: a page that scrolls has the same width as one that does not.
- **The column is the containing block of its content** (`relative`). An absolutely positioned
  element with no positioned ancestor (an `sr-only` label or table) is otherwise placed against the
  window: below the fold it stretched the document, which grew a second scrollbar next to the
  column's (Budget > Cashflow in the desktop app). A table also ignores `sr-only`'s 1px size, so
  `CashflowSankey` wraps its screen-reader table in a `div.sr-only` (the table alone was 364px tall
  in demo data).
- **The sidebar scrolls on its own** (`overflow-y-auto`) when the window is shorter than its
  items (about 680px), instead of spilling out and pushing the account menu off-screen.

The column has `tabIndex={-1}`, so a click on the page focuses it rather than `<main>` (which
does not scroll) and the arrow, Page and space keys scroll the page. With no bar to drag, they are
the keyboard's way down a page.

### Key files

- `frontend/src/components/layout/sidebar-nav-items.ts` — destinations and `isNavActive`
- `frontend/src/components/layout/AppSidebar.tsx` — desktop sidebar and profile menu
- `frontend/src/components/layout/AppTopBar.tsx` — top bar, `PrivacyToggle`
- `frontend/src/components/layout/MobileBottomNav.tsx` — mobile bar and More sheet
- `frontend/src/components/layout/AppLayout.tsx` — shell, ⌘K/Ctrl K listener, palette and sync modal
- `frontend/src/lib/platform.ts` — platform detection and the search shortcut

## Technical choices

| Choice | Why | Rejected alternative |
|--------|-----|----------------------|
| One registry for sidebar, mobile bar and palette | A route added once appears everywhere | A private list per surface (the mobile bar used to have one) |
| Family in the top bar (Me/Household) | It is a scope of the same pages, not a ninth destination | A sidebar row |
| Five mobile entries + More | Labels fit and every target is ≥ 44px | Seven icon-only buttons |
| Keep both sidebar styles | The setting existed; the styles now differ only by the Settings and profile placement | Dropping the setting |
| Hide every scrollbar in one unlayered rule in `index.css` | One place, and no utility class can bring a bar back; `layout-guardrails.test.ts` refuses scrollbar styling, `scrollbar-gutter` and the shadcn `ScrollArea` anywhere else | Thin themed bars (the previous 6px thumb), which macOS WebKit always draws once styled; `scrollbar-gutter: stable`, which keeps the room for a bar the user asked never to see |

## Gotchas / Pitfalls

- **Admin-only members query:** keep `useFamilyMembers({ enabled: canSwitchProfile })`; `/family/members` is admin-only and a 403 redirects the whole app.
- **Babel spread in JSX props:** `{...(condition && { prop: value })}` breaks the build in this project; use a ternary.
- **Lucide icons are stroke icons:** never `fill="currentColor"` on nav icons.
- **`hidden md:flex` on the sidebar:** it needs flex for its column layout.
- **Bottom bar height:** if it changes, update `<main>`'s padding; the e2e spec fails when they drift.
- **The `nav.fixed` selector** in e2e specs targets the mobile bar; the sidebar nav has no `fixed` class.

## Tests

- `AppSidebar.test.tsx` — admin switcher, members query disabled for non-admins, managed-profile filtering, profile invalidation, Sync entry and menu side for both styles.
- `AppTopBar.test.tsx` — search and sync callbacks, Me/Household current state, privacy toggle (state, label, persistence).
- `MobileBottomNav.test.tsx` — five entries, the More sheet (Family, Settings, Sync), More marked current.
- `SidebarStylePromptModal.test.tsx` — each style miniature pinned to its variant: card height, member row placement, gear, Settings position, logo and privacy toggle, two-line rows.
- `lib/platform.test.ts` — Apple detection and the shortcut.
- E2E: `navigation.spec.ts` (routes, labels not clipped at 1440×900 in fr, en, de and es for both styles, ⌘K/Ctrl K), `mobile-layout.spec.ts`.
- `frontend/src/app/lazy-pages.test.tsx` covers the first render after prefetch, cold navigation,
  returning to a page, cancellation, shared imports and recovery after a failed preload.
- `frontend/e2e/app-shell-scroll.spec.ts` checks, with Chromium drawing scrollbars (`--hide-scrollbars` dropped), that the document never scrolls and no element reserves room for a bar on four long pages at 1480×900, in a 1280×600 window (the sidebar scrolls and the account menu stays reachable) and on a phone; that the column still scrolls with the wheel and with Page Down after a click; and that a tab strip still scrolls sideways. `frontend/src/layout-guardrails.test.ts` checks the `index.css` rule and refuses scrollbar styling elsewhere.

## Links

- Related ADR: [2026-11-03-coffre-nocturne-dark-first-redesign.md](../decisions/2026-11-03-coffre-nocturne-dark-first-redesign.md)
- Related: `search-palette.md`, `privacy-mode.md`, `demo-mode.md`
