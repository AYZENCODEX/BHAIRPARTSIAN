/**
 * vault-security.tsx
 * ─────────────────────────────────────────────────────────────────────────────
 * Phase 5 — Vault Security: Re-auth & Session.
 *
 * Vault entry is gated by account PASSWORD + 2FA (vault-unlock-gate.tsx).
 * This page manages:
 *   - 2FA (TOTP) — inline setup/enable/disable, no redirect to /security
 *   - Entity-View PIN — required to view any entity's details
 *   - Session info — stay-signed-in window & manual lock
 */
import { useEffect, useState } from "react";
import {
  ShieldCheck, KeyRound, Loader2, CheckCircle2, Circle,
  Clock, Lock, ShieldAlert, QrCode, Copy, Check,
} from "lucide-react";
import { useLocation } from "wouter";
import { VaultSectionPage } from "@/components/layout/vault-sidebar";
import { PinInput } from "@/components/vault/pin-input";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { getVaultSecurityStatus, setPin, type PinKind, type VaultSecurityStatus } from "@/lib/vault-security-api";
import { lockVault, lockEntityView, VAULT_UNLOCK_HOURS } from "@/lib/vault-lock";
import { customFetch } from "@workspace/api-client-react";
import { ApiError } from "@workspace/api-client-react";

// ─── 2FA API helpers (inline — same backend endpoints as /security page) ──────

interface TwoFaStatusResult { enabled: boolean }
interface TwoFaSetupResult  { secret: string; qrDataUrl: string }

