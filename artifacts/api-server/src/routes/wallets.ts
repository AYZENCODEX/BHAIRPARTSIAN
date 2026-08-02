import { Router } from "express";
import { db, walletsTable, usersTable } from "@workspace/db";
import { eq, and, sql } from "drizzle-orm";
import { broadcastEvent } from "./events";
import { getUserFromToken, getTokenFromReq } from "../lib/auth-utils";
import { requireAuth, getRequestUser } from "../middlewares/auth";
import { sensitiveWriteLimiter } from "../middlewares/security";
import { ethers } from "ethers";
import { encryptPhrase, decryptPhrase } from "../lib/wallet-crypto";

// Public RPC endpoints — no API key required. Swap for a paid/private RPC in production.
const RPC_URLS: Record<string, string> = {
  ETH: "https://cloudflare-eth.com",
  BASE: "https://mainnet.base.org",
  MATIC: "https://polygon-rpc.com",
  BSC: "https://bsc-dataseed.binance.org",
  ARB: "https://arb1.arbitrum.io/rpc",
  OP: "https://mainnet.optimism.io",
  PLASMA: "https://rpc.plasma.to",
};

function getProvider(chain: string): ethers.JsonRpcProvider {
  const url = RPC_URLS[chain.toUpperCase()] ?? RPC_URLS.ETH;
  return new ethers.JsonRpcProvider(url);
}

const router = Router();

function formatWallet(w: typeof walletsTable.$inferSelect) {
  return {
    ...w,
    createdAt: w.createdAt.toISOString(),
    updatedAt: w.updatedAt.toISOString(),
    lastSyncedAt: w.lastSyncedAt?.toISOString() ?? null,
  };
}

// GET /wallets — list wallets for current user (or userId= for admin)
router.get("/wallets", requireAuth, async (req, res): Promise<void> => {
  const authUser = getRequestUser(req);
  if (!authUser) { res.status(401).json({ error: "Unauthorized" }); return; }

  const { userId } = req.query as Record<string, string>;
  const targetId = (authUser.role === "admin" && userId)
    ? parseInt(userId, 10)
    : authUser.userId;

  const wallets = await db.select().from(walletsTable).where(eq(walletsTable.userId, targetId));
  res.json(wallets.map(formatWallet));
});

// POST /wallets — add a new wallet
router.post("/wallets", requireAuth, async (req, res): Promise<void> => {
  const authUser = getRequestUser(req);
  if (!authUser) { res.status(401).json({ error: "Unauthorized" }); return; }

  const { address, chain, label, notes, chainId } = req.body as {
    address?: string; chain?: string; label?: string; notes?: string; chainId?: number;
  };
  if (!address) { res.status(400).json({ error: "address is required" }); return; }
  if (!isValidAddress(address, chain ?? "ETH")) {
    res.status(400).json({ error: "Invalid wallet address format" }); return;
  }

  // Check duplicate for this user
  const existing = await db.select({ id: walletsTable.id })
    .from(walletsTable)
    .where(and(eq(walletsTable.userId, authUser.userId), eq(walletsTable.address, address.toLowerCase())));
  if (existing.length > 0) {
    res.status(409).json({ error: "This wallet address is already added" }); return;
  }

  // If first wallet, make primary
  const count = await db.select({ id: walletsTable.id }).from(walletsTable).where(eq(walletsTable.userId, authUser.userId));
  const isPrimary = count.length === 0;

  const [wallet] = await db.insert(walletsTable).values({
    userId: authUser.userId,
    address: address.toLowerCase(),
    chain: (chain ?? "ETH").toUpperCase(),
    label: label?.trim() || `${(chain ?? "ETH").toUpperCase()} Wallet`,
    notes: notes?.trim() || null,
    chainId: chainId ?? getDefaultChainId(chain ?? "ETH"),
    isPrimary,
  }).returning();

  // Update user walletCount
  await db.update(usersTable)
    .set({ walletCount: count.length + 1 })
    .where(eq(usersTable.id, authUser.userId));

  broadcastEvent("wallets_updated", { action: "added", userId: authUser.userId, walletId: wallet.id });
  res.status(201).json(formatWallet(wallet));
});

