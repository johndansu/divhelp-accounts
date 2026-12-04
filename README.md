# Divhelp Accounts

Divhelp Accounts is the accounts app for a Nigerian school. Accountants record fees, payments, salaries, expenses, stock and assets on office PCs that keep working offline. The Proprietor views a live, read-only dashboard from his phone.

Live PRD (source of truth for scope): https://claude.ai/artifact/NVSupDWDdYBWDaFThhpqjR

## What's in this folder

The specs (`docs/`), build prompts (`prompts/`), `CLAUDE.md` and the Claude skills are kept private and are not in the public repository.

| File | What it is | Status |
| --- | --- | --- |
| `CLAUDE.md` | Instructions for AI coding sessions: stack, rules, definition of done | Stack and sign-in confirmed |
| `docs/00-prd.md` | Copy of the PRD, taken 4 Dec 2026 | Done |
| `docs/01-accounting-rules.md` | Every calculation, with worked naira examples | Draft, has DECIDE items |
| `docs/02-data-model.md` | Tables, fields and relationships | Draft |
| `docs/03-roles-permissions.md` | Who can do what, and approvals | Draft, has DECIDE items |
| `docs/04-screens.md` | Every screen and its main action | Draft |
| `docs/05-brand-tokens.md` | Colours, type, spacing, CSS variables | Draft |
| `docs/11-test-cases.md` | Every rule as a numbered test case, worked to the kobo, plus 6 open questions | Draft |
| `docs/12-accountant-quick-guide.md` | One-page guide for the accountants | Draft, check against the real screens |
| `docs/13-go-live-checklist.md` | Everything to tick off before go-live, with sign-off | Draft |
| `docs/design-rules.md` | General UI design rules | Done |
| `.claude/skills/ui-design-rules/SKILL.md` | The design rules as a Claude skill | Done |
| `.claude/skills/` (build-step and 4 review skills) | `/build-step 07` runs a prompt; `/accounting-audit`, `/design-review`, `/security-data-review` and `/offline-test` run the review prompts. Each reads its file in `prompts/` | Done |
| `.claude/settings.json` | Project permissions: tests and lint run freely, adding a package always asks, real `.env` files cannot be read | Done |
| `prompts/` | 20 build and review prompts, in build order (see `prompts/README.md`) | Ready |
| `apps/web/` | React + Vite PWA. Brand tokens and self-hosted fonts loaded; a token check page only | Scaffolded (prompt 01) |
| `apps/api/` | NestJS API with `GET /health` | Scaffolded (prompt 01) |
| `packages/shared/` | `Kobo` type, `formatNaira()`, `formatBalance()` and `parseNaira()`, with tests | Done (prompts 01, 02) |
| `packages/accounting/` | Every accounting rule as pure functions: bills, discounts, allocation, credit, reversals, payments, money accounts, statements, payroll, stock, assets, report figures. Golden, unit and property tests at 100% coverage | Done (prompt 02) |
| `compose.yaml`, `.env.example` | PostgreSQL 16 (Alpine) for local work | Scaffolded, not yet started |
| `.github/workflows/ci.yml` | Lint, typecheck and test on every push | Running on GitHub |

Commands are in the Commands section of `CLAUDE.md`.

## Still to write

- `docs/06-offline-sync.md`
- `docs/07-migration-mapping.md`
- `docs/08-security-data-protection.md`
- `docs/09-report-definitions.md`
- `docs/10-print-templates.md`

Each of these is written by a build prompt (05, 16, 19, 14 and 15) and shown to John before coding.

## Open decisions

Search the docs for **DECIDE**. Each one has a default the code uses until it is confirmed. The open questions at the end of `docs/11-test-cases.md` also need answers.
