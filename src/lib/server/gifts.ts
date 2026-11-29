import type { CardTheme, GiftAsset, GiftEvent, GiftStatus, PublicGift, SenderGift } from "@/lib/shared/types";
import { fromUnits, gte, isPositive, subtract, toUnits, truncate } from "@/lib/shared/decimal";
import { creatingUser } from "./capacity";
import { getGiftAsset, getPrice, getUsdc, GIFT_CHAIN } from "./catalog";
import { deriveSignerKey, hashToken, hmac, randomId, randomToken, stamp } from "./crypto";
import { env } from "./env";
import { AppError, notFound } from "./errors";
import { gateway, isGatewayError, type Balance } from "./gateway";
import { BusyError, getStore, withLock } from "./store";
import { assertSolanaAddress, ensureGatewayUser, getWallet, saveWallet, type Wallet } from "./wallets";

/**
 * A gift is a small state machine. Each gift owns one Gateway user (its wallet),
 * signed for by a key derived from the gift id. Every step is safe to run twice:
 * anything that moves funds is recorded before it is executed, and an unknown
 * outcome is settled by reading the order or transfer, never by executing again.
 *
 *   awaiting_funds -> funded -> buying -> ready -> claiming -> claimed
 *                        \__________________\-> refunding -> refunded
 *   awaiting_funds -> cancelled   (never paid)
 */

export type Gift = {
  id: string;
  mode: "live" | "demo";
  status: GiftStatus;
  createdAt: string;
  updatedAt: string;
  asset: GiftAsset;
  amountUsd: string;
  senderName: string;
  recipientName: string;
  message: string;
  theme: CardTheme;
  claimHash: string;
  manageHash: string;
  gatewayUserId?: string;
  depositAddress?: string;
  fundingDeadline: string;
  expiresAt?: string;
  funded?: { amountUsdc: string; at: string };
  order?: {
    id: string;
    placedAt: string;
    status: string;
    executedQty?: string;
    vwap?: string;
    fee?: string;
    explorerUrl?: string;
  };
  buyAttempts: number;
  nextAttemptAt?: number;
  shares?: string;
  claim?: {
    walletId: string;
    address: string;
    transferId?: string;
    startedAt: string;
    completedAt?: string;
    explorerUrl?: string;
  };
  refundAddress?: string;
  refund?: {
    to: string;
    reason: "cancelled" | "expired";
    requestedAt: string;
    sellOrderId?: string;
    sellPlacedAt?: string;
    sellAttempts: number;
    sellDone?: boolean;
    transferId?: string;
    transferStartedAt?: string;
    amountUsdc?: string;
    explorerUrl?: string;
    completedAt?: string;
  };
  notice?: string;
  events: GiftEvent[];
};

export type CreateGiftInput = {
  assetId: string;
  amountUsd: number;
  senderName: string;
  recipientName: string;
  message: string;
  theme: CardTheme;
  mode: "live" | "demo";
};

const OPEN_SET = "gifts:open";
const TERMINAL: GiftStatus[] = ["claimed", "refunded", "cancelled"];
const MIN_ORDER_USDC = "1";
/** True Markets refuses any transfer worth less than this, whatever the asset. Found on the live Gateway; not in the docs. */
const MIN_TRANSFER_USD = 5;
/** So nothing is bought that could not be handed over: the first payment must clear the transfer minimum with room for the fee. */
const MIN_FUND_USDC = "6";
const TOO_SMALL = "This gift is too small to hand over yet:";
const DEMO_BUY_MS = 2500;
const STALE_UNSIGNED_MS = 150_000;

const now = () => new Date().toISOString();

function log(gift: Gift, type: string, detail?: string, link?: string) {
  gift.events.push({ at: now(), type, detail, link });
  if (gift.events.length > 40) gift.events.splice(0, gift.events.length - 40);
}

async function save(gift: Gift) {
  gift.updatedAt = now();
  const store = getStore();
  await store.set(`gift:${gift.id}`, gift);
  if (TERMINAL.includes(gift.status)) await store.setRemove(OPEN_SET, gift.id);
}

export async function loadGift(id: string): Promise<Gift | null> {
  return getStore().get<Gift>(`gift:${id}`);
}

