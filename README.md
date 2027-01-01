# Divhelp Accounts

The school's accounts app. Three accountants record fees, payments, salaries, expenses, stock and assets on the office PCs, and keep working when the internet is down. The Proprietor follows a live dashboard on his phone and approves the big decisions.

This is a private project for Divhelp. The code can be seen on GitHub, but it has no licence for anyone else to reuse, and outside contributions are not taken.

## How the school uses it

- **Office PCs:** opened in Chrome or Edge and installed to the desktop, so it runs in its own window.
- **Without internet:** every save goes to the PC first and is sent to the server when the connection returns. Receipt numbers come from the PC, so nothing waits for the internet.
- **Proprietor's phone:** the same app, added to the home screen.
- **Server:** the API and a PostgreSQL database, run with Docker.

Updates arrive on their own the next time the app opens.

## Where the build stands

| Step | What it gives the school | Status |
| --- | --- | --- |
| 01 to 03 | The accounting rules, worked out and tested to the kobo; the database, with money records that cannot be changed or deleted; sample data for 300 students | Done |
| 04 Sign-in and approvals | Passwords, registered office PCs, each role limited to what it may do, and approvals for the big decisions. Authenticator codes are built but switched off for now | Done |
| 05 Offline sync | Payments saved on a PC with no internet, then checked by the server. Receipt numbers never clash; a bank reference used twice is flagged for an Admin | Done |
| 06 App shell | Menus, search, sync status in words, sign-in, PIN and lock screens | Done |
| 07 Students and payments | Find a student as you type, see their bill and history, record a payment in under 30 seconds, then print the receipt, save it as a PDF or share it. Add and edit students, all offline | Done |
| 08 Money | Cash in every account at a glance; bank statements imported from CSV or Excel and matched line by line; monthly bank reconciliation; expenses, other income and transfers, all offline | Done |
| 09 to 16 | Bills and new term, debtors, salaries, stock and assets, the Proprietor's dashboard, reports, print templates, moving the old records across | Next |

## Running it

On a development PC this needs Node.js 22.22 or later, pnpm 12 and Docker. Copy `.env.example` to `.env` and set the passwords and `DATA_ENCRYPTION_KEY`, as the file explains. Then:

```
npm install -g pnpm@12
pnpm install
docker compose up -d
pnpm db:migrate
pnpm db:seed
pnpm db:create-admin --name "Full Name" --email name@example.com --role admin
pnpm dev
```

The app opens on http://localhost:5173 and the API on http://localhost:3000. `db:create-admin` prints a temporary password for the first sign-in.

Before any change goes in, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:golden`, `pnpm test:db` and `pnpm test:e2e` must all pass. CI runs the same checks on every push.

## The live server

`deploy/` holds everything the server runs: PostgreSQL, the API, Nginx with HTTPS from Let's Encrypt, and a nightly backup that is encrypted and copied off the server. Copy `deploy/.env.example` and `deploy/backup.env.example`, fill them in, then `docker compose build` and `docker compose up -d` from that folder. The full steps are in the server runbook, kept with the specifications.

The specifications, accounting rules and working notes are kept off GitHub, on the project owner's PC.