// PATCH /wallets/:id — update wallet label/notes/primary
router.patch("/wallets/:id", requireAuth, async (req, res): Promise<void> => {
  const authUser = getRequestUser(req);
  if (!authUser) { res.status(401).json({ error: "Unauthorized" }); return; }

  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id, 10);
  const [existing] = await db.select().from(walletsTable)
    .where(and(eq(walletsTable.id, id), eq(walletsTable.userId, authUser.userId)));
  if (!existing) { res.status(404).json({ error: "Wallet not found" }); return; }

  const updates: Partial<typeof walletsTable.$inferInsert> = {};
  if (req.body.label !== undefined) updates.label = req.body.label;
  if (req.body.notes !== undefined) updates.notes = req.body.notes;
  if (req.body.isPrimary === true) {
    // Unset all other primaries first
    await db.update(walletsTable).set({ isPrimary: false }).where(eq(walletsTable.userId, authUser.userId));
    updates.isPrimary = true;
  }
  updates.updatedAt = new Date();

  const [updated] = await db.update(walletsTable).set(updates).where(eq(walletsTable.id, id)).returning();
  broadcastEvent("wallets_updated", { action: "updated", userId: authUser.userId, walletId: id });
  res.json(formatWallet(updated));
});

// DELETE /wallets/:id — remove wallet
router.delete("/wallets/:id", requireAuth, async (req, res): Promise<void> => {
  const authUser = getRequestUser(req);
  if (!authUser) { res.status(401).json({ error: "Unauthorized" }); return; }

  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id, 10);
  const [existing] = await db.select().from(walletsTable)
    .where(and(eq(walletsTable.id, id), eq(walletsTable.userId, authUser.userId)));
  if (!existing) { res.status(404).json({ error: "Wallet not found" }); return; }

  await db.delete(walletsTable).where(eq(walletsTable.id, id));

  // Update walletCount
  const remaining = await db.select({ id: walletsTable.id }).from(walletsTable).where(eq(walletsTable.userId, authUser.userId));
  await db.update(usersTable).set({ walletCount: remaining.length }).where(eq(usersTable.id, authUser.userId));

  // If deleted was primary, make first remaining primary
  if (existing.isPrimary && remaining.length > 0) {
    await db.update(walletsTable).set({ isPrimary: true }).where(eq(walletsTable.id, remaining[0].id));
  }

  broadcastEvent("wallets_updated", { action: "deleted", userId: authUser.userId, walletId: id });
  res.json({ success: true });
});

// POST /wallets/:id/sync — refresh on-chain data (mock for now, real integration via Cloudflare)
router.post("/wallets/:id/sync", requireAuth, async (req, res): Promise<void> => {
  const authUser = getRequestUser(req);
  if (!authUser) { res.status(401).json({ error: "Unauthorized" }); return; }

  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id, 10);
  const [wallet] = await db.select().from(walletsTable)
    .where(and(eq(walletsTable.id, id), eq(walletsTable.userId, authUser.userId)));
  if (!wallet) { res.status(404).json({ error: "Wallet not found" }); return; }

  // Fetch real data from public APIs
  const chainData = await fetchChainData(wallet.address, wallet.chain);
  const updated = await db.update(walletsTable).set({
    balance: chainData.balance,
    balanceUsd: chainData.balanceUsd,
    tokenCount: chainData.tokenCount,
    txCount: chainData.txCount,
    lastSyncedAt: new Date(),
    updatedAt: new Date(),
  }).where(eq(walletsTable.id, id)).returning();

  broadcastEvent("wallets_updated", { action: "synced", userId: authUser.userId, walletId: id });
  res.json(formatWallet(updated[0]));
});