/** The claim link is derived from the manage link, so neither secret is stored. */
export function claimTokenFor(manageToken: string): string {
  return hmac(manageToken, "unwrap-claim-link").slice(0, 27);
}

function signerFor(gift: Gift) {
  const seed = env.signerSeed;
  if (!seed) throw new AppError("not_configured", "Live gifts are not configured on this server.", 503);
  return deriveSignerKey(seed, `gift:${gift.id}`);
}

/* ---------- creating ---------- */

export async function createGift(input: CreateGiftInput): Promise<{ gift: Gift; manageToken: string }> {
  const asset = await getGiftAsset(input.assetId);
  if (!asset) throw new AppError("unknown_asset", "That stock is not available to gift.");
  if (input.mode === "live" && !env.liveEnabled) {
    throw new AppError("not_configured", "Live gifts are not switched on here yet. Try a demo gift.", 503);
  }

  const id = randomId(14);
  const manageToken = randomToken(20);
  const claimToken = claimTokenFor(manageToken);
  const created = Date.now();
  const gift: Gift = {
    id,
    mode: input.mode,
    status: "awaiting_funds",
    createdAt: new Date(created).toISOString(),
    updatedAt: new Date(created).toISOString(),
    asset,
    amountUsd: input.amountUsd.toFixed(2),
    senderName: input.senderName,
    recipientName: input.recipientName,
    message: input.message,
    theme: input.theme,
    claimHash: hashToken(claimToken),
    manageHash: hashToken(manageToken),
    fundingDeadline: new Date(created + env.fundingWindowHours * 3600_000).toISOString(),
    buyAttempts: 0,
    events: [],
  };

  if (gift.mode === "live") {
    // The gift gets its own wallet: a Gateway user whose signer key only this gift uses.
    const user = await creatingUser(() => gateway.createUser(`gift_${id}`, signerFor(gift).publicKey));
    const solana = user.wallets.find((wallet) => wallet.chain_family === GIFT_CHAIN);
    if (!solana) throw new AppError("wallet_pending", "The gift wallet is still being created. Try again.", 503);
    gift.gatewayUserId = user.user_id;
    gift.depositAddress = solana.address;
  } else {
    gift.depositAddress = "DEMo1111111111111111111111111111111111111111";
  }
  log(gift, "created", `${asset.name} gift for ${input.recipientName}`);

  const store = getStore();
  await store.set(`gift:${id}`, gift);
  await store.set(`claim:${gift.claimHash}`, id);
  await store.set(`manage:${gift.manageHash}`, id);
  await store.setAdd(OPEN_SET, id);
  return { gift, manageToken };
}

export async function giftByManageToken(token: string): Promise<Gift> {
  const id = await getStore().get<string>(`manage:${hashToken(token)}`);
  const gift = id ? await loadGift(id) : null;
  if (!gift) throw notFound("That gift");
  return gift;
}

export async function giftByClaimToken(token: string): Promise<Gift> {
  const id = await getStore().get<string>(`claim:${hashToken(token)}`);
  const gift = id ? await loadGift(id) : null;
  if (!gift) throw notFound("That gift");
  return gift;
}

/* ---------- advancing ---------- */

function balanceOf(balances: Balance[], assetId: string): string {
  return balances.find((row) => row.asset_id === assetId)?.available ?? "0";
}

function describe(error: unknown): string {
  if (isGatewayError(error)) {
    if (error.code === "country_restricted") return "True Markets does not offer this stock from the server's region.";
    if (error.code === "amount_below_minimum") return `True Markets cannot move less than $${MIN_TRANSFER_USD} at a time. Send more USDC to this gift's address to bring it above that.`;
    return `${error.message}${error.requestId ? ` (request ${error.requestId})` : ""}`;
  }
  return error instanceof Error ? error.message : String(error);
}