function getTwoFaStatus(): Promise<TwoFaStatusResult> {
  return customFetch<TwoFaStatusResult>("/security/2fa/status");
}
function setupTwoFa(): Promise<TwoFaSetupResult> {
  return customFetch<TwoFaSetupResult>("/security/2fa/setup", { method: "POST" });
}
function verifyTwoFa(token: string): Promise<{ ok: true }> {
  return customFetch("/security/2fa/verify", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}
function disableTwoFa(): Promise<{ ok: true }> {
  return customFetch("/security/2fa/disable", { method: "POST" });
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function VaultSecurity() {
  const [pinStatus, setPinStatus]       = useState<VaultSecurityStatus | null>(null);
  const [twoFaEnabled, setTwoFaEnabled] = useState<boolean | null>(null); // null = loading
  const [loading, setLoading]           = useState(true);
  const [dialogKind, setDialogKind]     = useState<Extract<PinKind, "entity"> | null>(null);
  const { toast } = useToast();
  const [, navigate] = useLocation();

  const refresh = () => {
    setLoading(true);
    Promise.all([getVaultSecurityStatus(), getTwoFaStatus()])
      .then(([sec, fa]) => {
        setPinStatus(sec);
        setTwoFaEnabled(fa.enabled);
      })
      .catch(() => toast({ title: "Couldn't load security status", variant: "destructive" }))
      .finally(() => setLoading(false));
  };

  useEffect(refresh, []);

  return (
    <VaultSectionPage
      title="Security"
      description="Vault 2FA, entity-view PIN & session"
      icon={ShieldCheck}
    >
      {loading ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="w-6 h-6 text-primary animate-spin" />
        </div>
      ) : (
        <div className="space-y-4">
          {/* ── 2FA card ────────────────────────────────────────────────── */}
          <TwoFaCard
            enabled={twoFaEnabled}
            onChanged={(next) => setTwoFaEnabled(next)}
          />

          {/* ── Entity-View PIN ─────────────────────────────────────────── */}
          <PinStatusCard
            icon={KeyRound}
            title="Entity-View PIN"
            description="One shared PIN required to view any entity's details."
            isSet={!!pinStatus?.entityPinSet}
            onManage={() => setDialogKind("entity")}
          />

          {/* ── Stay Signed In info ─────────────────────────────────────── */}
          <Card className="border-dashed border-border/40 bg-muted/10">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-mono uppercase tracking-wide flex items-center gap-2">
                <Clock className="w-4 h-4 text-primary/60" /> Stay Signed In
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs font-mono text-muted-foreground/70 leading-relaxed">
              Once you unlock Vault with your password + 2FA code, it stays unlocked for
              {" "}{VAULT_UNLOCK_HOURS} hours — no need to re-enter anything until then, or until
              the next calendar day, whichever comes first. The entity-view PIN is still asked
              once per browser session either way.
            </CardContent>
            <CardFooter>
              <Button
                variant="outline" size="sm" className="font-mono text-xs gap-1.5"
                onClick={() => {
                  lockVault();
                  lockEntityView();
                  toast({ title: "Vault locked", description: "You'll be asked to re-authenticate." });
                  navigate("/vault");
                }}
              >
                <Lock className="w-3.5 h-3.5" /> Lock Vault Now
              </Button>
            </CardFooter>
          </Card>
        </div>
      )}

      {dialogKind && (
        <PinDialog
          kind={dialogKind}
          isChange={!!pinStatus?.entityPinSet}
          onClose={() => setDialogKind(null)}
          onSaved={() => { setDialogKind(null); refresh(); }}
        />
      )}
    </VaultSectionPage>
  );
}

// ─── Inline 2FA management card ───────────────────────────────────────────────

function TwoFaCard({
  enabled, onChanged,
}: {
  enabled: boolean | null;
  onChanged: (next: boolean) => void;
}) {
  const [setupData, setSetupData]     = useState<TwoFaSetupResult | null>(null);
  const [verifyCode, setVerifyCode]   = useState("");
  const [copied, setCopied]           = useState(false);
  const [busy, setBusy]               = useState(false);
  const { toast } = useToast();

  async function startSetup() {
    setBusy(true);
    try {
      const data = await setupTwoFa();
      setSetupData(data);
      setVerifyCode("");
    } catch {
      toast({ title: "Couldn't start 2FA setup", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  async function confirmSetup() {
    if (verifyCode.trim().length !== 6) {
      toast({ title: "Enter the 6-digit code from your authenticator app", variant: "destructive" });
      return;
    }
    setBusy(true);
    try {
      await verifyTwoFa(verifyCode.trim());
      setSetupData(null);
      setVerifyCode("");
      onChanged(true);
      toast({ title: "2FA enabled", description: "Your Vault is now protected." });
    } catch {
      toast({ title: "Invalid code — try again", variant: "destructive" });
      setVerifyCode("");
    } finally {
      setBusy(false);
    }
  }

  async function handleDisable() {
    if (!confirm("Disable 2FA? You won't be able to access the Vault until you re-enable it.")) return;
    setBusy(true);
    try {
      await disableTwoFa();
      onChanged(false);
      toast({ title: "2FA disabled" });
    } catch {
      toast({ title: "Couldn't disable 2FA", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  function copySecret() {
    if (!setupData) return;
    navigator.clipboard.writeText(setupData.secret);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-mono uppercase tracking-wide flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-primary/60" /> Vault Access (2FA)
        </CardTitle>
        <CardDescription className="text-xs font-mono">
          Your account password + 2FA code, required on the first Vault visit of the
          day or after {VAULT_UNLOCK_HOURS}h of inactivity.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Status badge */}
        <div className="flex items-center gap-1.5 text-xs font-mono">
          {enabled === null ? (
            <><Loader2 className="w-3.5 h-3.5 animate-spin text-muted-foreground/40" /> <span className="text-muted-foreground/50">Checking…</span></>
          ) : enabled ? (
            <><CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> <span className="text-emerald-400">2FA enabled</span></>
          ) : (
            <><ShieldAlert className="w-3.5 h-3.5 text-amber-400" /> <span className="text-amber-400">2FA not enabled — Vault is inaccessible until it is</span></>
          )}
        </div>

        {/* Setup flow — shown after "Enable 2FA" is clicked */}
        {setupData && !enabled && (
          <div className="space-y-3 pt-1 border-t border-border/20">
            <p className="text-xs font-mono text-muted-foreground/70">
              Scan the QR code with Google Authenticator, Authy, or any TOTP app,
              then enter the 6-digit code below.
            </p>
            {setupData.qrDataUrl ? (
              <div className="flex justify-center">
                <img
                  src={setupData.qrDataUrl}
                  alt="2FA QR code"
                  className="w-36 h-36 rounded-md bg-white p-2"
                />
              </div>
            ) : null}
            <div className="flex items-center gap-2 px-3 py-2 bg-muted/20 rounded-lg border border-border/30">
              <QrCode className="w-3.5 h-3.5 text-muted-foreground/50 flex-shrink-0" />
              <span className="font-mono text-xs tracking-widest text-primary flex-1 truncate">
                {setupData.secret}
              </span>
              <button
                type="button"
                onClick={copySecret}
                className="text-muted-foreground/50 hover:text-primary transition-colors flex-shrink-0"
              >
                {copied
                  ? <Check className="w-3.5 h-3.5 text-emerald-400" />
                  : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>
            <div className="space-y-1.5">
              <Label className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground/70">
                Authenticator Code
              </Label>
              <PinInput
                length={6}
                value={verifyCode}
                onChange={setVerifyCode}
                onComplete={confirmSetup}
                disabled={busy}
                error={false}
              />
            </div>
          </div>
        )}
      </CardContent>

      <CardFooter className="gap-2 flex-wrap">
        {enabled ? (
          <Button
            variant="outline" size="sm" className="font-mono text-xs"
            onClick={handleDisable} disabled={busy}
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Disable 2FA"}
          </Button>
        ) : setupData ? (
          <>
            <Button
              size="sm" className="font-mono text-xs"
              onClick={confirmSetup}
              disabled={busy || verifyCode.length !== 6}
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Confirm & Enable"}
            </Button>
            <Button
              variant="ghost" size="sm" className="font-mono text-xs"
              onClick={() => { setSetupData(null); setVerifyCode(""); }}
              disabled={busy}
            >
              Cancel
            </Button>
          </>
        ) : (
          <Button
            size="sm" className="font-mono text-xs"
            onClick={startSetup} disabled={busy || enabled === null}
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Enable 2FA"}
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}

// ─── PIN status card ──────────────────────────────────────────────────────────

function PinStatusCard({
  icon: Icon, title, description, isSet, onManage,
}: {
  icon: React.ElementType; title: string; description: string; isSet: boolean; onManage: () => void;
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-mono uppercase tracking-wide flex items-center gap-2">
          <Icon className="w-4 h-4 text-primary/60" /> {title}
        </CardTitle>
        <CardDescription className="text-xs font-mono">{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-center gap-1.5 text-xs font-mono">
          {isSet ? (
            <><CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> <span className="text-emerald-400">PIN set</span></>
          ) : (
            <><Circle className="w-3.5 h-3.5 text-muted-foreground/40" /> <span className="text-muted-foreground/60">Not set</span></>
          )}
        </div>
      </CardContent>
      <CardFooter>
        <Button variant={isSet ? "outline" : "default"} size="sm" className="font-mono text-xs" onClick={onManage}>
          {isSet ? "Change PIN" : "Set PIN"}
        </Button>
      </CardFooter>
    </Card>
  );
}

// ─── PIN change dialog ────────────────────────────────────────────────────────

type Step = "current" | "new" | "confirm";

function PinDialog({
  kind, isChange, onClose, onSaved,
}: {
  kind: PinKind; isChange: boolean; onClose: () => void; onSaved: () => void;
}) {
  const [step, setStep]           = useState<Step>(isChange ? "current" : "new");
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin]       = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [error, setError]         = useState<string | null>(null);
  const [saving, setSaving]       = useState(false);
  const { toast } = useToast();

  const label = "Entity-View PIN";

  function handleCurrentComplete(pin: string) {
    setCurrentPin(pin); setError(null); setStep("new");
  }
  function handleNewComplete(pin: string) {
    setNewPin(pin); setError(null); setStep("confirm");
  }
  async function handleConfirmComplete(pin: string) {
    setConfirmPin(pin);
    if (pin !== newPin) {
      setError("PINs don't match — try again."); setConfirmPin(""); return;
    }
    setSaving(true); setError(null);
    try {
      await setPin(kind, newPin, isChange ? currentPin : undefined);
      toast({ title: `${label} saved`, description: isChange ? "Your PIN has been updated." : "Your PIN is now active." });
      onSaved();
    } catch (err) {
      setNewPin(""); setConfirmPin("");
      if (err instanceof ApiError && err.status === 403) {
        setError("Current PIN was incorrect."); setCurrentPin(""); setStep("current");
      } else {
        setError("Couldn't save PIN — try again."); setStep("new");
      }
    } finally {
      setSaving(false);
    }
  }

  const stepCopy: Record<Step, string> = {
    current: `Enter your current ${label.toLowerCase()}`,
    new: isChange ? `Enter a new ${label.toLowerCase()}` : `Choose a ${label.toLowerCase()}`,
    confirm: `Confirm your new ${label.toLowerCase()}`,
  };

  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent className="max-w-xs">
        <DialogHeader>
          <DialogTitle className="font-mono text-sm uppercase tracking-wide">
            {isChange ? `Change ${label}` : `Set ${label}`}
          </DialogTitle>
          <DialogDescription className="font-mono text-xs">{stepCopy[step]}</DialogDescription>
        </DialogHeader>
        <div className="py-4">
          {step === "current" && (
            <PinInput value={currentPin} onChange={setCurrentPin} onComplete={handleCurrentComplete} disabled={saving} error={!!error} autoFocus />
          )}
          {step === "new" && (
            <PinInput value={newPin} onChange={setNewPin} onComplete={handleNewComplete} disabled={saving} error={!!error} autoFocus />
          )}
          {step === "confirm" && (
            <PinInput value={confirmPin} onChange={setConfirmPin} onComplete={handleConfirmComplete} disabled={saving} error={!!error} autoFocus />
          )}
        </div>
        {error && <p className="text-destructive font-mono text-xs text-center -mt-2">{error}</p>}
        <DialogFooter>
          <Button variant="ghost" size="sm" className="font-mono text-xs" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          {saving && (
            <div className="flex items-center gap-1.5 text-xs font-mono text-muted-foreground">
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Saving...
            </div>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
