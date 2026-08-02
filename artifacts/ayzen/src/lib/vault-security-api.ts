/**
 * lib/vault-security-api.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Phase 5 — Vault Security: PINs & Session.
 *
 * Thin typed wrapper around customFetch for routes/vault-security.ts. Not
 * generated from the OpenAPI spec (same pattern as several other Vault
 * sub-pages, e.g. vault-2fa-entity.tsx's direct customFetch calls) — this
 * endpoint set is small enough that hand-writing it is simpler than wiring
 * up codegen for it.
 */
import { customFetch } from "@workspace/api-client-react";

export type PinKind = "vault" | "entity";

export interface VaultSecurityStatus {
  vaultPinSet: boolean;
  entityPinSet: boolean;
  updatedAt: string | null;
}

export interface VerifyPinResult {
  valid: boolean;
  pinSet: boolean;
  // Only present for a successful kind="entity" verify — a random,
  // single-use token that GET /vault/:id/seed now requires (see
  // routes/vault-security.ts + routes/vault.ts on the backend).
  revealToken?: string;
  revealTokenExpiresInMs?: number;
}

export function getVaultSecurityStatus(): Promise<VaultSecurityStatus> {
  return customFetch<VaultSecurityStatus>("/vault/security/status");
}

export function setPin(kind: PinKind, pin: string, currentPin?: string): Promise<{ ok: true; kind: PinKind }> {
  return customFetch("/vault/security/pin", {
    method: "PUT",
    body: JSON.stringify({ kind, pin, currentPin }),
  });
}

export function verifyPin(kind: PinKind, pin: string): Promise<VerifyPinResult> {
  return customFetch("/vault/security/verify", {
    method: "POST",
    body: JSON.stringify({ kind, pin }),
  });
}

// ─── Vault re-auth (password + 2FA) ────────────────────────────────────────
// Replaces the old kind="vault" PIN as the gate in front of Vault itself
// (components/vault/vault-unlock-gate.tsx). See routes/vault-reauth.ts.

export interface VaultReauthStatus {
  twoFaEnabled: boolean;
}

export function getVaultReauthStatus(): Promise<VaultReauthStatus> {
  return customFetch<VaultReauthStatus>("/vault/reauth/status");
}

export function verifyVaultReauth(password: string, totpCode?: string): Promise<{ ok: true }> {
  return customFetch("/vault/reauth/verify", {
    method: "POST",
    body: JSON.stringify({ password, totpCode }),
  });
}

// ─── Vault activity feed (mine) ─────────────────────────────────────────────
// Powers the "Activity Log" item in the Vault sidebar. See GET /vault/activity.

export interface VaultActivityEntry {
  id: number;
  vaultEntryId: number;
  userId: number;
  action: string;
  detail: string | null;
  createdAt: string;
  entitySerial: string | null;
  entityId: number | null;
}

export interface VaultActivityPage {
  entries: VaultActivityEntry[];
  total: number;
  page: number;
  limit: number;
}

export function getVaultActivity(page = 1, limit = 30): Promise<VaultActivityPage> {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) });
  return customFetch<VaultActivityPage>(`/vault/activity?${params}`);
}