async function stepAwaitingFunds(gift: Gift) {
  if (gift.mode === "demo") return; // a demo gift waits for the "simulate payment" button
  const usdc = await getUsdc();
  const balances = await gateway.balances(gift.gatewayUserId!);
  const available = balanceOf(balances, usdc.id);
  if (gte(available, MIN_FUND_USDC, 6)) {
    gift.funded = { amountUsdc: available, at: now() };
    gift.status = "funded";
    log(gift, "funded", `${available} USDC arrived`);
    // Remember who paid, so an unclaimed gift can be refunded without asking.
    try {
      const transfers = await gateway.listTransfers(gift.gatewayUserId!);
      const inbound = transfers.find((transfer) => transfer.direction === "in" && transfer.asset_id === usdc.id);
      if (inbound?.from && !gift.refundAddress) gift.refundAddress = inbound.from;
    } catch {
      /* best effort: the giver can still enter a refund address */
    }
    return;
  }
  if (isPositive(available)) {
    gift.notice = `${available} USDC has arrived. True Markets cannot move less than $${MIN_TRANSFER_USD}, so the gift needs at least $${MIN_FUND_USDC}: send the rest to the same address.`;
    return;
  }
  if (Date.now() > Date.parse(gift.fundingDeadline)) {
    gift.status = "cancelled";
    log(gift, "cancelled", "No payment arrived in time");
  }
}

async function stepBuy(gift: Gift) {
  if (gift.mode === "demo") {
    const { price } = await getPrice(gift.asset.symbol);
    if (!price) {
      gift.notice = "Waiting for a live price for this stock.";
      return;
    }
    const shares = truncate((Number(gift.amountUsd) / price).toFixed(10), 8);
    gift.order = { id: `demo-${gift.id}`, placedAt: now(), status: "pending", executedQty: shares, vwap: price.toFixed(2), fee: "0" };
    gift.status = "buying";
    gift.notice = undefined;
    log(gift, "order_placed", `Simulated market buy at $${price.toFixed(2)}`);
    return;
  }

  if (gift.nextAttemptAt && Date.now() < gift.nextAttemptAt) return;
  const userId = gift.gatewayUserId!;
  const usdc = await getUsdc();
  const available = balanceOf(await gateway.balances(userId), usdc.id);
  if (!gte(available, MIN_ORDER_USDC, 6)) {
    gift.notice = "The payment is smaller than the $1 minimum order.";
    return;
  }

  // Spend everything that arrived. If True Markets adds its fee on top, step down until the order fits.
  const candidates = [truncate(available, 6)];
  try {
    const quote = await gateway.quote(userId, { asset_id: gift.asset.id, qty: available, qty_unit: "quote", side: "buy" });
    if (isPositive(quote.fee)) candidates.push(truncate(subtract(subtract(available, quote.fee, 6), "0.01", 6), 2));
  } catch {
    /* the quote is only a hint */
  }
  candidates.push(truncate((Number(available) * 0.99).toFixed(6), 2), truncate((Number(available) * 0.97).toFixed(6), 2));

  try {
    for (const qty of candidates) {
      if (!gte(qty, MIN_ORDER_USDC, 6)) continue;
      const order = await gateway.createOrder(userId, {
        asset_id: gift.asset.id,
        qty,
        qty_unit: "quote",
        side: "buy",
        type: "market",
      });
      if (!order.order_id || !order.payloads?.length) {
        gift.notice = order.quote?.issues?.join(", ") || "True Markets could not price the order.";
        continue; // nothing was created, so trying a smaller size is safe
      }
      // Record the order before executing, so a crash here is settled by reading it.
      gift.order = { id: order.order_id, placedAt: now(), status: "initialized" };
      gift.status = "buying";
      gift.notice = undefined;
      log(gift, "order_placed", `Market buy for ${qty} USDC of ${gift.asset.symbol}`);
      await save(gift);

      const signer = signerFor(gift);
      const signatures = order.payloads.map((payload) => stamp(signer, payload.payload));
      try {
        const executed = await gateway.executeOrder(userId, order.order_id, signatures);
        gift.order.status = executed.status;
      } catch (error) {
        if (isGatewayError(error) && error.code === "quote_stale") {
          gift.order = undefined;
          gift.status = "funded";
          log(gift, "retry", "The quote expired before the order landed");
          return;
        }
        if (isGatewayError(error) && (error.outcomeUnknown || error.status === 409)) return; // settled by stepBuying
        throw error;
      }
      return;
    }
    throw new Error(gift.notice || "The order could not be placed.");
  } catch (error) {
    gift.buyAttempts += 1;
    gift.status = "funded";
    gift.order = undefined;
    gift.notice = `The buy has not gone through yet: ${describe(error)}`;
    gift.nextAttemptAt = Date.now() + Math.min(30_000 * 2 ** (gift.buyAttempts - 1), 15 * 60_000);
    log(gift, "buy_failed", describe(error));
  }
}

