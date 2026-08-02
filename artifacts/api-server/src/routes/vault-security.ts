/**
 * routes/vault-security.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Phase 5 — Vault Security: PINs & Session.
 *
 * Two independent 4-digit PINs per user, both hashed with bcrypt (lib/password.ts
 * — the same helper used for account passwords) and never stored or returned
 * in plaintext:
 *
 *   vaultPin  — unlocks Vault itself. Gated on the frontend by every /vault/*
 *               route (see components/vault/vault-unlock-gate.tsx). "Keep me
 *               signed in" is a purely client-side session length choice (see
 *               lib/vault-lock.ts) — the server only ever verifies a PIN, it
 *               never issues or tracks a separate vault session token.
 *   entityPin — required to view any entity's details. One shared PIN across
 *               every entity (not per-entity) — see components/vault/entity-pin-gate.tsx.
 *
 * Changing one PIN never reads or writes the other column — see PUT handlers
 * below, each of which only ever touches its own hash column.
 *
 * A NULL hash means that PIN has never been set. GET /vault/security/status
 * reports this so the frontend gates can skip locking on it (letting a new
 * user reach /vault/security to set their first PIN without being locked out
 * of the very page that sets it).
 *
 * Brute-force protection on the two /verify endpoints is a simple in-memory
 * lockout (5 wrong attempts → 60s cooldown per user+kind), on top of the
 * global API rate limiter already applied at the /api level in app.ts. This
 * is intentionally lightweight — good enough for a 4-digit PIN behind a
 * logged-in session, not a replacement for the account password.
 *
 * A successful entity-PIN verify also mints a short-lived, single-use reveal
 * token (see mintRevealToken/consumeRevealToken below), which
 * GET /vault/:id/seed (routes/vault.ts) now requires. Without this, a leaked
 * session cookie/token alone was enough to call that route directly and get
 * a plaintext seed phrase — the PIN gate only ever lived in the frontend UI.
 */
