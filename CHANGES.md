# CHANGES — Airdrop Calendar + Live Wallet Worth

Applied on top of `ayzen-full-codebase-updated-fixed.zip`. No manual DB
migration needed — new tables/columns are added by the existing idempotent
`MIGRATIONS` array in `artifacts/api-server/src/index.ts`, which runs
automatically on server startup.

## 1. Airdrop calendar + snapshot alerts

**New files**
- `lib/db/src/schema/projects.ts` — `projectDatesTable` (schema addition, not a new file)
- `artifacts/api-server/src/routes/project-dates.ts` — CRUD + calendar API
- `artifacts/api-server/src/lib/airdrop-reminder-cron.ts` — daily 1-day-ahead Telegram + in-app reminder sweep
- `artifacts/ayzen/src/pages/user/airdrop-calendar.tsx` — `/calendar` page (all projects' dates together)
- `artifacts/ayzen/src/components/project-dates-manager.tsx` — admin widget to add/remove dates per project

**Modified**
- `artifacts/api-server/src/index.ts` — migration for `project_dates` table, wires up `startAirdropReminderCron()`
- `artifacts/api-server/src/routes/index.ts` — registers `project-dates` router
- `artifacts/ayzen/src/lib/route-config.tsx` — registers `/calendar` route
- `artifacts/ayzen/src/pages/admin/project-detail.tsx` — plugs `ProjectDatesManager` into the Settings tab

**API**
- `GET /api/project-dates?mine=true|upcomingOnly=true` — centralized calendar (joined with project name/thumbnail)
- `GET /api/projects/:id/dates`, `POST /api/projects/:id/dates` (admin)
- `PATCH /api/project-dates/:id`, `DELETE /api/project-dates/:id` (admin)

**Reminder cron**
- Runs daily at 10:00 server time by default (`AIRDROP_REMINDER_CRON` env var to override, standard 5-field cron syntax)
- Scans for dates landing 20–28h out that haven't been reminded about (`remindedAt IS NULL`)
- Notifies every user enrolled in that project (`project_enrollments`) via Telegram (`sendToUser`) + an in-app notification
- Marks `remindedAt` so it never double-sends; editing a date's `eventDate` via PATCH resets `remindedAt` so the reminder can fire again for the new date

**Still TODO on your end**
- Add a `/calendar` entry to your sidebar via the admin Nav Builder (`/admin/dev-nav-builder`) — nav in this app is admin-configurable data, not hardcoded, so it wasn't something I could wire from code.
- Run your usual build/typecheck — see note below.

## 2. Live wallet worth (multi-chain RPC pull)

**New files**
- `artifacts/api-server/src/lib/chain-balance.ts` — read-only `ethers` v6 balance checker across ETH/BASE/MATIC/BSC/ARB/OP, reuses the same RPC endpoints/coingecko pricing pattern as `routes/wallets.ts`
- `artifacts/ayzen/src/lib/wallet-worth-api.ts` — frontend client wrapper

**Modified**
- `lib/db/src/schema/vault.ts` — `walletWorthUsd` + `walletWorthSyncedAt` columns on `vault_entries`
- `artifacts/api-server/src/index.ts` — migration for the two new columns
- `artifacts/api-server/src/routes/vault.ts` — new `POST /vault/:id/refresh-wallet-worth` route; `formatRow`/`SAFE_COLS` updated to expose the new fields
- `artifacts/ayzen/src/lib/entity-worth.ts` — `computeEntityWorth()` now adds `walletWorthUsd` into the total automatically
- `artifacts/ayzen/src/pages/user/vault-entity-detail.tsx` — "Live Wallet Worth" card + Refresh button in the Wallet tab

**API**
- `POST /api/vault/:id/refresh-wallet-worth` — reads the entity's `walletAddresses` + `driveWalletAddress`, checks all 6 chains, sums native-coin USD value, persists `walletWorthUsd` + `walletWorthSyncedAt`, returns a per-chain breakdown for any address with a nonzero balance

## Note on verification

This sandbox had no `node_modules` and no network access to install
dependencies, so I could only sanity-check the new/edited files manually
(bracket-balance checks, cross-referencing existing patterns in the
codebase) rather than run a real `tsc`/build. Please run your normal
`pnpm install && pnpm typecheck` (or equivalent) before deploying.
