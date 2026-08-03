/**
 * vault-sidebar.tsx
 * ─────────────────────────────────────────────
 * Second, page-local sidebar for the Vault section — distinct from the
 * top-level app sidebar. Structured into groups:
 *
 *   ACCOUNT    — Entity, Local, KYC, Game, Wallet (main vault tabs)
 *   ACCESS     — 2FA, Backup Code, Mail Hub, Wallet Hub (expandable:
 *                Overview / Wallet / Settings)
 *   ENROLLMENT — Overview (roll-up), Project (drill-down), Enroll
 *                (bulk-enroll entities into projects), Linked (graph)
 *   OTHER      — Security, Shared, Banned, Activity Log
 *
 * Mobile: collapses into a horizontal scrollable pill-nav.
 * Desktop (sm+): vertical sidebar list.
 */
import { useState, useEffect } from "react";
import { Link, useLocation, useSearch } from "wouter";
import {
  Wallet, ShieldCheck, Mail, BookKey,
  LayoutDashboard, FolderGit2, Link2,
  Share2, Ban, Lock, Home, Shield, ChevronDown, ChevronUp, ChevronRight,
  IdCard, History,
  Settings2, UserPlus, Smartphone, Gamepad2,
} from "lucide-react";
import { cn } from "@/lib/utils";

// ── ACCOUNT — main vault tabs (entity, local, kyc, game, wallet) ─────────────
const ACCOUNT_ITEMS = [
  { href: "/vault?tab=entity",  label: "Entity",  icon: Shield },
  { href: "/vault?tab=local",   label: "Local",   icon: Smartphone },
  { href: "/vault?tab=kyc",     label: "KYC",     icon: ShieldCheck },
  { href: "/vault?tab=game",    label: "Game",    icon: Gamepad2 },
  { href: "/vault?tab=wallet",  label: "Wallet",  icon: Wallet },
] as const;

// ── ACCESS — security tools (flat) ───────────────────────────────────────────
// "entity" is the only valid 2FA/Mail-Hub category that maps to the vault's
// own accounts (twitter/discord/telegram) — previously these pointed at a
// non-existent "account" category, which silently fell through to the wrong
// endpoint/filter and made entity 2FA look "not detected" even when it was
// on. See vault-2fa-category.tsx / vault-mail-category.tsx CATEGORY_META.
const ACCESS_ITEMS = [
  { href: "/vault/2fa/entity",         label: "2FA",         icon: ShieldCheck },
  { href: "/vault/backup",             label: "Backup Code", icon: BookKey },
  { href: "/vault/mail-hub/entity",    label: "Mail Hub",    icon: Mail },
] as const;

// ── ACCESS — Wallet Hub (expandable sub-category) ────────────────────────────
// Rename of the old flat "Wallet" access item (the vault entity's seed/wallet
// page) into its own sub-category with three views — same Overview/Wallet/
// Settings split that already exists inside vault-wallet-seed.tsx, just now
// addressable and highlighted per-view from the sidebar.
const WALLET_HUB_BASE = "/vault/wallet-hub";
const WALLET_HUB_GROUP = {
  label: "Wallet Hub",
  icon: Wallet,
  base: WALLET_HUB_BASE,
  children: [
    { href: `${WALLET_HUB_BASE}/overview`, label: "Overview", icon: LayoutDashboard },
    { href: `${WALLET_HUB_BASE}/wallet`,   label: "Wallet",   icon: Wallet },
    { href: `${WALLET_HUB_BASE}/settings`, label: "Settings", icon: Settings2 },
  ],
} as const;

// ── ENROLLMENT — enroll management hierarchy ─────────────────────────────────
const ENROLL_ITEMS = [
  { href: "/vault/enrollment/overview", label: "Overview", icon: LayoutDashboard },
  { href: "/vault/enrollment/project",  label: "Project",  icon: FolderGit2 },
  { href: "/vault/projects",            label: "Enroll",   icon: UserPlus },
  { href: "/vault/enrollment/linked",   label: "Linked",   icon: Link2 },
] as const;

// ── OTHER — administrative pages ─────────────────────────────────────────────
const OTHER_ITEMS = [
  { href: "/vault/security", label: "Security",     icon: Lock },
  { href: "/vault/shared",   label: "Shared",       icon: Share2 },
  { href: "/vault/banned",   label: "Banned",       icon: Ban },
  { href: "/vault/activity", label: "Activity Log", icon: History },
] as const;

// ── ALL_ITEMS — flat list for mobile scroll nav ───────────────────────────────
const ALL_ITEMS = [
  ...ACCOUNT_ITEMS,
  ...ACCESS_ITEMS,
  { href: WALLET_HUB_BASE,  label: "Wallet Hub", icon: Wallet },
  ...ENROLL_ITEMS,
  ...OTHER_ITEMS,
] as const;

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Build the full location string from wouter's split pathname + search.
 * useLocation() returns only the path ("/vault"); useSearch() returns the
 * query string ("?tab=entity" or "tab=entity" or ""). Combining them lets
 * matchHref work correctly for items like "/vault?tab=entity".
 */