/**
 * A wrapped gift can be topped up: USDC that arrives later buys more of the same stock.
 * It is also how a gift that has fallen under the transfer minimum becomes deliverable again.
 */
async function stepReady(gift: Gift) {
  if (gift.mode !== "live") return;
  const usdc = await getUsdc();
  const balances = await gateway.balances(gift.gatewayUserId!);
  const extra = balanceOf(balances, usdc.id);
  if (gte(extra, MIN_ORDER_USDC, 6)) {
    const total = fromUnits(toUnits(gift.funded?.amountUsdc || "0", 6) + toUnits(extra, 6), 6);
    gift.funded = { amountUsdc: total, at: gift.funded?.at || now() };
    gift.status = "funded";
    gift.nextAttemptAt = undefined;
    log(gift, "topped_up", `${extra} more USDC arrived`);
    return stepBuy(gift);
  }
  const held = balanceOf(balances, gift.asset.id);
  const { price } = await getPrice(gift.asset.symbol);
  const worth = price ? Number(held) * price : null;
  if (worth !== null && worth < MIN_TRANSFER_USD * 1.02) {
    gift.notice = `${TOO_SMALL} it is worth about $${worth.toFixed(2)}, and True Markets cannot move less than $${MIN_TRANSFER_USD}. Send $5 or more of USDC on Solana to ${gift.depositAddress} and it is added to the gift.`;
  } else if (gift.notice?.startsWith(TOO_SMALL)) {
    gift.notice = undefined;
  }
}

function markReady(gift: Gift, shares: string) {
  gift.shares = shares;
  gift.status = "ready";
  gift.expiresAt = new Date(Date.now() + env.claimWindowDays * 86400_000).toISOString();
  gift.notice = undefined;
  log(gift, "ready", `${shares} ${gift.asset.symbol} is wrapped and waiting`, gift.order?.explorerUrl);
}

async function stepBuying(gift: Gift) {
  if (!gift.order) {
    gift.status = "funded";
    return;
  }
  if (gift.mode === "demo") {
    if (Date.now() - Date.parse(gift.order.placedAt) >= DEMO_BUY_MS) {
      gift.order.status = "complete";
      markReady(gift, gift.order.executedQty!);
    }
    return;
  }
  const order = await gateway.getOrder(gift.gatewayUserId!, gift.order.id);
  gift.order.status = order.status;
  if (order.status === "complete") {
    gift.order.executedQty = order.executed_qty;
    gift.order.vwap = order.executed_vwap;
    gift.order.fee = order.fee;
    gift.order.explorerUrl = order.explorer_url;
    // The wallet balance is the truth about what can be handed over.
    const held = balanceOf(await gateway.balances(gift.gatewayUserId!), gift.asset.id);
    markReady(gift, isPositive(held) ? held : order.executed_qty || "0");
    return;
  }
  const age = Date.now() - Date.parse(gift.order.placedAt);
  if (order.status === "failed" || order.status === "canceled" || (order.status === "initialized" && age > STALE_UNSIGNED_MS)) {
    gift.buyAttempts += 1;
    log(gift, "buy_failed", order.failure_reason || `The order ended ${order.status}`);
    gift.order = undefined;
    gift.status = "funded";
    gift.nextAttemptAt = Date.now() + 15_000;
  }
}

async function finishClaim(gift: Gift, explorerUrl?: string | null, received?: string | null) {
  // True Markets takes its transfer fee out of what is sent: record what actually arrived.
  if (received && isPositive(received)) gift.shares = received;
  gift.status = "claimed";
  gift.claim!.completedAt = now();
  gift.claim!.explorerUrl = explorerUrl ?? undefined;
  log(gift, "claimed", `${gift.shares} ${gift.asset.symbol} delivered`, explorerUrl ?? undefined);
  const wallet = await getWallet(gift.claim!.walletId);
  if (wallet && !wallet.gifts.some((entry) => entry.giftId === gift.id)) {
    wallet.gifts.unshift({
      giftId: gift.id,
      at: gift.claim!.completedAt!,
      senderName: gift.senderName,
      assetId: gift.asset.id,
      ticker: gift.asset.ticker,
      shares: gift.shares || "0",
      demo: gift.mode === "demo",
      link: explorerUrl ?? null,
    });
    if (gift.mode === "demo") {
      const held = wallet.demo.holdings[gift.asset.id] || "0";
      wallet.demo.holdings[gift.asset.id] = fromUnits(toUnits(held, 8) + toUnits(gift.shares || "0", 8), 8);
    }
    await saveWallet(wallet);
  }
}