import { Router } from "express";
import { randomBytes } from "crypto";
import { db, vaultSecurityTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { requireAuth, getRequestUserId } from "../middlewares/auth";
import { hashPassword, verifyPassword } from "../lib/password";

const router = Router();

const PIN_REGEX = /^\d{4}$/;

type PinKind = "vault" | "entity";

function hashColumn(kind: PinKind) {
  return kind === "vault" ? vaultSecurityTable.vaultPinHash : vaultSecurityTable.entityPinHash;
}

async function getRow(userId: number) {
  const rows = await db.select().from(vaultSecurityTable).where(eq(vaultSecurityTable.userId, userId)).limit(1);
  return rows[0] ?? null;
}

// ─── Brute-force lockout (in-memory, best-effort — see file header) ──────────
const FAILED_ATTEMPT_LIMIT = 5;
const LOCKOUT_MS = 60_000;
const failedAttempts = new Map<string, { count: number; lockedUntil: number }>();

function attemptKey(userId: number, kind: PinKind): string {
  return `${userId}:${kind}`;
}

function isLockedOut(userId: number, kind: PinKind): number {
  const entry = failedAttempts.get(attemptKey(userId, kind));
  if (!entry) return 0;
  const remaining = entry.lockedUntil - Date.now();
  return remaining > 0 ? remaining : 0;
}

function recordFailure(userId: number, kind: PinKind): void {
  const key = attemptKey(userId, kind);
  const entry = failedAttempts.get(key) ?? { count: 0, lockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= FAILED_ATTEMPT_LIMIT) {
    entry.lockedUntil = Date.now() + LOCKOUT_MS;
    entry.count = 0;
  }
  failedAttempts.set(key, entry);
}

function clearFailures(userId: number, kind: PinKind): void {
  failedAttempts.delete(attemptKey(userId, kind));
}

// ─── Reveal tokens — closes the "call the API directly, skip the PIN
// dialog" gap. A correct EntityPinGate check in the frontend only stops the
// *page*; someone with just a stolen/leaked session cookie (XSS, shared
// devtools console, replayed request, etc.) could otherwise hit
// GET /vault/:id/seed directly and get a plaintext seed phrase with no PIN
// at all, since that route only ever checked requireAuth. Now a successful
// entity-PIN verify mints a random, single-use, short-lived token; the seed
// route (routes/vault.ts) refuses to decrypt without a fresh valid one.
// In-memory + best-effort, same spirit as the lockout above — this is
// defense in depth on top of session auth, not a replacement for it.
const REVEAL_TOKEN_TTL_MS = 45_000;
const revealTokens = new Map<number, { token: string; expiresAt: number }>();

function mintRevealToken(userId: number): string {
  const token = randomBytes(24).toString("hex");
  revealTokens.set(userId, { token, expiresAt: Date.now() + REVEAL_TOKEN_TTL_MS });
  return token;
}

/** Single-use: a valid token is consumed (deleted) the moment it's checked, pass or fail. */
export function consumeRevealToken(userId: number, token: string | undefined | null): boolean {
  const entry = revealTokens.get(userId);
  if (!entry) return false;
  revealTokens.delete(userId);
  if (!token) return false;
  if (Date.now() > entry.expiresAt) return false;
  return entry.token === token;
}

/** True if this user currently has no entity PIN set — the seed route treats that as "nothing to gate on", matching every other entity-PIN check in the app. */
export async function hasNoEntityPin(userId: number): Promise<boolean> {
  const row = await getRow(userId);
  return !row?.entityPinHash;
}

// ─── GET /vault/security/status ────────────────────────────────────────────
router.get("/vault/security/status", requireAuth, async (req, res) => {
  const userId = getRequestUserId(req);
  if (!userId) { res.status(401).json({ error: "Unauthorized" }); return; }

  const row = await getRow(userId);
  res.json({
    vaultPinSet: !!row?.vaultPinHash,
    entityPinSet: !!row?.entityPinHash,
    updatedAt: row?.updatedAt ?? null,
  });
});

// ─── PUT /vault/security/pin — set or change a PIN ─────────────────────────
// Body: { kind: "vault" | "entity", pin: "1234", currentPin?: "0000" }
// currentPin is required only when that PIN is already set (proves the caller
// knows the existing PIN before overwriting it — the account session alone
// isn't treated as sufficient to silently replace a PIN someone else set).
router.put("/vault/security/pin", requireAuth, async (req, res) => {
  const userId = getRequestUserId(req);
  if (!userId) { res.status(401).json({ error: "Unauthorized" }); return; }

  const { kind, pin, currentPin } = req.body ?? {};
  if (kind !== "vault" && kind !== "entity") {
    res.status(400).json({ error: "Invalid kind", solution: "kind must be \"vault\" or \"entity\"." });
    return;
  }
  if (typeof pin !== "string" || !PIN_REGEX.test(pin)) {
    res.status(400).json({ error: "Invalid PIN", solution: "PIN must be exactly 4 digits." });
    return;
  }

  const existing = await getRow(userId);
  const existingHash = kind === "vault" ? existing?.vaultPinHash : existing?.entityPinHash;

  if (existingHash) {
    if (typeof currentPin !== "string" || !PIN_REGEX.test(currentPin)) {
      res.status(400).json({ error: "Current PIN required", solution: "Provide currentPin to change an existing PIN." });
      return;
    }
    const matches = await verifyPassword(currentPin, existingHash);
    if (!matches) {
      res.status(403).json({ error: "Incorrect current PIN", code: "WRONG_CURRENT_PIN" });
      return;
    }
  }

  const newHash = await hashPassword(pin);
  const column = kind === "vault" ? "vaultPinHash" : "entityPinHash";

  if (existing) {
    await db.update(vaultSecurityTable)
      .set({ [column]: newHash, updatedAt: new Date() } as any)
      .where(eq(vaultSecurityTable.userId, userId));
  } else {
    await db.insert(vaultSecurityTable).values({
      userId,
      [column]: newHash,
    } as any);
  }

  clearFailures(userId, kind);
  res.json({ ok: true, kind });
});

// ─── POST /vault/security/verify — check a PIN without changing anything ──
// Body: { kind: "vault" | "entity", pin: "1234" }
router.post("/vault/security/verify", requireAuth, async (req, res) => {
  const userId = getRequestUserId(req);
  if (!userId) { res.status(401).json({ error: "Unauthorized" }); return; }

  const { kind, pin } = req.body ?? {};
  if (kind !== "vault" && kind !== "entity") {
    res.status(400).json({ error: "Invalid kind", solution: "kind must be \"vault\" or \"entity\"." });
    return;
  }

  const lockedMs = isLockedOut(userId, kind);
  if (lockedMs > 0) {
    res.status(429).json({
      error: "Too many attempts",
      code: "PIN_LOCKED",
      solution: `Wait ${Math.ceil(lockedMs / 1000)}s before trying again.`,
      retryAfterMs: lockedMs,
    });
    return;
  }

  if (typeof pin !== "string" || !PIN_REGEX.test(pin)) {
    res.status(400).json({ error: "Invalid PIN", solution: "PIN must be exactly 4 digits." });
    return;
  }

  const row = await getRow(userId);
  const hash = kind === "vault" ? row?.vaultPinHash : row?.entityPinHash;

  if (!hash) {
    // Nothing set yet — nothing to verify against. Treat as valid so the
    // frontend gate (which already skips locking when unset) never dead-ends.
    res.json({ valid: true, pinSet: false });
    return;
  }

  const matches = await verifyPassword(pin, hash);
  if (!matches) {
    recordFailure(userId, kind);
    res.status(200).json({ valid: false, pinSet: true });
    return;
  }

  clearFailures(userId, kind);
  if (kind === "entity") {
    const revealToken = mintRevealToken(userId);
    res.json({ valid: true, pinSet: true, revealToken, revealTokenExpiresInMs: REVEAL_TOKEN_TTL_MS });
    return;
  }
  res.json({ valid: true, pinSet: true });
});

export default router;