function buildFullLocation(pathname: string, search: string): string {
  if (!search) return pathname;
  return `${pathname}${search.startsWith("?") ? search : `?${search}`}`;
}

function matchHref(href: string, fullLocation: string): boolean {
  if (href === fullLocation) return true;
  // Match /vault?tab=X by checking both path and query params
  if (href.includes("?")) {
    const [hPath, hQuery] = href.split("?");
    const [lPath, lQuery] = fullLocation.split("?");
    if (hPath !== lPath) return false;
    const hp = new URLSearchParams(hQuery);
    const lp = new URLSearchParams(lQuery ?? "");
    for (const [k, v] of hp.entries()) {
      if (lp.get(k) !== v) return false;
    }
    return true;
  }
  // Prefix match for path-only hrefs (e.g. "/vault/security" matches "/vault/security?...")
  return fullLocation === href || fullLocation.startsWith(`${href}?`) || fullLocation.startsWith(`${href}/`);
}

// ── Individual sidebar item ───────────────────────────────────────────────────

function SidebarItem({
  href, label, icon: Icon, active,
}: {
  href: string; label: string; icon: React.ElementType; active: boolean;
}) {
  return (
    <Link href={href}>
      <div
        className={cn(
          "flex items-center gap-2.5 px-3 py-2.5 rounded-lg font-mono text-xs uppercase tracking-wider transition-all cursor-pointer border group",
          active
            ? "bg-primary/10 text-primary border-primary/25 font-bold"
            : "text-muted-foreground/60 border-transparent hover:bg-muted/20 hover:text-foreground hover:border-border/30"
        )}
      >
        <div
          className={cn(
            "w-6 h-6 rounded-md flex items-center justify-center flex-shrink-0 transition-all",
            active
              ? "bg-primary/20 border border-primary/30"
              : "bg-muted/30 border border-transparent group-hover:bg-muted/60 group-hover:border-border/30"
          )}
        >
          <Icon className={cn("w-3.5 h-3.5", active ? "text-primary" : "text-current")} />
        </div>
        <span className="truncate">{label}</span>
      </div>
    </Link>
  );
}

// ── Labelled group of flat items ──────────────────────────────────────────────

function SidebarGroup({
  label, items, location,
}: {
  label: string;
  items: readonly { href: string; label: string; icon: React.ElementType }[];
  location: string;
}) {
  return (
    <div className="space-y-1">
      <p className="font-mono text-[9px] uppercase tracking-widest text-muted-foreground/40 px-3 pb-0.5">
        {label}
      </p>
      {items.map(item => (
        <SidebarItem
          key={item.href}
          {...item}
          active={matchHref(item.href, location)}
        />
      ))}
    </div>
  );
}

