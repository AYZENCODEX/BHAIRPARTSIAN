/**
 * routes/vault-reauth.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Vault re-authentication — replaces the old vault-login PIN
 * (routes/vault-security.ts's kind="vault" PIN) with the account password
 * + account TOTP 2FA (users.two_fa_secret / two_fa_enabled, the same 2FA
 * managed on the Security page — see routes/security.ts /security/2fa/*).
 *
 * Requirement: re-verify password + 2FA on the FIRST Vault visit of the
 * calendar day, or whenever more than 3 hours have passed since the last
 * successful Vault re-auth — whichever comes first. Inside that 3-hour /
 * same-day window, no further re-auth is needed.
 *
 * Same architecture as the PIN system it replaces (see components/vault/
 * vault-unlock-gate.tsx + lib/vault-lock.ts): this endpoint only ever
 * verifies credentials. The "am I still inside the window" decision and the
 * timestamp itself live client-side (lib/vault-lock.ts), same spirit as the
 * account's own "keep me signed in" toggle — the server ties this to nothing
 * but credential correctness so a stale timer on the client can never grant
 * more access than a fresh credential check would.
 *
 * The entity-view PIN (kind="entity" in vault-security.ts) is untouched by
 * this file — that's a separate, lighter gate scoped to a browser session,
 * not part of this daily/3h re-auth requirement.
 */
import { Router } from "express";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { requireAuth, getRequestUserId } from "../middlewares/auth";
import { verifyPassword } from "../lib/password";
import { totpVerify } from "../lib/totp";

const router = Router();

// ─── Brute-force lockout (in-memory, best-effort — mirrors vault-security.ts) ─
const FAILED_ATTEMPT_LIMIT = 5;
const LOCKOUT_MS = 60_000;
const failedAttempts = new Map<number, { count: number; lockedUntil: number }>();

function isLockedOut(userId: number): number {
  const entry = failedAttempts.get(userId);
  if (!entry) return 0;
  const remaining = entry.lockedUntil - Date.now();
  return remaining > 0 ? remaining : 0;
}

function recordFailure(userId: number): void {
  const entry = failedAttempts.get(userId) ?? { count: 0, lockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= FAILED_ATTEMPT_LIMIT) {
    entry.lockedUntil = Date.now() + LOCKOUT_MS;
    entry.count = 0;
  }
  failedAttempts.set(userId, entry);
}

function clearFailures(userId: number): void {
  failedAttempts.delete(userId);
}

// ─── GET /vault/reauth/status — does this account have 2FA enabled? ──────────
// The Vault re-auth screen needs this up front: if 2FA isn't set up yet there's
// no code to check, so the frontend sends the person to /security to enable it
// first rather than showing a code field that can never be filled in.
router.get("/vault/reauth/status", requireAuth, async (req, res): Promise<void> => {
  const userId = getRequestUserId(req);
  if (!userId) { res.status(401).json({ error: "Unauthorized" }); return; }

  const [user] = await db.select({ twoFaEnabled: usersTable.twoFaEnabled })
    .from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  res.json({ twoFaEnabled: !!user?.twoFaEnabled });
});

// ─── POST /vault/reauth/verify — password + 2FA check to unlock Vault ────────
// Body: { password: string, totpCode?: string }
router.post("/vault/reauth/verify", requireAuth, async (req, res): Promise<void> => {
  const userId = getRequestUserId(req);
  if (!userId) { res.status(401).json({ error: "Unauthorized" }); return; }

  const lockedMs = isLockedOut(userId);
  if (lockedMs > 0) {
    res.status(429).json({
      error: "Too many attempts",
      code: "REAUTH_LOCKED",
      solution: `Wait ${Math.ceil(lockedMs / 1000)}s before trying again.`,
      retryAfterMs: lockedMs,
    });
    return;
  }

  const { password, totpCode } = req.body ?? {};
  if (typeof password !== "string" || !password) {
    res.status(400).json({ error: "Password is required" });
    return;
  }

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  if (!user) { res.status(401).json({ error: "Unauthorized" }); return; }

  const passwordOk = await verifyPassword(password, user.passwordHash);
  if (!passwordOk) {
    recordFailure(userId);
    res.status(401).json({ error: "Incorrect password", code: "WRONG_PASSWORD" });
    return;
  }

  // 2FA is mandatory for this gate — an account that hasn't enabled it yet
  // can't complete Vault re-auth until it does (see GET /vault/reauth/status,
  // which the frontend checks first to send them to /security instead of
  // dead-ending here).
  if (!user.twoFaEnabled || !user.twoFaSecret) {
    res.status(428).json({
      error: "Two-factor authentication is required to access Vault",
      code: "2FA_NOT_ENABLED",
      solution: "Enable 2FA under Account → Security, then try again.",
    });
    return;
  }

  if (typeof totpCode !== "string" || !totpCode.trim()) {
    res.status(400).json({ error: "Authenticator code is required", code: "TOTP_REQUIRED" });
    return;
  }

  const totpOk = totpVerify(totpCode, user.twoFaSecret);
  if (!totpOk) {
    recordFailure(userId);
    res.status(401).json({ error: "Invalid authenticator code", code: "WRONG_TOTP" });
    return;
  }

  clearFailures(userId);
  res.json({ ok: true });
});

export default router;