async function stepClaiming(gift: Gift) {
  const claim = gift.claim;
  if (!claim?.transferId) {
    gift.status = "ready";
    gift.claim = undefined;
    return;
  }
  const transfer = await gateway.getTransfer(gift.gatewayUserId!, claim.transferId);
  if (transfer.status === "completed") return finishClaim(gift, transfer.explorer_url, transfer.received);
  const age = Date.now() - Date.parse(claim.startedAt);
  if (transfer.status === "failed" || (transfer.status === "awaiting_signature" && age > STALE_UNSIGNED_MS)) {
    log(gift, "claim_failed", transfer.failure_reason || "The transfer did not go through");
    gift.status = "ready";
    gift.claim = undefined;
  }
}

async function stepRefunding(gift: Gift) {
  const refund = gift.refund!;
  if (gift.mode === "demo") {
    gift.status = "refunded";
    refund.completedAt = now();
    refund.amountUsdc = gift.amountUsd;
    log(gift, "refunded", "Demo gift cancelled. No money moved.");
    return;
  }
  const userId = gift.gatewayUserId!;
  const usdc = await getUsdc();
  const signer = signerFor(gift);

  // A: turn any stock back into USDC.
  if (!refund.sellDone) {
    if (refund.sellOrderId) {
      const order = await gateway.getOrder(userId, refund.sellOrderId);
      const age = Date.now() - Date.parse(refund.sellPlacedAt || refund.requestedAt);
      if (order.status === "complete") refund.sellDone = true;
      else if (order.status === "failed" || order.status === "canceled" || (order.status === "initialized" && age > STALE_UNSIGNED_MS)) {
        refund.sellOrderId = undefined;
        refund.sellAttempts += 1;
      } else return; // still settling
    }
    if (!refund.sellDone) {
      const held = balanceOf(await gateway.balances(userId), gift.asset.id);
      if (!isPositive(held)) refund.sellDone = true;
      else if (refund.sellAttempts >= 3) {
        // The stock could not be sold (for example it is worth under the $1 minimum). Send it as it is.
        if (!refund.transferId) {
          const transfer = await gateway.createTransfer(userId, { asset_id: gift.asset.id, qty: held, to: refund.to });
          refund.transferId = transfer.id;
          refund.transferStartedAt = now();
          await save(gift);
          await gateway.executeTransfer(userId, transfer.id, transfer.payloads.map((p) => stamp(signer, p.payload)));
          refund.transferId = undefined;
          log(gift, "refund_in_kind", `${held} ${gift.asset.symbol} sent back unsold`);
        }
        return;
      } else {
        const order = await gateway.createOrder(userId, { asset_id: gift.asset.id, qty: held, qty_unit: "base", side: "sell", type: "market" });
        if (!order.order_id || !order.payloads?.length) {
          refund.sellAttempts += 1;
          gift.notice = order.quote?.issues?.join(", ") || "The stock could not be sold yet.";
          return;
        }
        refund.sellOrderId = order.order_id;
        refund.sellPlacedAt = now();
        log(gift, "refund_sell", `Selling ${held} ${gift.asset.symbol}`);
        await save(gift);
        try {
          const executed = await gateway.executeOrder(userId, order.order_id, order.payloads.map((p) => stamp(signer, p.payload)));
          if (executed.status === "complete") refund.sellDone = true;
          else return;
        } catch (error) {
          if (isGatewayError(error) && error.code === "quote_stale") {
            refund.sellOrderId = undefined;
            return;
          }
          if (isGatewayError(error) && (error.outcomeUnknown || error.status === 409)) return;
          throw error;
        }
      }
    }
  }

  // B: send the USDC back.
  if (refund.transferId) {
    const transfer = await gateway.getTransfer(userId, refund.transferId);
    const age = Date.now() - Date.parse(refund.transferStartedAt || refund.requestedAt);
    if (transfer.status === "completed") {
      refund.explorerUrl = transfer.explorer_url ?? undefined;
      refund.amountUsdc = transfer.sent || transfer.qty;
    } else if (transfer.status === "failed" || (transfer.status === "awaiting_signature" && age > STALE_UNSIGNED_MS)) {
      refund.transferId = undefined;
      return;
    } else return;
  } else {
    const available = balanceOf(await gateway.balances(userId), usdc.id);
    if (isPositive(available)) {
      const transfer = await gateway.createTransfer(userId, { asset_id: usdc.id, qty: available, to: refund.to });
      refund.transferId = transfer.id;
      refund.transferStartedAt = now();
      refund.amountUsdc = available;
      await save(gift);
      try {
        const done = await gateway.executeTransfer(userId, transfer.id, transfer.payloads.map((p) => stamp(signer, p.payload)));
        if (done.status !== "completed") return;
        refund.explorerUrl = done.explorer_url ?? undefined;
      } catch (error) {
        if (isGatewayError(error) && (error.outcomeUnknown || error.status === 409)) return;
        refund.transferId = undefined;
        throw error;
      }
    } else if (!refund.amountUsdc) {
      refund.amountUsdc = "0";
    }
  }

  gift.status = "refunded";
  refund.completedAt = now();
  gift.notice = undefined;
  log(gift, "refunded", `${refund.amountUsdc} USDC sent back`, refund.explorerUrl);
}

