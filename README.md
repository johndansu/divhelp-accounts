# Divhelp Accounts

The accounts app for a Nigerian school. Accountants record fees, payments, salaries, expenses, stock and assets on the office PCs, and keep working when the internet is down. The Proprietor sees a live, read-only dashboard on their phone and approves the big decisions.

## How it runs

Divhelp Accounts is a web app that installs like an app (a Progressive Web App):

- **Office PCs:** opened in Chrome or Edge, then installed to the desktop. It opens in its own window, with no address bar.
- **Offline:** every save goes to a database on the PC first and uploads when the connection comes back. Receipt numbers are issued on the PC, so nothing waits for the internet.
- **Proprietor's phone:** the same app, added to the home screen.
- **Server:** an API and a PostgreSQL database, run with Docker.

There is nothing to download from an app store, and updates arrive by themselves the next time the app opens.

## Status

| Part | What it is | Status |
| --- | --- | --- |
| `packages/accounting` | Every accounting rule as tested functions: bills, discounts, payment allocation, credit, reversals, receipts, bank accounts and statements, payroll, stock, assets and report figures | Done |
| `packages/shared` | Money type, naira formatting and record ids, shared by the web app and the API | Done |
| Database | Every table, with money records locked against changes inside PostgreSQL itself, and sample data for a school of 300 students | Done |
| `apps/web` | The web app: sign-in, PIN and lock screens, the office layout and the Proprietor's phone layout, the sync status page, shared buttons, fields, tables and messages, and each office PC's own copy of the data, which works offline and syncs with the server. Runs on Chrome and Edge 109 for older Windows PCs | Started |
| `apps/api` | The API: database, nightly balance check, sign-in with roles and approvals, and sync with the office PCs | Started |
| Sign-in, roles and approvals | Passwords, registered office PCs, permissions checked on every request. Authenticator codes are built but switched off for now | Done |
| Offline sync | Payments saved on an office PC with no internet, then sent and checked by the server. Receipt numbers never clash; a bank reference used twice is flagged for an Admin | Done |
| App shell | Menus, search box, sync status in words, approvals count, every screen's place with a note saying which step builds it | Done |
| Students and payments | Search students as you type, each student's account and history, record a payment in under 30 seconds with the keyboard, then print the receipt, save it as a PDF or share it. Add student and Edit details, all working offline | Done |
| Money, bills, debtors, salaries, stock, reports, printing, data import | | Next |

## Getting started

You need [Node.js](https://nodejs.org) 22.22 or later and pnpm 12:

```
npm install -g pnpm@12
pnpm install
pnpm dev
```

The web app opens on http://localhost:5173 and the API on http://localhost:3000.

The API needs the database. You need [Docker](https://www.docker.com) for it. Copy `.env.example` to `.env`, change the passwords, set `DATA_ENCRYPTION_KEY` (the file says how to make one), then:

```
docker compose up -d
pnpm db:migrate
pnpm db:seed
pnpm db:create-admin --name "Your Name" --email you@example.com --role admin
```

The last line prints a temporary password. Sign in with it and set up an authenticator app when asked.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | Runs the web app and the API, reloading on changes |
| `pnpm build` | Builds everything |
| `pnpm test` | Runs all unit tests |
| `pnpm test:golden` | Runs the accounting worked examples and test cases, which must match to the kobo |
| `pnpm test:db` | Runs the database tests in a throwaway database (needs Docker running) |
| `pnpm test:e2e` | Runs the browser tests, including offline and sync, against their own throwaway database (needs Docker running) |
| `pnpm db:migrate` | Brings the database up to date and creates the API's own database login |
| `pnpm db:seed` | Fills an empty database with sample data |
| `pnpm db:create-admin` | Creates a Proprietor or Admin login and prints its temporary password |
| `pnpm db:studio` | Opens the database in a browser to look around (https://local.drizzle.studio) |
| `pnpm lint` | Checks code style, including the money rules |
| `pnpm typecheck` | Checks types |
| `pnpm --filter @divhelp/accounting coverage` | Test coverage of the accounting rules, which must stay at 100% |

## Project layout

```
apps/
  web/            The web app (React, Vite, installable and offline)
  api/            The API (NestJS, PostgreSQL)
    drizzle/      Database migrations
packages/
  accounting/     Every calculation, as pure functions with their tests
  shared/         Types and money helpers used by both apps
```

## Rules for anyone changing the code

- **Money is whole kobo** in a `bigint`: ₦1,250.50 is `125050n`. Never use decimals for money. Lint blocks `parseFloat`, `toFixed` and `Number()` in the money packages.
- **Every calculation lives in `packages/accounting`.** The apps call it; they never work money out themselves.
- **Nothing is edited or deleted** in the money records. A mistake is fixed with a reversal, so the history always adds up. The database refuses changes too: the API logs in as a role that can only add money records, and triggers stop even the owner.
- **Every change keeps the tests passing**, including the golden tests and 100% coverage of the accounting package.

The product specs and accounting rules are kept private and are not in this repository.
