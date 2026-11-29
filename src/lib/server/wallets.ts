import { createHash } from "node:crypto";
import type { Holding, PreparedAction, WalletActivity, WalletView } from "@/lib/shared/types";
import { fromUnits, isPositive, toUnits } from "@/lib/shared/decimal";
import { creatingUser } from "./capacity";
import { describeAsset, getGiftAsset, getPrice, getUsdc } from "./catalog";
import { hashToken, randomId, randomToken, verifySignature } from "./crypto";
import { env } from "./env";
import { AppError } from "./errors";
import { gateway, isGatewayError, type Transaction } from "./gateway";
import { getStore, withLock } from "./store";

/**
 * A recipient's wallet. The signer key lives on the recipient's device and is
 * registered as the Gateway user's signer_public_key, so the server can place
 * orders and transfers for them but can never sign one.
 */
export type Wallet = {
  id: string;
  publicKey: string;
  createdAt: string;
  gatewayUserId?: string;
  solanaAddress?: string;
  evmAddress?: string;
  /** Demo gifts never touch a chain; their holdings are kept here and always labelled. */
  demo: { holdings: Record<string, string>; cashUsd: string; activity: WalletActivity[] };
  gifts: {
    giftId: string;
    at: string;
    senderName: string;
    assetId: string;
    ticker: string;
    shares: string;
    demo: boolean;
    link: string | null;
  }[];
};

type PendingAction = {
  id: string;
  walletId: string;
  kind: "sell" | "withdraw";
  demo: boolean;
  assetId: string;
  qty: string;
  orderId?: string;
  transferId?: string;
  to?: string;
  payloadCount: number;
  estimateUsd?: string;
};

const SESSION_COOKIE = "unwrap_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;

export function walletIdFor(publicKey: string): string {
  return createHash("sha256").update(publicKey.toLowerCase()).digest("hex").slice(0, 24);
}

export function assertPublicKey(publicKey: unknown): string {
  if (typeof publicKey !== "string" || !/^0[23][0-9a-f]{64}$/i.test(publicKey)) {
    throw new AppError("bad_key", "That device key is not valid.");
  }
  return publicKey.toLowerCase();
}

export async function getWallet(id: string): Promise<Wallet | null> {
  return getStore().get<Wallet>(`wallet:${id}`);
}

export async function saveWallet(wallet: Wallet) {
  await getStore().set(`wallet:${wallet.id}`, wallet);
}

export async function getOrCreateWallet(publicKey: string): Promise<Wallet> {
  const id = walletIdFor(publicKey);
  const existing = await getWallet(id);
  if (existing) return existing;
  const wallet: Wallet = {
    id,
    publicKey,
    createdAt: new Date().toISOString(),
    demo: { holdings: {}, cashUsd: "0", activity: [] },
    gifts: [],
  };
  await saveWallet(wallet);
  return wallet;
}

/** Create the recipient's Gateway user, signed for by their own device key. Safe to repeat. */
export async function ensureGatewayUser(wallet: Wallet): Promise<Wallet> {
  if (wallet.gatewayUserId && wallet.solanaAddress) return wallet;
  const user = await creatingUser(() => gateway.createUser(`w_${wallet.id}`, wallet.publicKey));
  wallet.gatewayUserId = user.user_id;
  wallet.solanaAddress = user.wallets.find((w) => w.chain_family === "solana")?.address;
  wallet.evmAddress = user.wallets.find((w) => w.chain_family === "evm")?.address;
  if (!wallet.solanaAddress) throw new AppError("wallet_pending", "Your wallet is still being set up. Try again in a moment.", 503);
  await saveWallet(wallet);
  return wallet;
}

/* ---------- sessions: prove you hold the device key, get a cookie ---------- */

export async function createChallenge(publicKey: string): Promise<string> {
  const nonce = `unwrap-login:${randomToken(18)}`;
  await getStore().set(`nonce:${hashToken(nonce)}`, publicKey, 180);
  return nonce;
}

export async function redeemChallenge(publicKey: string, nonce: string, signature: string): Promise<Wallet> {
  const store = getStore();
  const key = `nonce:${hashToken(nonce)}`;
  const expected = await store.get<string>(key);
  if (!expected || expected !== publicKey) throw new AppError("bad_challenge", "That sign-in attempt expired. Try again.", 401);
  await store.del(key);
  if (!verifySignature(publicKey, nonce, signature)) throw new AppError("bad_signature", "This device could not prove it holds the wallet key.", 401);
  const wallet = await getWallet(walletIdFor(publicKey));
  if (!wallet) throw new AppError("no_wallet", "There is no wallet for this device yet.", 404);
  return wallet;
}