// POST /wallets/:id/phrase — save encrypted seed phrase
router.post("/wallets/:id/phrase", requireAuth, async (req, res): Promise<void> => {
  const authUser = getRequestUser(req);
  if (!authUser) { res.status(401).json({ error: "Unauthorized" }); return; }

  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id, 10);
  const [wallet] = await db.select().from(walletsTable)
    .where(and(eq(walletsTable.id, id), eq(walletsTable.userId, authUser.userId)));
  if (!wallet) { res.status(404).json({ error: "Wallet not found" }); return; }

  const { phrase } = req.body as { phrase?: string };
  if (!phrase?.trim()) { res.status(400).json({ error: "phrase is required" }); return; }

  const encrypted = encryptPhrase(phrase.trim());
  await db.update(walletsTable).set({ encryptedPhrase: encrypted, updatedAt: new Date() }).where(eq(walletsTable.id, id));
  res.json({ success: true });
});

// GET /wallets/:id/phrase — decrypt and return seed phrase
router.get("/wallets/:id/phrase", requireAuth, async (req, res): Promise<void> => {
  const authUser = getRequestUser(req);
  if (!authUser) { res.status(401).json({ error: "Unauthorized" }); return; }

  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id, 10);
  const [wallet] = await db.select().from(walletsTable)
    .where(and(eq(walletsTable.id, id), eq(walletsTable.userId, authUser.userId)));
  if (!wallet) { res.status(404).json({ error: "Wallet not found" }); return; }
  if (!wallet.encryptedPhrase) { res.status(404).json({ error: "No phrase saved for this wallet" }); return; }

  try {
    const phrase = decryptPhrase(wallet.encryptedPhrase);
    res.json({ phrase });
  } catch {
    res.status(500).json({ error: "Failed to decrypt phrase" });
  }
});

// POST /wallets/:id/send  (alias: /wallets/:id/withdraw)
// Real withdrawal: decrypts the stored mnemonic just-in-time, signs, and
// broadcasts an on-chain transaction from the user's built-in wallet.
// Body: { to: string, amount: number, tokenContract?: string }
// - Without tokenContract: sends the chain's native asset (ETH/BNB/MATIC/etc).
// - With tokenContract: sends an ERC-20 token from that contract (e.g. USDT).
async function handleWithdraw(req: any, res: any): Promise<void> {
  const authUser = getRequestUser(req);
  if (!authUser) { res.status(401).json({ error: "Unauthorized" }); return; }

  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id, 10);
  const [wallet] = await db.select().from(walletsTable)
    .where(and(eq(walletsTable.id, id), eq(walletsTable.userId, authUser.userId)));
  if (!wallet) { res.status(404).json({ error: "Wallet not found" }); return; }
  if (!wallet.encryptedPhrase) { res.status(400).json({ error: "This wallet has no key material stored — cannot sign a withdrawal" }); return; }

  const { to, amount, tokenContract, chain: chainOverride } = req.body as { to?: string; amount?: number; tokenContract?: string; chain?: string };
  if (!to?.trim() || !ethers.isAddress(to.trim())) { res.status(400).json({ error: "A valid destination address is required" }); return; }
  if (!amount || amount <= 0) { res.status(400).json({ error: "amount must be > 0" }); return; }

  // The built-in vault wallet's address is the same on every EVM chain it
  // watches (ETH/BSC/Polygon/Plasma/Arbitrum) — let the caller pick which
  // network to broadcast the withdrawal on instead of always using the
  // wallet row's stored chain.
  const sendChain = (chainOverride?.trim() || wallet.chain).toUpperCase();
  if (!RPC_URLS[sendChain]) { res.status(400).json({ error: `Unsupported chain: ${sendChain}` }); return; }

  let signer: ethers.HDNodeWallet;
  try {
    const mnemonic = decryptPhrase(wallet.encryptedPhrase);
    signer = ethers.Wallet.fromPhrase(mnemonic).connect(getProvider(sendChain)) as ethers.HDNodeWallet;
  } catch {
    res.status(500).json({ error: "Failed to unlock wallet key material" }); return;
  }

  try {
    let tx: ethers.TransactionResponse;
    if (tokenContract?.trim()) {
      if (!ethers.isAddress(tokenContract.trim())) { res.status(400).json({ error: "Invalid token contract address" }); return; }
      const erc20 = new ethers.Contract(
        tokenContract.trim(),
        ["function transfer(address to, uint256 amount) returns (bool)", "function decimals() view returns (uint8)", "function balanceOf(address) view returns (uint256)"],
        signer
      );
      const decimals: number = await erc20.decimals();
      const value = ethers.parseUnits(String(amount), decimals);
      const onChainBal: bigint = await erc20.balanceOf(signer.address);
      if (onChainBal < value) { res.status(400).json({ error: "Insufficient token balance in this wallet" }); return; }
      tx = await erc20.transfer(to.trim(), value);
    } else {
      const value = ethers.parseEther(String(amount));
      const nativeBal = await signer.provider!.getBalance(signer.address);
      const feeData = await signer.provider!.getFeeData();
      const estGas = 21000n * (feeData.gasPrice ?? feeData.maxFeePerGas ?? 0n);
      if (nativeBal < value + estGas) { res.status(400).json({ error: "Insufficient balance to cover amount + network fee" }); return; }
      tx = await signer.sendTransaction({ to: to.trim(), value });
    }

    broadcastEvent("wallet_send", { userId: authUser.userId, walletId: id, chain: sendChain, to, amount, tokenContract: tokenContract ?? null, txHash: tx.hash });
    res.json({ success: true, status: "broadcast", chain: sendChain, txHash: tx.hash });
  } catch (err: any) {
    res.status(500).json({ error: err?.shortMessage ?? err?.message ?? "Failed to broadcast transaction" });
  }
}
router.post("/wallets/:id/send", requireAuth, sensitiveWriteLimiter, handleWithdraw);
router.post("/wallets/:id/withdraw", requireAuth, sensitiveWriteLimiter, handleWithdraw);