async function step(gift: Gift): Promise<void> {
  switch (gift.status) {
    case "awaiting_funds":
      await stepAwaitingFunds(gift);
      if ((gift.status as GiftStatus) === "funded") await stepBuy(gift);
      return;
    case "funded":
      return stepBuy(gift);
    case "buying":
      return stepBuying(gift);
    case "ready":
      if (gift.expiresAt && Date.now() > Date.parse(gift.expiresAt)) {
        if (gift.refundAddress) {
          gift.refund = { to: gift.refundAddress, reason: "expired", requestedAt: now(), sellAttempts: 0 };
          gift.status = "refunding";
          log(gift, "expired", "Nobody claimed the gift in time. Refunding the giver.");
          return stepRefunding(gift);
        }
        gift.notice = "This gift expired unclaimed. Add a refund address to get your money back.";
        return;
      }
      return stepReady(gift);
    case "claiming":
      return stepClaiming(gift);
    case "refunding":
      return stepRefunding(gift);
    default:
      return;
  }
}

/**
 * Move a gift forward by at most one stage. Called whenever someone looks at the
 * gift, and by the scheduled sweep. If another request holds the gift, the caller
 * just gets the current state.
 */
export async function advanceGift(id: string): Promise<Gift> {
  try {
    return await withLock(`gift:${id}`, async () => {
      const gift = await loadGift(id);
      if (!gift) throw notFound("That gift");
      if (TERMINAL.includes(gift.status)) return gift;
      const before = JSON.stringify(gift);
      try {
        await step(gift);
      } catch (error) {
        gift.notice = describe(error);
      }
      if (JSON.stringify(gift) !== before) await save(gift);
      return gift;
    });
  } catch (error) {
    if (error instanceof BusyError) {
      const gift = await loadGift(id);
      if (gift) return gift;
    }
    throw error;
  }
}

/* ---------- giver actions ---------- */

export async function simulatePayment(manageToken: string): Promise<Gift> {
  const { id } = await giftByManageToken(manageToken);
  await withLock(`gift:${id}`, async () => {
    const gift = (await loadGift(id))!;
    if (gift.mode !== "demo") throw new AppError("live_gift", "Only demo gifts can be paid with pretend money.");
    if (gift.status !== "awaiting_funds") return;
    gift.funded = { amountUsdc: gift.amountUsd, at: now() };
    gift.status = "funded";
    log(gift, "funded", `${gift.amountUsd} demo dollars arrived`);
    await save(gift);
  }, 30, 5000);
  return advanceGift(id);
}

