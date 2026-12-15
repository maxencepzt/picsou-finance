# Picsou

Self-hosted personal-finance dashboard: Rust backend (`backend-rs/`), React frontend (`frontend/`),
Python bank sidecars (`services/`), Tauri desktop shell (`desktop/`), Helm chart (`charts/picsou`).

`make help` lists one target per task, run from the repository root. Lints, the type checker and
the guard tests (`frontend/src/conventions.test.ts`,
`.github/tests/test_repo_conventions.py` through `make test-repo`,
`backend-rs/tests/integration/foundation/`) enforce the mechanical rules. This file holds only what they cannot check.

## Before you code

- Read the feature note in `docs/features/` for the area you touch, and check `docs/decisions/`
  before proposing an alternative that an ADR already rejected. `docs/INDEX.md` lists both.
- Backend, frontend, API, errors, database, tests: `docs/conventions/`. UI: `DESIGN.md` first;
  product questions: `PRODUCT.md`.

## Judgment the checks cannot make

- Every behaviour change has a test that fails without it. Backend tests go through the API with
  `TestApp` and run on both engines; time comes from the injected clock.
- Scope every query by the member `Auth` gives. A second member must never read the first one's data.
- Bank connectors: synthetic fixtures only. Never commit real account data, sessions, tokens,
  screenshots or logs.
- Never weaken a lint, a test or a guard to make a change pass. Changing a rule is a pull request
  of its own, never part of the diff it would excuse.
- Fix the whole bug class, not only the reported line: find the other callers first.

## After you code

- Update the feature note the change touches, in English, in the same pull request; an
  architectural choice gets an ADR (`docs/templates/`, or the `/decision` and `/document` commands).
- Pull requests follow [`CONTRIBUTING.md`](CONTRIBUTING.md#before-you-open-a-pull-request): one
  concern, about 600 changed lines, a `changelog.d/` fragment for a user-visible change, a schema
  change as a new migration numbered with `make new-migration`, and your whole diff reviewed by a
  reviewer agent before each push, its findings in the description.
- Releases are for maintainers: [`CONTRIBUTING.md`](CONTRIBUTING.md#releases).

## Design Context

Authoritative design files: [`PRODUCT.md`](PRODUCT.md) (strategy: register, users, positioning, personality, anti-references, principles) and [`DESIGN.md`](DESIGN.md) (visual system: palette, typography, elevation, components, do's/don'ts). The same system is published on Claude Design ("Picsou"), with the screen mockups on the "Picsou — Refonte" canvas.

- **Register**: product (dashboard serves the product). **Platform**: web (iOS companion under evaluation).
- **North Star**: "Le Coffre Nocturne" — the strongbox seen at night, lit from within by the figures; credible, warm, composed, private. **Dark is the default theme**; light keeps the same roles.
- **Palette**: graphite surfaces, **Coffre Blue** (`--primary`) as the only saturated colour on interactive chrome (≤10% of a screen). Movement colours `--gain` / `--loss` / `--warning` always with a sign and an arrow. One fixed colour per asset class (`--class-*`, `lib/asset-classes.ts`). Never raw palette classes.
- **Critical figures** (amounts, balances, alerts) render in ink (`text-foreground`), never muted.
- **Elevation**: flat cards (`rounded-2xl`, hairline ring), shadows only on floating elements.
- **Typography**: single family (Geist Variable), tabular figures; card titles small-bold.
- **Components**: `KpiTile`, `Delta`, `SegmentedControl` (compact card switch), `Breakdown` (bar / donut / treemap), search palette on ⌘K / Ctrl K.
- **Motion**: feedback where it carries meaning, `prefers-reduced-motion` enforced globally.

When building UI, read `DESIGN.md` first; for non-visual product questions, read `PRODUCT.md` first.