// GET /wallets/tokens — get AZN + USDT balances for current user
router.get("/wallets/tokens", async (req, res): Promise<void> => {
  const tokenStr = getTokenFromReq(req);
  const authUser = tokenStr ? await getUserFromToken(tokenStr) : null;
  if (!authUser) { res.status(401).json({ error: "Unauthorized" }); return; }
  const userId = authUser.userId;
  try {
    const creditsResult = await db.execute(
      sql`SELECT azn_balance, balance FROM credits WHERE user_id = ${userId}`
    );
    const credits = (creditsResult.rows[0] as Record<string, unknown>) ?? {};
    const usdtResult = await db.execute(
      sql`SELECT COALESCE(SUM(amount), 0) as usdt FROM builtin_wallet_tokens WHERE user_id = ${userId} AND symbol = 'USDT'`
    );
    const usdt = parseFloat(String((usdtResult.rows[0] as Record<string, unknown>)?.usdt ?? 0));
    res.json({
      azn: parseFloat(String(credits["azn_balance"] ?? 0)),
      credits: parseInt(String(credits["balance"] ?? 0), 10),
      usdt,
    });
  } catch { res.json({ azn: 0, credits: 0, usdt: 0 }); }
});

// POST /wallets/builtin/create — generate a REAL built-in AYZEN wallet for this user
// (EVM-compatible: same address works across ETH/BASE/MATIC/BSC/ARB/OP). The mnemonic
// is encrypted at rest (AES-256-GCM, see encryptPhrase) and stored on the wallets row,
// which is tied to this account via userId → users.username (unique). The plaintext
// mnemonic is returned exactly once, in this response, so the user can back it up —
// it is never returned again except via the explicit GET /wallets/:id/phrase reveal.
router.post("/wallets/builtin/create", async (req, res): Promise<void> => {
  const tokenStr = getTokenFromReq(req);
  const authUser = tokenStr ? await getUserFromToken(tokenStr) : null;
  if (!authUser) { res.status(401).json({ error: "Unauthorized" }); return; }
  const userId = authUser.userId;

  // One built-in wallet per user
  const hasBuiltin = (await db.execute(
    sql`SELECT id FROM wallets WHERE user_id = ${userId} AND label = ${"AYZEN Built-in Wallet"} LIMIT 1`
  )).rows.length > 0;
  if (hasBuiltin) {
    res.status(409).json({ error: "Built-in wallet already exists" }); return;
  }

  // Real EVM keypair — cryptographically random 12-word BIP-39 mnemonic → HD wallet.
  const generated = ethers.Wallet.createRandom();
  const address = generated.address.toLowerCase();
  const mnemonic = generated.mnemonic!.phrase;
  const encryptedPhrase = encryptPhrase(mnemonic);

  const count = await db.select({ id: walletsTable.id }).from(walletsTable).where(eq(walletsTable.userId, userId));
  const isPrimary = count.length === 0;

  const [wallet] = await db.insert(walletsTable).values({
    userId,
    address,
    chain: "ETH",
    label: "AYZEN Built-in Wallet",
    notes: "Real custodial EVM wallet generated by AYZEN. Deposit any EVM chain asset to this address; withdraw via /wallets/:id/withdraw.",
    chainId: 1,
    isPrimary,
    encryptedPhrase,
  }).returning();

  await db.update(usersTable).set({ walletCount: count.length + 1 }).where(eq(usersTable.id, userId));
  broadcastEvent("wallets_updated", { action: "added", userId, walletId: wallet.id });

  // mnemonic is included ONLY in this create response — the user must save it now.
  res.status(201).json({ ...formatWallet(wallet), isBuiltin: true, mnemonic });
});

