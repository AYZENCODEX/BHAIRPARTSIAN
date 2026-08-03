/**
 * components/vault/vault-unlock-gate.tsx
 * ─────────────────────────────────────────────────────────────────────────────
 * Phase 5 — Vault Security: Re-auth & Session.
 *
 * Wraps every /vault/* route (see App.tsx) and requires the account
 * PASSWORD + 2FA authenticator code before rendering the page underneath:
 *
 *   - Still inside the re-auth window (first Vault visit today, and it's
 *     been ≤3h since the last successful re-auth — see lib/vault-lock.ts)
 *     → renders children immediately.
 *   - Window expired (new day, or >3h since last re-auth)
 *     → shows the re-auth screen and blocks children until password + the
 *       current 2FA code are both verified.
 *   - Account doesn't have 2FA enabled yet → blocks with a prompt to enable
 *     it on the Security page first (2FA is mandatory for this gate — see
 *     routes/vault-reauth.ts).
 */
import { useEffect, useState, type ReactNode } from "react";
import { ShieldCheck, Loader2, AlertCircle, KeyRound, Lock } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PinInput } from "@/components/vault/pin-input";
import { getVaultReauthStatus, verifyVaultReauth } from "@/lib/vault-security-api";
import { isVaultUnlocked, setVaultUnlocked } from "@/lib/vault-lock";
import { ApiError } from "@workspace/api-client-react";

type GateState = "checking" | "open" | "locked" | "needs2fa";

export function VaultUnlockGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>("checking");

  useEffect(() => {
    if (isVaultUnlocked()) {
      setState("open");
      return;
    }
    let cancelled = false;
    getVaultReauthStatus()
      .then(status => {
        if (cancelled) return;
        setState(status.twoFaEnabled ? "locked" : "needs2fa");
      })
      .catch(() => {
        // If the status check itself fails, don't hard-lock the user out of
        // Vault over a transient network error — fail open, same as before
        // this feature existed.
        if (!cancelled) setState("open");
      });
    return () => { cancelled = true; };
  }, []);

  if (state === "checking") {
    return (
      <div className="min-h-[50vh] flex items-center justify-center">
        <Loader2 className="w-6 h-6 text-primary animate-spin" />
      </div>
    );
  }

  if (state === "needs2fa") {
    return <VaultNeeds2FAScreen />;
  }

  if (state === "locked") {
    return <VaultReauthScreen onUnlocked={() => setState("open")} />;
  }

  return <>{children}</>;
}

function VaultNeeds2FAScreen() {
  return (
    <div className="min-h-[60vh] flex items-center justify-center page-enter">
      <div className="w-full max-w-xs space-y-6 text-center">
        <div className="w-14 h-14 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center mx-auto">
          <KeyRound className="w-6 h-6 text-amber-400" />
        </div>
        <div>
          <h1 className="text-lg font-bold font-mono uppercase tracking-tight">2FA Required</h1>
          <p className="text-muted-foreground font-mono text-xs mt-1">
            Vault requires two-factor authentication. Enable it on your account first.
          </p>
        </div>
        <Link href="/vault/security">
          <Button size="sm" className="font-mono text-xs uppercase tracking-wider">
            Go to Security Settings
          </Button>
        </Link>
      </div>
    </div>
  );
}

function VaultReauthScreen({ onUnlocked }: { onUnlocked: () => void }) {
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  async function submit() {
    if (verifying || !password || totpCode.length !== 6) return;
    setVerifying(true);
    setError(null);
    try {
      await verifyVaultReauth(password, totpCode);
      setVaultUnlocked();
      onUnlocked();
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setError((err.data as any)?.solution ?? "Too many attempts — try again shortly.");
      } else if (err instanceof ApiError && err.status === 401) {
        const code = (err.data as any)?.code;
        setError(code === "WRONG_TOTP" ? "Invalid authenticator code" : "Incorrect password");
      } else {
        setError("Couldn't verify — try again.");
      }
      setTotpCode("");
    } finally {
      setVerifying(false);
    }
  }

  return (
    <div className="min-h-[60vh] flex items-center justify-center page-enter">
      <div className="w-full max-w-xs space-y-6 text-center">
        <div className="w-14 h-14 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center mx-auto">
          <ShieldCheck className="w-6 h-6 text-primary" />
        </div>
        <div>
          <h1 className="text-lg font-bold font-mono uppercase tracking-tight">Vault Locked</h1>
          <p className="text-muted-foreground font-mono text-xs mt-1">
            Re-enter your password and 2FA code to continue
          </p>
        </div>

        <div className="space-y-1.5 text-left">
          <Label htmlFor="vault-reauth-password" className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground/70">
            Password
          </Label>
          <Input
            id="vault-reauth-password"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            disabled={verifying}
            onChange={e => setPassword(e.target.value)}
            className="font-mono text-sm"
          />
        </div>

        <div className="space-y-1.5">
          <Label className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground/70">
            Authenticator Code
          </Label>
          <PinInput length={6} value={totpCode} onChange={setTotpCode} onComplete={submit} disabled={verifying} error={!!error} />
        </div>

        {error && (
          <p className="text-destructive font-mono text-xs flex items-center justify-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5" /> {error}
          </p>
        )}

        <Button
          size="sm"
          className="font-mono text-xs uppercase tracking-wider"
          disabled={!password || totpCode.length !== 6 || verifying}
          onClick={submit}
        >
          {verifying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <><Lock className="w-3.5 h-3.5 mr-1.5" /> Unlock</>}
        </Button>
      </div>
    </div>
  );
}