export async function requestRefund(manageToken: string, to?: string): Promise<Gift> {
  const { id } = await giftByManageToken(manageToken);
  await withLock(`gift:${id}`, async () => {
    const gift = (await loadGift(id))!;
    if (gift.status === "refunding" || gift.status === "refunded" || gift.status === "cancelled") return;
    if (gift.status === "claimed" || gift.status === "claiming") throw new AppError("already_claimed", "This gift has already been claimed.", 409);
    if (gift.status === "buying") throw new AppError("busy", "The stock is being bought right now. Try again in a minute.", 409);

    if (gift.status === "awaiting_funds") {
      let paid = false;
      if (gift.mode === "live") {
        const usdc = await getUsdc();
        paid = isPositive(balanceOf(await gateway.balances(gift.gatewayUserId!), usdc.id));
      }
      if (!paid) {
        gift.status = "cancelled";
        log(gift, "cancelled", "Cancelled before any payment");
        await save(gift);
        return;
      }
    }

    const address = to ? assertSolanaAddress(to) : gift.refundAddress;
    if (!address && gift.mode === "live") throw new AppError("need_address", "Enter the Solana address the refund should go to.");
    gift.refundAddress = address;
    gift.refund = { to: address || "demo", reason: "cancelled", requestedAt: now(), sellAttempts: 0 };
    gift.status = "refunding";
    log(gift, "refund_requested", "The giver cancelled the gift");
    await save(gift);
  }, 30, 5000);
  return advanceGift(id);
}

/* ---------- recipient actions ---------- */