// GET /wallets/ayzen-balance — all AYZEN token balances for current user
router.get("/wallets/ayzen-balance", async (req, res): Promise<void> => {
  const tokenStr = getTokenFromReq(req);
  const authUser = tokenStr ? await getUserFromToken(tokenStr) : null;
  if (!authUser) { res.status(401).json({ error: "Unauthorized" }); return; }
  const userId = authUser.userId;
  try {
    const cr = await db.execute(sql`SELECT azn_balance, balance, usdt_balance, bdt_balance, xp_balance FROM credits WHERE user_id = ${userId}`);
    const row = (cr.rows[0] as Record<string, unknown>) ?? {};
    res.json({
      azn: parseFloat(String(row.azn_balance ?? 0)),
      credits: parseInt(String(row.balance ?? 0), 10),
      usdt: parseFloat(String(row.usdt_balance ?? 0)),
      bdt: parseFloat(String(row.bdt_balance ?? 0)),
      xp: parseFloat(String(row.xp_balance ?? 0)),
    });
  } catch { res.json({ azn: 0, credits: 0, usdt: 0, bdt: 0, xp: 0 }); }
});

// GET /wallets/transfers — transfer history for current user
router.get("/wallets/transfers", async (req, res): Promise<void> => {
  const tokenStr = getTokenFromReq(req);
  const authUser = tokenStr ? await getUserFromToken(tokenStr) : null;
  if (!authUser) { res.status(401).json({ error: "Unauthorized" }); return; }
  const userId = authUser.userId;
  try {
    const result = await db.execute(sql`
      SELECT wt.*, 
        fu.username as from_username, fu.email as from_email,
        tu.username as to_username, tu.email as to_email
      FROM wallet_transfers wt
      LEFT JOIN users fu ON fu.id = wt.from_user_id
      LEFT JOIN users tu ON tu.id = wt.to_user_id
      WHERE wt.from_user_id = ${userId} OR wt.to_user_id = ${userId}
      ORDER BY wt.created_at DESC
      LIMIT 50
    `);
    res.json(result.rows);
  } catch { res.json([]); }
});

