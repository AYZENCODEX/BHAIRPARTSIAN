---
name: AYZEN project setup
description: Key facts about the AYZEN crypto airdrop platform monorepo — startup migration system, demo account seeding, artifact registration.
---

## DB Migrations
- `artifacts/api-server/src/index.ts` contains a `MIGRATIONS` array of raw SQL strings that run on every startup via `db.execute(sql\`...\`)`.
- This is the authoritative migration system — do NOT run `pnpm --filter @workspace/db run push` (it requires a TTY and fails in non-interactive shells).
- The startup migrations seeded demo accounts with a hard-coded SHA-256 hash (not bcrypt). After first startup, those rows exist but login fails until the hashes are updated to bcrypt.

## Demo Accounts
- Emails: demoadmin@, demodev@, demomod@, demoteam@, demo@ (all @ayzen.io)
- Password: `Demo@1234`
- Bcrypt hash was updated directly via executeSql after first init.
- `/auth/init` also seeds demo accounts with correct bcrypt hashes for fresh DBs.

**Why:** The MIGRATIONS array pre-inserts demo accounts with a raw sha256 hash; bcryptjs verify always fails against non-bcrypt hashes.
**How to apply:** After any DB reset, run executeSql to UPDATE password_hash for all demo emails to a fresh `bcrypt.hash('Demo@1234', 10)` result.

## Artifact Registration
- The zip included an `artifacts/ayzen/.replit-artifact/artifact.toml` with legacy `id = "artifacts/ayzen"` format. The platform didn't recognize it.
- Fix: back up src/, delete artifacts/ayzen, call `createArtifact({artifactType:"react-vite", slug:"ayzen", previewPath:"/"})`, restore src/ from backup, re-apply all frontend fixes, run `pnpm install`.

## Key Files
- Vault gate: `artifacts/ayzen/src/App.tsx` line ~142 — `/vault/security` is exempted from `vaultGated` prop.
- USER_NAV teams sidebar: `artifacts/ayzen/src/components/layout/app-sidebar.tsx` — nested sub-groups (Overview/Progress/Panel), not flat list.
- Vault sidebar: `artifacts/ayzen/src/components/layout/vault-sidebar.tsx` — 4 groups: Account, Access, Enrollment, Other.
- Demo seeding: `artifacts/api-server/src/routes/auth.ts` `/auth/init` endpoint.

## JsonRpcProvider noise
- The api-server logs constant `JsonRpcProvider failed to detect network` — this is the deposit watcher / Polymarket ethers.js connection trying to reach an Ethereum node. Expected; does not affect platform functionality.