// Expandable sub-category row (currently only Wallet Hub) — parent row just
// toggles open/closed, auto-expanded whenever a child route is active.
function SidebarExpandableGroup({
  label, icon: Icon, base, children, location,
}: {
  label: string;
  icon: React.ElementType;
  base: string;
  children: readonly { href: string; label: string; icon: React.ElementType }[];
  location: string;
}) {
  const childActive = children.some(c => matchHref(c.href, location)) || location === base || location.startsWith(base + "/");
  const [open, setOpen] = useState(childActive);

  // Keep it expanded whenever navigation lands on one of its own children,
  // even if the user had previously collapsed it.
  useEffect(() => {
    if (childActive) setOpen(true);
  }, [childActive]);

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className={cn(
          "w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg font-mono text-xs uppercase tracking-wider transition-all cursor-pointer border group",
          childActive
            ? "bg-primary/10 text-primary border-primary/25 font-bold"
            : "text-muted-foreground/60 border-transparent hover:bg-muted/20 hover:text-foreground hover:border-border/30"
        )}
      >
        <div
          className={cn(
            "w-6 h-6 rounded-md flex items-center justify-center flex-shrink-0 transition-all",
            childActive
              ? "bg-primary/20 border border-primary/30"
              : "bg-muted/30 border border-transparent group-hover:bg-muted/60 group-hover:border-border/30"
          )}
        >
          <Icon className={cn("w-3.5 h-3.5", childActive ? "text-primary" : "text-current")} />
        </div>
        <span className="truncate">{label}</span>
        {open ? <ChevronUp className="ml-auto w-3.5 h-3.5 flex-shrink-0 opacity-50" /> : <ChevronDown className="ml-auto w-3.5 h-3.5 flex-shrink-0 opacity-50" />}
      </button>
      {open && (
        <div className="pl-3.5 mt-1 space-y-1 border-l border-border/20 ml-3">
          {children.map(child => (
            <Link key={child.href} href={child.href}>
              <div
                className={cn(
                  "flex items-center gap-2 px-2.5 py-2 rounded-lg font-mono text-[11px] uppercase tracking-wider transition-all cursor-pointer border group",
                  matchHref(child.href, location)
                    ? "bg-primary/10 text-primary border-primary/25 font-bold"
                    : "text-muted-foreground/50 border-transparent hover:bg-muted/20 hover:text-foreground hover:border-border/30"
                )}
              >
                <ChevronRight className="w-3 h-3 flex-shrink-0 opacity-60" />
                <span className="truncate">{child.label}</span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Mobile horizontal scrollable nav ─────────────────────────────────────────
function MobileNav({ location }: { location: string }) {
  return (
    <div className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-none -mx-0.5 px-0.5">
      {ALL_ITEMS.map(item => {
        const active = matchHref(item.href, location);
        const Icon = item.icon;
        return (
          <Link key={item.href} href={item.href}>
            <div
              className={cn(
                "flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg font-mono text-[10px] uppercase tracking-wider border flex-shrink-0 cursor-pointer transition-all",
                active
                  ? "bg-primary/10 text-primary border-primary/30 font-bold"
                  : "text-muted-foreground/60 border-border/20 hover:bg-muted/20 hover:text-foreground bg-card"
              )}
            >
              <Icon className="w-3 h-3" />
              {item.label}
            </div>
          </Link>
        );
      })}
    </div>
  );
}

export function VaultSidebar() {
  const [pathname] = useLocation();
  const search = useSearch();
  const location = buildFullLocation(pathname, search);

  return (
    <>
      {/* Mobile: horizontal scroll nav */}
      <nav aria-label="Vault sections" className="sm:hidden">
        <MobileNav location={location} />
      </nav>
      {/* Desktop: vertical sidebar */}
      <nav aria-label="Vault sections" className="hidden sm:block w-52 flex-shrink-0 space-y-4">
        <SidebarGroup label="Account"    items={ACCOUNT_ITEMS}  location={location} />
        <div className="space-y-1">
          <p className="font-mono text-[9px] uppercase tracking-widest text-muted-foreground/40 px-3 pb-0.5">
            Access
          </p>
          {ACCESS_ITEMS.map(item => (
            <SidebarItem key={item.href} {...item} active={matchHref(item.href, location)} />
          ))}
          <SidebarExpandableGroup
            label={WALLET_HUB_GROUP.label}
            icon={WALLET_HUB_GROUP.icon}
            base={WALLET_HUB_GROUP.base}
            children={WALLET_HUB_GROUP.children}
            location={location}
          />
        </div>
        <SidebarGroup label="Enrollment" items={ENROLL_ITEMS}  location={location} />
        <SidebarGroup label="Other"      items={OTHER_ITEMS}   location={location} />
      </nav>
    </>
  );
}

// ─── Shared page shell ────────────────────────────────────────────────────────
// Keeps header spacing, icon treatment, and the sidebar + content split
// consistent across all vault sidebar pages without repeating layout markup.
export function VaultSectionPage({
  title, description, icon: Icon, children, headerExtra,
}: {
  title: string;
  description: string;
  icon: React.ElementType;
  children: React.ReactNode;
  headerExtra?: React.ReactNode;
}) {
  return (
    <div className="space-y-5 page-enter">
      <div>
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <h1 className="text-2xl font-bold font-mono tracking-tighter uppercase flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center">
              <Icon className="w-4 h-4 text-primary" />
            </div>
            {title}
          </h1>
          {headerExtra && <div className="flex-shrink-0 mt-1">{headerExtra}</div>}
        </div>
        <p className="text-muted-foreground font-mono text-xs mt-1 pl-0.5">{description}</p>
      </div>

      <div className="flex flex-col sm:flex-row gap-5 min-h-0">
        <VaultSidebar />
        <div className="flex-1 min-w-0">{children}</div>
      </div>
    </div>
  );
}

// Generic empty state used by pages that haven't loaded real data yet.
export function VaultSectionEmptyState({
  icon: Icon, title, note,
}: {
  icon: React.ElementType;
  title: string;
  note: string;
}) {
  return (
    <div className="text-center py-20 space-y-3 border border-dashed border-border/40 rounded-xl">
      <div className="w-14 h-14 rounded-2xl bg-primary/5 border border-primary/10 flex items-center justify-center mx-auto">
        <Icon className="w-6 h-6 text-primary/40" />
      </div>
      <p className="font-mono text-sm text-muted-foreground/60">{title}</p>
      <p className="font-mono text-[10px] text-muted-foreground/40 max-w-xs mx-auto leading-relaxed">{note}</p>
    </div>
  );
}