// POST /wallets/transfer — send tokens to another AYZEN user
router.post("/wallets/transfer", sensitiveWriteLimiter, async (req, res): Promise<void> => {
  const tokenStr = getTokenFromReq(req);
  const authUser = tokenStr ? await getUserFromToken(tokenStr) : null;
  if (!authUser) { res.status(401).json({ error: "Unauthorized" }); return; }
  const fromUserId = authUser.userId;
  const { toUsername, currency, amount, note } = req.body;
  if (!toUsername || !currency || !amount || amount <= 0) {
    res.status(400).json({ error: "toUsername, currency, and amount > 0 are required" }); return;
  }
  const ALLOWED = ["AZN", "USDT", "BDT", "XP"];
  if (!ALLOWED.includes(String(currency).toUpperCase())) {
    res.status(400).json({ error: `Currency must be one of: ${ALLOWED.join(", ")}` }); return;
  }
  const cur = String(currency).toUpperCase();
  const amt = parseFloat(String(amount));
  // Find target user
  const targetResult = await db.execute(sql`SELECT id, username, email FROM users WHERE username = ${toUsername} OR email = ${toUsername} LIMIT 1`);
  if (targetResult.rows.length === 0) { res.status(404).json({ error: "User not found" }); return; }
  const toUser = targetResult.rows[0] as any;
  if (toUser.id === fromUserId) { res.status(400).json({ error: "Cannot transfer to yourself" }); return; }
  // Column map
  const colMap: Record<string, string> = { AZN: "azn_balance", USDT: "usdt_balance", BDT: "bdt_balance", XP: "xp_balance" };
  const col = colMap[cur];
  // Check sender balance
  const senderRow = await db.execute(sql`SELECT ${sql.raw(col)} as bal FROM credits WHERE user_id = ${fromUserId}`);
  const senderBal = parseFloat(String((senderRow.rows[0] as any)?.bal ?? 0));
  if (senderBal < amt) { res.status(400).json({ error: `Insufficient ${cur} balance (have ${senderBal.toFixed(4)})` }); return; }
  // Deduct from sender
  await db.execute(sql.raw(`INSERT INTO credits (user_id, ${col}) VALUES (${fromUserId}, 0) ON CONFLICT (user_id) DO NOTHING`));
  await db.execute(sql.raw(`UPDATE credits SET ${col} = ${col} - ${amt} WHERE user_id = ${fromUserId}`));
  // Add to receiver
  await db.execute(sql.raw(`INSERT INTO credits (user_id, ${col}) VALUES (${toUser.id}, 0) ON CONFLICT (user_id) DO NOTHING`));
  await db.execute(sql.raw(`UPDATE credits SET ${col} = ${col} + ${amt} WHERE user_id = ${toUser.id}`));
  // Record transfer
  await db.execute(sql`INSERT INTO wallet_transfers (from_user_id, to_user_id, currency, amount, note) VALUES (${fromUserId}, ${toUser.id}, ${cur}, ${amt}, ${note ?? null})`);
  res.json({ success: true, currency: cur, amount: amt, to: toUser.username ?? toUser.email });
});

// GET /wallets/stats — aggregated stats for current user
router.get("/wallets/stats", requireAuth, async (req, res): Promise<void> => {
  const authUser = getRequestUser(req);
  if (!authUser) { res.status(401).json({ error: "Unauthorized" }); return; }

  const wallets = await db.select().from(walletsTable).where(eq(walletsTable.userId, authUser.userId));
  const totalUsd = wallets.reduce((s, w) => s + (w.balanceUsd ?? 0), 0);
  const chains = [...new Set(wallets.map(w => w.chain))];
  res.json({
    count: wallets.length,
    totalUsd,
    chains,
    primary: wallets.find(w => w.isPrimary) ?? null,
  });
});

// GET /wallets/vault-chains — networks the vault wallet watches for real-time
// deposits. The built-in wallet uses one EVM address across all of them.
router.get("/wallets/vault-chains", async (_req, res): Promise<void> => {
  const { VAULT_CHAINS } = await import("../services/deposit-watcher");
  res.json(VAULT_CHAINS.map(c => ({
    chain: c.chain,
    nativeSymbol: c.nativeSymbol,
    chainId: c.chainId,
    confirmationsRequired: c.confirmationsRequired,
    tokens: c.tokens.map(t => t.symbol),
  })));
});

// GET /wallets/deposits — recent real-time deposits across all of the user's
// wallets (pending + confirmed), newest first.
router.get("/wallets/deposits", async (req, res): Promise<void> => {
  const tokenStr = getTokenFromReq(req);
  const authUser = tokenStr ? await getUserFromToken(tokenStr) : null;
  if (!authUser) { res.status(401).json({ error: "Unauthorized" }); return; }
  try {
    const result = await db.execute(sql`
      SELECT * FROM chain_deposits WHERE user_id = ${authUser.userId} ORDER BY created_at DESC LIMIT 100
    `);
    res.json(result.rows);
  } catch { res.json([]); }
});