export async function createSession(walletId: string): Promise<string> {
  const token = randomToken(24);
  await getStore().set(`session:${hashToken(token)}`, walletId, SESSION_TTL_SECONDS);
  return token;
}

export function sessionCookie(token: string): string {
  const secure = env.isProd ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}${secure}`;
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export async function walletFromRequest(request: Request): Promise<Wallet> {
  const cookie = request.headers.get("cookie") || "";
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
  if (!match) throw new AppError("signed_out", "Open your wallet on the device you claimed your gift with.", 401);
  const walletId = await getStore().get<string>(`session:${hashToken(match[1])}`);
  const wallet = walletId ? await getWallet(walletId) : null;
  if (!wallet) throw new AppError("signed_out", "Your session expired. Open your wallet again.", 401);
  return wallet;
}

/* ---------- reading the wallet ---------- */

function activityFromTransaction(tx: Transaction): WalletActivity {
  const type = String(tx.type || "");
  const symbol = String(tx.asset_symbol || tx.base_asset || "");
  // A feed row nests the order or transfer; `asset_flow` says which way the named asset moved.
  const order = (tx.order ?? {}) as Record<string, unknown>;
  const transfer = (tx.transfer ?? {}) as Record<string, unknown>;
  const flow = String(tx.asset_flow || "");
  const side = String(order.side || tx.side || (flow === "out" ? "sell" : flow === "in" ? "buy" : ""));
  const direction = String(transfer.direction || tx.direction || flow);
  const link = typeof tx.explorer_url === "string" && tx.explorer_url ? tx.explorer_url : null;
  let kind: WalletActivity["kind"] = "other";
  let title = `${type} ${symbol}`.trim();
  if (type === "order") {
    kind = side === "sell" ? "sell" : "buy";
    title = `${side === "sell" ? "Sold" : "Bought"} ${symbol}`;
  } else if (type === "transfer") {
    kind = direction === "in" ? "deposit" : "withdraw";
    title = `${direction === "in" ? "Received" : "Sent"} ${symbol}`;
  }
  const qty = String(tx.executed_qty || tx.received || tx.sent || tx.qty || "");
  return {
    id: String(tx.id),
    at: String(tx.created_at),
    kind,
    title,
    detail: [qty, String(tx.status || "")].filter(Boolean).join(" · "),
    link,
    demo: false,
  };
}

export async function walletView(wallet: Wallet): Promise<WalletView> {
  const holdings: Holding[] = [];
  let activity: WalletActivity[] = [];

  if (wallet.gatewayUserId && env.liveEnabled) {
    const [balances, transactions] = await Promise.all([
      gateway.balances(wallet.gatewayUserId),
      gateway.transactions(wallet.gatewayUserId).catch(() => [] as Transaction[]),
    ]);
    for (const row of balances) {
      if (!isPositive(row.total) || row.venue !== "defi") continue;
      const info = row.asset_id ? await describeAsset(row.asset_id) : null;
      const stable = Boolean(row.stable ?? info?.stable);
      const price = stable ? 1 : (await getPrice(row.symbol)).price;
      const change = stable ? 0 : (await getPrice(row.symbol)).change24h;
      holdings.push({
        assetId: row.asset_id,
        symbol: row.symbol,
        ticker: info?.ticker ?? row.symbol,
        name: info?.name ?? row.name ?? row.symbol,
        icon: info?.icon ?? null,
        quantity: row.available,
        price,
        valueUsd: price === null ? null : Number(row.available) * price,
        change24h: change,
        stable,
        demo: false,
        chain: row.chain,
      });
    }
    activity = transactions.map(activityFromTransaction);
  }

  for (const [assetId, quantity] of Object.entries(wallet.demo.holdings)) {
    if (!isPositive(quantity)) continue;
    const info = await describeAsset(assetId);
    if (!info) continue;
    const { price, change24h } = await getPrice(info.symbol);
    holdings.push({
      assetId,
      symbol: info.symbol,
      ticker: info.ticker,
      name: info.name,
      icon: info.icon,
      quantity,
      price,
      valueUsd: price === null ? null : Number(quantity) * price,
      change24h,
      stable: false,
      demo: true,
      chain: info.chain,
    });
  }
  if (isPositive(wallet.demo.cashUsd)) {
    holdings.push({
      assetId: "demo-cash",
      symbol: "USDC",
      ticker: "USDC",
      name: "Demo dollars",
      icon: null,
      quantity: wallet.demo.cashUsd,
      price: 1,
      valueUsd: Number(wallet.demo.cashUsd),
      change24h: 0,
      stable: true,
      demo: true,
      chain: null,
    });
  }

  const giftActivity: WalletActivity[] = wallet.gifts.map((gift) => ({
    id: `gift-${gift.giftId}`,
    at: gift.at,
    kind: "gift",
    title: `Gift from ${gift.senderName}`,
    detail: `${Number(gift.shares).toPrecision(4).replace(/\.?0+$/, "")} ${gift.ticker}`,
    link: gift.link,
    demo: gift.demo,
  }));

  const giftLinks = new Set(giftActivity.map((entry) => entry.link).filter(Boolean));
  const merged = [...giftActivity, ...wallet.demo.activity, ...activity.filter((entry) => !entry.link || !giftLinks.has(entry.link))]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, 30);

  return {
    address: wallet.solanaAddress ?? null,
    evmAddress: wallet.evmAddress ?? null,
    holdings: holdings.sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0)),
    totalUsd: holdings.reduce((sum, holding) => sum + (holding.valueUsd ?? 0), 0),
    activity: merged,
    liveEnabled: env.liveEnabled,
  };
}

/* ---------- actions the recipient signs on their own device ---------- */

const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function assertSolanaAddress(address: unknown): string {
  if (typeof address !== "string" || !SOLANA_ADDRESS.test(address.trim())) {
    throw new AppError("bad_address", "That does not look like a Solana address.");
  }
  return address.trim();
}

async function savePending(action: PendingAction) {
  await getStore().set(`action:${action.id}`, action, 300);
}

/**
 * Step 1 of a sell: place the order with True Markets and hand the unsigned
 * payloads to the device. Nothing moves until the device signs and we execute.
 */
export async function prepareSell(wallet: Wallet, assetId: string, demo: boolean): Promise<PreparedAction> {
  const id = randomId(16);
  if (demo) {
    const quantity = wallet.demo.holdings[assetId];
    const asset = await getGiftAsset(assetId);
    if (!asset || !isPositive(quantity)) throw new AppError("nothing_to_sell", "There is nothing to sell.");
    const { price } = await getPrice(asset.symbol);
    if (!price) throw new AppError("no_price", "There is no live price for this stock right now. Try again shortly.", 503);
    const estimate = (Number(quantity) * price).toFixed(2);
    await savePending({ id, walletId: wallet.id, kind: "sell", demo: true, assetId, qty: quantity, payloadCount: 0, estimateUsd: estimate });
    return { id, kind: "sell", demo: true, payloads: [], summary: { youSend: `${quantity} ${asset.ticker}`, youGet: `$${estimate} demo dollars`, fee: null } };
  }

  if (!wallet.gatewayUserId) throw new AppError("no_wallet", "This wallet has no live holdings.");
  const balances = await gateway.balances(wallet.gatewayUserId);
  const row = balances.find((balance) => balance.asset_id === assetId);
  if (!row || !isPositive(row.available)) throw new AppError("nothing_to_sell", "There is nothing to sell.");
  const order = await gateway.createOrder(wallet.gatewayUserId, {
    asset_id: assetId,
    qty: row.available,
    qty_unit: "base",
    side: "sell",
    type: "market",
  });
  if (!order.order_id || !order.payloads?.length) {
    throw new AppError("order_rejected", order.quote?.issues?.join(", ") || "True Markets could not price this sale right now.", 422);
  }
  await savePending({ id, walletId: wallet.id, kind: "sell", demo: false, assetId, qty: row.available, orderId: order.order_id, payloadCount: order.payloads.length });
  return {
    id,
    kind: "sell",
    demo: false,
    payloads: order.payloads,
    summary: {
      youSend: `${row.available} ${row.symbol}`,
      youGet: order.quote?.qty_out ? `${order.quote.qty_out} ${order.quote.quote_asset || "USDC"}` : "USDC at the market price",
      fee: order.quote?.fee ? `${order.quote.fee} ${order.quote.fee_asset || "USDC"}` : null,
    },
  };
}

/** Step 1 of a withdrawal: send an asset from the recipient's wallet to an address they name. */
export async function prepareWithdraw(wallet: Wallet, assetId: string, to: string): Promise<PreparedAction> {
  if (!wallet.gatewayUserId) throw new AppError("demo_only", "Demo holdings cannot be withdrawn. They are not real.");
  const address = assertSolanaAddress(to);
  const balances = await gateway.balances(wallet.gatewayUserId);
  const row = balances.find((balance) => balance.asset_id === assetId);
  if (!row || !isPositive(row.available)) throw new AppError("nothing_to_send", "There is nothing to send.");
  if (row.chain !== "solana") throw new AppError("wrong_chain", "Only Solana assets can be sent to a Solana address.");
  const transfer = await gateway.createTransfer(wallet.gatewayUserId, { asset_id: assetId, qty: row.available, to: address });
  const id = randomId(16);
  await savePending({ id, walletId: wallet.id, kind: "withdraw", demo: false, assetId, qty: row.available, transferId: transfer.id, to: address, payloadCount: transfer.payloads.length });
  return {
    id,
    kind: "withdraw",
    demo: false,
    payloads: transfer.payloads,
    summary: { youSend: `${row.available} ${row.symbol}`, youGet: `Arrives at ${address.slice(0, 4)}…${address.slice(-4)}`, fee: null },
  };
}

/** Step 2: execute with the signatures the device made. */
export async function executeAction(wallet: Wallet, actionId: string, signatures: string[]) {
  return withLock(`action:${actionId}`, async () => {
    const store = getStore();
    const action = await store.get<PendingAction>(`action:${actionId}`);
    if (!action || action.walletId !== wallet.id) throw new AppError("expired", "That request expired. Start again.", 410);

    if (action.demo) {
      const fresh = (await getWallet(wallet.id)) ?? wallet;
      const quantity = fresh.demo.holdings[action.assetId];
      if (!isPositive(quantity)) throw new AppError("nothing_to_sell", "There is nothing to sell.");
      const asset = await getGiftAsset(action.assetId);
      delete fresh.demo.holdings[action.assetId];
      fresh.demo.cashUsd = fromUnits(toUnits(fresh.demo.cashUsd, 2) + toUnits(action.estimateUsd || "0", 2), 2);
      fresh.demo.activity.unshift({
        id: `demo-${action.id}`,
        at: new Date().toISOString(),
        kind: "sell",
        title: `Sold ${asset?.ticker ?? "stock"}`,
        detail: `${quantity} for $${action.estimateUsd} · demo`,
        link: null,
        demo: true,
      });
      await saveWallet(fresh);
      await store.del(`action:${actionId}`);
      return { status: "complete", link: null as string | null };
    }

    if (!wallet.gatewayUserId) throw new AppError("no_wallet", "This wallet has no live holdings.");
    if (!Array.isArray(signatures) || signatures.length !== action.payloadCount || signatures.some((s) => typeof s !== "string" || s.length > 4096)) {
      throw new AppError("bad_signatures", "The signatures did not match the request.");
    }

    try {
      if (action.kind === "sell" && action.orderId) {
        const result = await gateway.executeOrder(wallet.gatewayUserId, action.orderId, signatures);
        await store.del(`action:${actionId}`);
        const order = await gateway.getOrder(wallet.gatewayUserId, action.orderId).catch(() => null);
        return { status: order?.status ?? result.status, link: order?.explorer_url ?? null };
      }
      if (action.kind === "withdraw" && action.transferId) {
        const result = await gateway.executeTransfer(wallet.gatewayUserId, action.transferId, signatures);
        await store.del(`action:${actionId}`);
        return { status: result.status, link: result.explorer_url ?? null };
      }
    } catch (error) {
      if (isGatewayError(error)) {
        if (error.code === "quote_stale") throw new AppError("quote_stale", "The price moved before your order landed. Nothing was sold. Try again.", 409);
        if (error.code === "already_submitted" || error.status === 409) {
          await store.del(`action:${actionId}`);
          return { status: "pending", link: null as string | null };
        }
        if (error.outcomeUnknown) {
          // Never execute twice. Settle by reading what True Markets actually has.
          await store.del(`action:${actionId}`);
          const userId = wallet.gatewayUserId;
          const seen =
            action.kind === "sell" && action.orderId
              ? await gateway.getOrder(userId, action.orderId).then((order) => ({ status: order.status as string, link: order.explorer_url ?? null }), () => null)
              : action.kind === "withdraw" && action.transferId
                ? await gateway.getTransfer(userId, action.transferId).then((transfer) => ({ status: transfer.status as string, link: transfer.explorer_url ?? null }), () => null)
                : null;
          // Still unsigned on their side: the request never arrived, so nothing moved.
          if (seen && (seen.status === "initialized" || seen.status === "awaiting_signature")) {
            throw new AppError("not_sent", "The connection dropped before this reached True Markets. Nothing was sold or sent. Try again.", 503);
          }
          return seen ?? { status: "unknown", link: null as string | null };
        }
      }
      throw error;
    }
    throw new AppError("expired", "That request expired. Start again.", 410);
  });
}

export async function getUsdcInfo() {
  return getUsdc();
}