export async function claimGift(claimToken: string, wallet: Wallet): Promise<Gift> {
  const { id } = await giftByClaimToken(claimToken);
  // Settle anything in flight first (for example a claim whose response was lost).
  let gift = await advanceGift(id);
  if (gift.status === "claimed") {
    if (gift.claim?.walletId === wallet.id) return gift;
    throw new AppError("already_claimed", "This gift has already been claimed.", 409);
  }

  if (gift.mode === "live") wallet = await ensureGatewayUser(wallet);

  return withLock(`gift:${id}`, async () => {
    gift = (await loadGift(id))!;
    if (gift.status === "claimed") {
      if (gift.claim?.walletId === wallet.id) return gift;
      throw new AppError("already_claimed", "This gift has already been claimed.", 409);
    }
    if (gift.status === "claiming") {
      if (gift.claim?.walletId === wallet.id) return gift;
      throw new AppError("already_claimed", "This gift is being claimed on another device.", 409);
    }
    if (gift.status !== "ready") {
      const reasons: Partial<Record<GiftStatus, string>> = {
        awaiting_funds: "This gift has not been paid for yet.",
        funded: "This gift is still being wrapped. Try again in a minute.",
        buying: "This gift is still being wrapped. Try again in a minute.",
        refunding: "The giver cancelled this gift.",
        refunded: "The giver cancelled this gift.",
        cancelled: "This gift was cancelled.",
      };
      throw new AppError("not_ready", reasons[gift.status] || "This gift cannot be claimed right now.", 409);
    }
    if (gift.expiresAt && Date.now() > Date.parse(gift.expiresAt)) {
      throw new AppError("expired", "This gift expired before it was claimed.", 410);
    }

    if (gift.mode === "demo") {
      gift.claim = { walletId: wallet.id, address: "demo", startedAt: now() };
      await finishClaim(gift, null);
      await save(gift);
      return gift;
    }

    const userId = gift.gatewayUserId!;
    const held = balanceOf(await gateway.balances(userId), gift.asset.id);
    if (!isPositive(held)) throw new AppError("empty", "This gift's wallet is empty. Ask the giver to check it.", 409);

    const transfer = await gateway.createTransfer(userId, { asset_id: gift.asset.id, qty: held, to: wallet.solanaAddress! }).catch((error) => {
      if (isGatewayError(error) && error.code === "amount_below_minimum") {
        throw new AppError("below_minimum", `This gift is worth a little under $${MIN_TRANSFER_USD}, the smallest amount True Markets can move. Ask the giver to top it up, then claim it again. Nothing is lost.`, 409);
      }
      throw error;
    });
    // Record the transfer before executing it. From here the claim is settled by reading it.
    gift.status = "claiming";
    gift.shares = held;
    gift.claim = { walletId: wallet.id, address: wallet.solanaAddress!, transferId: transfer.id, startedAt: now() };
    log(gift, "claim_started", `Sending ${held} ${gift.asset.symbol} to the recipient's wallet`);
    await save(gift);

    const signer = signerFor(gift);
    try {
      const done = await gateway.executeTransfer(userId, transfer.id, transfer.payloads.map((p) => stamp(signer, p.payload)));
      if (done.status === "completed") await finishClaim(gift, done.explorer_url, done.received);
      else if (done.status === "failed") {
        gift.status = "ready";
        gift.claim = undefined;
        await save(gift);
        throw new AppError("transfer_failed", "The transfer did not go through. Nothing was lost. Try again.", 502);
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (isGatewayError(error) && (error.outcomeUnknown || error.status === 409)) {
        await save(gift);
        return gift; // still "claiming"; the page keeps checking
      }
      gift.status = "ready";
      gift.claim = undefined;
      log(gift, "claim_failed", describe(error));
      await save(gift);
      throw error;
    }
    await save(gift);
    return gift;
  }, 120, 8000);
}

/* ---------- views ---------- */

export async function toPublic(gift: Gift): Promise<PublicGift> {
  const { price } = await getPrice(gift.asset.symbol);
  const hasShares = gift.shares && ["ready", "claiming", "claimed"].includes(gift.status);
  return {
    mode: gift.mode,
    status: gift.status,
    asset: gift.asset,
    senderName: gift.senderName,
    recipientName: gift.recipientName,
    message: gift.message,
    theme: gift.theme,
    createdAt: gift.createdAt,
    expiresAt: gift.expiresAt ?? null,
    shares: hasShares ? gift.shares! : null,
    costUsd: gift.funded?.amountUsdc ?? null,
    valueUsd: hasShares && price ? Number(gift.shares) * price : null,
    price,
    claimedAt: gift.claim?.completedAt ?? null,
    claimExplorerUrl: gift.claim?.explorerUrl ?? null,
  };
}

export async function toSender(gift: Gift, manageToken: string, origin: string): Promise<SenderGift> {
  const usdc = await getUsdc().catch(() => ({ id: "", mint: "", decimals: 6 }));
  const base = await toPublic(gift);
  const shares = gift.shares ?? gift.order?.executedQty ?? null;
  return {
    ...base,
    shares,
    valueUsd: shares && base.price ? Number(shares) * base.price : null,
    amountUsd: gift.amountUsd,
    depositAddress: gift.depositAddress ?? null,
    depositChain: GIFT_CHAIN,
    depositAsset: { symbol: "USDC", mint: usdc.mint },
    fundedUsd: gift.funded?.amountUsdc ?? null,
    order: gift.order
      ? {
          status: gift.order.status,
          executedQty: gift.order.executedQty ?? null,
          vwap: gift.order.vwap ?? null,
          fee: gift.order.fee ?? null,
          explorerUrl: gift.order.explorerUrl ?? null,
        }
      : null,
    refund: gift.refund
      ? { to: gift.refund.to, amountUsd: gift.refund.amountUsdc ?? null, explorerUrl: gift.refund.explorerUrl ?? null }
      : null,
    refundAddressKnown: Boolean(gift.refundAddress),
    claimUrl: ["ready", "claiming", "claimed"].includes(gift.status) ? `${origin}/g/${claimTokenFor(manageToken)}` : null,
    fundingDeadline: gift.status === "awaiting_funds" ? gift.fundingDeadline : null,
    events: gift.events,
    notice: gift.notice ?? null,
  };
}

/* ---------- scheduled sweep ---------- */

/** Advance every open gift: settle late payments, finish stuck steps, refund expired gifts. */
export async function sweepGifts(limit = 200) {
  const ids = (await getStore().setMembers(OPEN_SET)).slice(0, limit);
  const summary: Record<string, number> = {};
  for (const id of ids) {
    try {
      const gift = await advanceGift(id);
      summary[gift.status] = (summary[gift.status] || 0) + 1;
    } catch {
      summary.error = (summary.error || 0) + 1;
    }
  }
  return { checked: ids.length, summary };
}