// GET /wallets/:id/deposits — deposit history for one wallet
router.get("/wallets/:id/deposits", requireAuth, async (req, res): Promise<void> => {
  const authUser = getRequestUser(req);
  if (!authUser) { res.status(401).json({ error: "Unauthorized" }); return; }
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id, 10);
  const [wallet] = await db.select().from(walletsTable)
    .where(and(eq(walletsTable.id, id), eq(walletsTable.userId, authUser.userId)));
  if (!wallet) { res.status(404).json({ error: "Wallet not found" }); return; }
  try {
    const result = await db.execute(sql`
      SELECT * FROM chain_deposits WHERE wallet_id = ${id} ORDER BY created_at DESC LIMIT 100
    `);
    res.json(result.rows);
  } catch { res.json([]); }
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

function isValidAddress(address: string, chain: string): boolean {
  const ch = chain.toUpperCase();
  if (["ETH", "BSC", "MATIC", "ARB", "OP", "BASE", "AVAX", "FTM", "LINEA", "ZKSYNC", "SCROLL", "PLASMA"].includes(ch)) {
    return /^0x[0-9a-fA-F]{40}$/.test(address);
  }
  if (ch === "SOL") return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address);
  if (ch === "BTC") return /^(bc1|[13])[a-zA-HJ-NP-Z0-9]{25,62}$/.test(address);
  if (ch === "TRX") return /^T[0-9A-Za-z]{33}$/.test(address);
  // Default: allow any non-empty
  return address.trim().length > 5;
}

function getDefaultChainId(chain: string): number | null {
  const map: Record<string, number> = {
    ETH: 1, BSC: 56, MATIC: 137, ARB: 42161, OP: 10, BASE: 8453,
    AVAX: 43114, FTM: 250, LINEA: 59144, ZKSYNC: 324, SCROLL: 534352, PLASMA: 9745,
  };
  return map[chain.toUpperCase()] ?? null;
}

// Chain → coingecko id, for the RPC-fallback USD estimate below.
const COINGECKO_IDS: Record<string, string> = {
  ETH: "ethereum", ARB: "ethereum", OP: "ethereum", BASE: "ethereum",
  MATIC: "matic-network", BSC: "binancecoin", PLASMA: "plasma",
};

async function fetchChainData(address: string, chain: string): Promise<{
  balance: number; balanceUsd: number; tokenCount: number; txCount: number;
}> {
  const ch = chain.toUpperCase();
  try {
    // Etherscan-compatible endpoint for native balance, where one exists.
    const apiMap: Record<string, string> = {
      ETH: "https://api.etherscan.io/api",
      MATIC: "https://api.polygonscan.com/api",
      BSC: "https://api.bscscan.com/api",
      ARB: "https://api.arbiscan.io/api",
      OP: "https://api-optimistic.etherscan.io/api",
      BASE: "https://api.basescan.org/api",
    };
    const base = apiMap[ch];
    if (base) {
      const r = await fetch(`${base}?module=account&action=balance&address=${address}&tag=latest`);
      const d = await r.json() as { status: string; result: string };
      if (d.status === "1") {
        const balance = parseInt(d.result, 10) / 1e18;
        return { balance: parseFloat(balance.toFixed(6)), balanceUsd: parseFloat((balance * (await nativePriceUsd(ch))).toFixed(2)), tokenCount: 0, txCount: 0 };
      }
    }
  } catch { /* fall through to RPC read below */ }

  // No Etherscan-clone available for this chain (e.g. PLASMA) — read the
  // balance straight from the RPC node instead.
  try {
    const provider = getProvider(ch);
    const wei = await provider.getBalance(address);
    const balance = parseFloat(ethers.formatEther(wei));
    return { balance, balanceUsd: parseFloat((balance * (await nativePriceUsd(ch))).toFixed(2)), tokenCount: 0, txCount: 0 };
  } catch { /* fallback below */ }
  return { balance: 0, balanceUsd: 0, tokenCount: 0, txCount: 0 };
}

async function nativePriceUsd(chain: string): Promise<number> {
  const id = COINGECKO_IDS[chain.toUpperCase()];
  if (!id) return 0;
  try {
    const priceR = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd`);
    const priceD = await priceR.json() as Record<string, { usd?: number }>;
    return priceD?.[id]?.usd ?? 0;
  } catch { return 0; }
}

export default router;
