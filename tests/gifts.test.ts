import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generateDeviceKey, signDerHex, stampPayload, type DeviceKey } from "../src/lib/client/signer-core";
import { resetCatalog } from "../src/lib/server/catalog";
import { deriveSignerKey, stamp, verifySignature, verifyStamp } from "../src/lib/server/crypto";
import { resetEnvCache } from "../src/lib/server/env";
import { AppError } from "../src/lib/server/errors";
import { resetGatewayToken } from "../src/lib/server/gateway";
import {
  advanceGift,
  claimGift,
  claimTokenFor,
  createGift,
  loadGift,
  requestRefund,
  simulatePayment,
  sweepGifts,
  toSender,
  type Gift,
} from "../src/lib/server/gifts";
import { getStore, useMemoryStore } from "../src/lib/server/store";
import {
  createChallenge,
  createSession,
  executeAction,
  getOrCreateWallet,
  getWallet,
  prepareSell,
  prepareWithdraw,
  redeemChallenge,
  walletFromRequest,
  walletView,
} from "../src/lib/server/wallets";
import { fromUnits, subtract, toUnits, truncate } from "../src/lib/shared/decimal";
import { MOCK_ASSETS, MOCK_USDC, MockGateway } from "./mock-gateway";

const APPLE = MOCK_ASSETS[0];
const PAYER = "PayerWa11et1111111111111111111111111111111111";
const mock = new MockGateway();

const input = (overrides: Partial<Parameters<typeof createGift>[0]> = {}) => ({
  assetId: APPLE.id,
  amountUsd: 10,
  senderName: "Amara",
  recipientName: "Tobi",
  message: "Happy holidays!",
  theme: "holiday" as const,
  mode: "live" as const,
  ...overrides,
});

async function patchGift(id: string, change: (gift: Gift) => void) {
  const gift = (await loadGift(id))!;
  change(gift);
  await getStore().set(`gift:${id}`, gift);
}

/** Create a live gift, pay for it, and run it until the stock is bought. */
async function readyGift(amount = "10") {
  const { gift, manageToken } = await createGift(input());
  mock.deposit(gift.depositAddress!, amount, PAYER);
  let current = await advanceGift(gift.id);
  for (let i = 0; i < 5 && current.status !== "ready"; i++) current = await advanceGift(gift.id);
  expect(current.status).toBe("ready");
  return { gift: current, manageToken, claimToken: claimTokenFor(manageToken) };
}

async function deviceWallet(): Promise<{ key: DeviceKey; wallet: Awaited<ReturnType<typeof getOrCreateWallet>> }> {
  const key = await generateDeviceKey();
  return { key, wallet: await getOrCreateWallet(key.publicKeyHex) };
}

beforeAll(async () => {
  process.env.TM_API_BASE = await mock.start();
  process.env.TM_API_KEY_JSON = JSON.stringify(mock.apiKeyFile);
  process.env.SIGNER_SEED = "test-seed-test-seed-test-seed-test-seed";
  resetEnvCache();
  resetGatewayToken();
  resetCatalog();
});

afterAll(async () => {
  await mock.stop();
});

beforeEach(() => {
  useMemoryStore();
  mock.calls.length = 0;
});

describe("signing", () => {
  it("derives a stable, distinct signer key per gift", () => {
    const a1 = deriveSignerKey("seed-seed-seed-seed-seed-seed-seed-1", "gift:a");
    const a2 = deriveSignerKey("seed-seed-seed-seed-seed-seed-seed-1", "gift:a");
    const b = deriveSignerKey("seed-seed-seed-seed-seed-seed-seed-1", "gift:b");
    expect(a1.publicKey).toBe(a2.publicKey);
    expect(a1.publicKey).not.toBe(b.publicKey);
    expect(a1.publicKey).toMatch(/^0[23][0-9a-f]{64}$/);
  });

  it("stamps a payload in the Gateway's format and binds it to the key", () => {
    const signer = deriveSignerKey("seed-seed-seed-seed-seed-seed-seed-1", "gift:a");
    const payload = '{"organizationId":"x","type":"ACTIVITY"}\n';
    const stamped = stamp(signer, payload);
    const decoded = JSON.parse(Buffer.from(stamped, "base64url").toString());
    expect(decoded.scheme).toBe("SIGNATURE_SCHEME_TK_API_P256");
    expect(decoded.publicKey).toBe(signer.publicKey);
    expect(verifyStamp(stamped, payload, signer.publicKey)).toBe(true);
    expect(verifyStamp(stamped, payload.trim(), signer.publicKey)).toBe(false); // the trailing newline is part of what is signed
    expect(verifyStamp(stamped, payload, deriveSignerKey("seed-seed-seed-seed-seed-seed-seed-1", "gift:b").publicKey)).toBe(false);
  });

  it("the browser's device key produces stamps the server-side verifier accepts", async () => {
    const key = await generateDeviceKey();
    expect(key.publicKeyHex).toMatch(/^0[23][0-9a-f]{64}$/);
    expect(key.privateKey.extractable).toBe(false);
    for (let i = 0; i < 25; i++) {
      const payload = `payload-${i}\n`;
      expect(verifyStamp(await stampPayload(key, payload), payload, key.publicKeyHex)).toBe(true);
      expect(verifySignature(key.publicKeyHex, payload, await signDerHex(key, payload))).toBe(true);
    }
  });

  it("does exact decimal arithmetic", () => {
    expect(fromUnits(toUnits("10.5", 6), 6)).toBe("10.5");
    expect(truncate("9.999999", 2)).toBe("9.99");
    expect(subtract("10", "0.02", 6)).toBe("9.98");
    expect(subtract("1", "5", 6)).toBe("0");
    expect(() => toUnits("abc", 6)).toThrow();
  });
});

describe("a live gift", () => {
  it("is paid, bought, and claimed into a wallet only the recipient's device signs for", async () => {
    const { gift, manageToken } = await createGift(input());
    expect(gift.status).toBe("awaiting_funds");
    const giftUser = mock.userByRef(`gift_${gift.id}`)!;
    expect(gift.depositAddress).toBe(giftUser.solana);

    // Nothing happens until the payment lands.
    expect((await advanceGift(gift.id)).status).toBe("awaiting_funds");
    expect(mock.calls.filter((call) => call === "POST /v1/gateway/orders")).toHaveLength(0);

    mock.deposit(gift.depositAddress!, "10", PAYER);
    let current = await advanceGift(gift.id);
    for (let i = 0; i < 5 && current.status !== "ready"; i++) current = await advanceGift(gift.id);
    expect(current.status).toBe("ready");
    expect(current.refundAddress).toBe(PAYER);
    expect(Number(current.shares)).toBeGreaterThan(0.027);
    expect(mock.balance(giftUser.user_id, APPLE.id)).toBe(current.shares);
    // The mock adds its fee on top, so the full-balance order did not fit and a smaller one did.
    expect(mock.calls.filter((call) => call === "POST /v1/gateway/orders").length).toBeGreaterThan(1);
    expect([...mock.orders.values()].filter((order) => order.status === "complete")).toHaveLength(1);

    const sender = await toSender(current, manageToken, "https://unwrap.test");
    expect(sender.claimUrl).toBe(`https://unwrap.test/g/${claimTokenFor(manageToken)}`);

    const { wallet } = await deviceWallet();
    const claimed = await claimGift(claimTokenFor(manageToken), wallet);
    expect(claimed.status).toBe("claimed");
    expect(claimed.claim?.explorerUrl).toContain("solscan.io");

    const recipient = mock.userByRef(`w_${wallet.id}`)!;
    expect(recipient.signer_public_key).toBe(wallet.publicKey);
    expect(mock.balance(recipient.user_id, APPLE.id)).toBe(current.shares);
    expect(mock.balance(giftUser.user_id, APPLE.id)).toBe("0");

    // Claiming again from the same device is a no-op; from another device it is refused.
    const again = await claimGift(claimTokenFor(manageToken), (await getWallet(wallet.id))!);
    expect(again.status).toBe("claimed");
    const other = await deviceWallet();
    await expect(claimGift(claimTokenFor(manageToken), other.wallet)).rejects.toMatchObject({ code: "already_claimed" });
    expect([...mock.transfers.values()].filter((t) => t.direction === "out" && t.status === "completed" && t.userId === giftUser.user_id)).toHaveLength(1);
  });

  it("does not buy twice when the execute response is lost", async () => {
    const { gift } = await createGift(input());
    mock.deposit(gift.depositAddress!, "10", PAYER);
    // The order lands at True Markets, but the answer never reaches us.
    mock.failNext("POST /v1/gateway/orders/", 503, {}, () => {
      const order = [...mock.orders.values()].at(-1)!;
      mock.settleOrder(order);
    });
    const afterLoss = await advanceGift(gift.id);
    expect(afterLoss.status).toBe("buying");
    const settled = await advanceGift(gift.id);
    expect(settled.status).toBe("ready");
    expect([...mock.orders.values()].filter((order) => order.userId === gift.gatewayUserId && order.status === "complete")).toHaveLength(1);
  });

  it("places a fresh order when the quote goes stale", async () => {
    const { gift } = await createGift(input());
    mock.deposit(gift.depositAddress!, "10", PAYER);
    mock.failNext("POST /v1/gateway/orders/", 422, { type: "failed_precondition", code: "quote_stale" });
    expect((await advanceGift(gift.id)).status).toBe("funded");
    let current = await advanceGift(gift.id);
    for (let i = 0; i < 3 && current.status !== "ready"; i++) current = await advanceGift(gift.id);
    expect(current.status).toBe("ready");
  });

  it("settles a claim whose transfer response was lost, without sending twice", async () => {
    const { gift, claimToken } = await readyGift();
    const { wallet } = await deviceWallet();
    mock.failNext("POST /v1/gateway/transfers/", 503, {}, () => {
      const transfer = [...mock.transfers.values()].at(-1)!;
      mock.settleTransfer(transfer);
    });
    const pending = await claimGift(claimToken, wallet);
    expect(pending.status).toBe("claiming");
    const done = await advanceGift(gift.id);
    expect(done.status).toBe("claimed");
    const recipient = mock.userByRef(`w_${wallet.id}`)!;
    expect(mock.balance(recipient.user_id, APPLE.id)).toBe(gift.shares);
  });

  it("returns the gift to ready when the claim transfer fails outright", async () => {
    const { gift, claimToken } = await readyGift();
    const { wallet } = await deviceWallet();
    mock.failNext("POST /v1/gateway/transfers/", 403, { type: "permission_denied" });
    await expect(claimGift(claimToken, wallet)).rejects.toBeTruthy();
    expect((await loadGift(gift.id))!.status).toBe("ready");
    expect((await claimGift(claimToken, (await getWallet(wallet.id))!)).status).toBe("claimed");
  });

  it("retries wallet creation when the Gateway says the wallets are not ready", async () => {
    mock.walletsLagOnce = true;
    const { gift } = await createGift(input());
    expect(gift.depositAddress).toBeTruthy();
  });

  it("refuses to claim before the gift is paid for", async () => {
    const { manageToken } = await createGift(input());
    const { wallet } = await deviceWallet();
    await expect(claimGift(claimTokenFor(manageToken), wallet)).rejects.toMatchObject({ code: "not_ready" });
  });
});

describe("refunds", () => {
  it("sells the stock and returns the USDC when the giver cancels", async () => {
    const { gift, manageToken, claimToken } = await readyGift();
    const refundTo = "Refund1111111111111111111111111111111111111";
    let current = await requestRefund(manageToken, refundTo);
    for (let i = 0; i < 5 && current.status !== "refunded"; i++) current = await advanceGift(gift.id);
    expect(current.status).toBe("refunded");
    expect(Number(current.refund?.amountUsdc)).toBeGreaterThan(9.9);
    expect(mock.balance(gift.gatewayUserId!, APPLE.id)).toBe("0");
    expect(mock.balance(gift.gatewayUserId!, MOCK_USDC.id)).toBe("0");
    const sent = [...mock.transfers.values()].find((t) => t.to === refundTo)!;
    expect(sent.status).toBe("completed");
    const { wallet } = await deviceWallet();
    await expect(claimGift(claimToken, wallet)).rejects.toMatchObject({ code: "not_ready" });
  });

  it("refunds an expired gift to the address that paid for it", async () => {
    const { gift } = await readyGift();
    await patchGift(gift.id, (g) => (g.expiresAt = new Date(Date.now() - 1000).toISOString()));
    const result = await sweepGifts();
    expect(result.checked).toBe(1);
    let current = (await loadGift(gift.id))!;
    for (let i = 0; i < 5 && current.status !== "refunded"; i++) current = await advanceGift(gift.id);
    expect(current.status).toBe("refunded");
    expect(current.refund?.reason).toBe("expired");
    expect([...mock.transfers.values()].some((t) => t.to === PAYER && t.direction === "out" && t.status === "completed")).toBe(true);
    expect((await sweepGifts()).checked).toBe(0); // finished gifts leave the open set
  });

  it("cancels an unpaid gift without moving anything", async () => {
    const { gift, manageToken } = await createGift(input());
    expect((await requestRefund(manageToken)).status).toBe("cancelled");
    expect(mock.calls.some((call) => call.startsWith("POST /v1/gateway/transfers"))).toBe(false);
    const second = await createGift(input());
    await patchGift(second.gift.id, (g) => (g.fundingDeadline = new Date(Date.now() - 1000).toISOString()));
    expect((await advanceGift(second.gift.id)).status).toBe("cancelled");
    expect(gift.id).not.toBe(second.gift.id);
  });

  it("will not refund a gift that was already claimed", async () => {
    const { manageToken, claimToken } = await readyGift();
    const { wallet } = await deviceWallet();
    await claimGift(claimToken, wallet);
    await expect(requestRefund(manageToken, PAYER)).rejects.toMatchObject({ code: "already_claimed" });
  });

  it("holds a gift worth under the $5 transfer minimum until the giver tops it up", async () => {
    const { gift, claimToken } = await readyGift();
    const { wallet } = await deviceWallet();
    const priced = APPLE as { price: number };
    const original = priced.price;
    const sharesBefore = Number(gift.shares);
    priced.price = original / 4; // the $10 of stock is now worth about $2.50
    resetCatalog();
    try {
      await expect(claimGift(claimToken, wallet)).rejects.toMatchObject({ code: "below_minimum" });
      const waiting = await advanceGift(gift.id);
      expect(waiting.status).toBe("ready");
      expect(waiting.notice).toContain(gift.depositAddress!);

      mock.deposit(gift.depositAddress!, "10", PAYER);
      let current = await advanceGift(gift.id);
      for (let i = 0; i < 5 && current.status !== "ready"; i++) current = await advanceGift(gift.id);
      expect(current.status).toBe("ready");
      expect(current.notice).toBeUndefined();
      expect(Number(current.shares)).toBeGreaterThan(sharesBefore);

      const claimed = await claimGift(claimToken, (await getWallet(wallet.id))!);
      expect(claimed.status).toBe("claimed");
    } finally {
      priced.price = original;
      resetCatalog();
    }
  });

  it("says so plainly when the organization has opened all the wallets True Markets allows it", async () => {
    const { atCapacity } = await import("../src/lib/server/capacity");
    const { claimToken } = await readyGift();
    mock.userLimit = mock.users.size; // the cap is reached
    try {
      await expect(createGift(input())).rejects.toMatchObject({ code: "capacity" });
      expect(await atCapacity()).toBe(true);
      // A new recipient cannot be given a wallet either, and the wrapped gift stays wrapped.
      const { wallet } = await deviceWallet();
      await expect(claimGift(claimToken, wallet)).rejects.toMatchObject({ code: "capacity" });
      // Demo gifts never create a user, so they still work.
      expect((await createGift(input({ mode: "demo" }))).gift.mode).toBe("demo");

      mock.userLimit = null; // support raised the cap
      expect((await claimGift(claimToken, (await getWallet(wallet.id))!)).status).toBe("claimed");
      expect(await atCapacity()).toBe(false);
    } finally {
      mock.userLimit = null;
    }
  });

  it("does not buy with a first payment too small to ever be handed over", async () => {
    const { gift } = await createGift(input());
    mock.deposit(gift.depositAddress!, "3", PAYER);
    const waiting = await advanceGift(gift.id);
    expect(waiting.status).toBe("awaiting_funds");
    expect(waiting.notice).toContain("3");
    mock.deposit(gift.depositAddress!, "7", PAYER);
    let current = await advanceGift(gift.id);
    for (let i = 0; i < 5 && current.status !== "ready"; i++) current = await advanceGift(gift.id);
    expect(current.status).toBe("ready");
  });
});

describe("the recipient's wallet", () => {
  it("sells with a signature made on the device, and rejects any other key", async () => {
    const { gift, claimToken } = await readyGift();
    const { key, wallet } = await deviceWallet();
    await claimGift(claimToken, wallet);
    const current = (await getWallet(wallet.id))!;

    const view = await walletView(current);
    expect(view.address).toBeTruthy();
    expect(view.holdings.find((holding) => holding.symbol === "AAPLX")?.quantity).toBe(gift.shares);
    expect(view.activity.some((entry) => entry.kind === "gift")).toBe(true);

    // A stamp from the wrong key is refused by the Gateway and nothing moves.
    const stranger = await generateDeviceKey();
    const first = await prepareSell(current, APPLE.id, false);
    await expect(executeAction(current, first.id, [await stampPayload(stranger, first.payloads[0].payload)])).rejects.toBeTruthy();
    expect(mock.balance(current.gatewayUserId!, APPLE.id)).toBe(gift.shares);

    const action = await prepareSell(current, APPLE.id, false);
    expect(action.payloads).toHaveLength(1);
    const result = await executeAction(current, action.id, [await stampPayload(key, action.payloads[0].payload)]);
    expect(result.status).toBe("complete");
    expect(mock.balance(current.gatewayUserId!, APPLE.id)).toBe("0");
    expect(Number(mock.balance(current.gatewayUserId!, MOCK_USDC.id))).toBeGreaterThan(9.8);
    // The activity feed calls it a sale (the first real sell was mislabelled "Bought").
    const afterSale = await walletView((await getWallet(current.id))!);
    expect(afterSale.activity.find((entry) => entry.kind === "sell")?.title).toBe("Sold AAPLX");
    expect(afterSale.activity.some((entry) => entry.kind === "buy")).toBe(false);

    // Then the cash can leave to any Solana address, again signed on the device.
    const out = await prepareWithdraw(current, MOCK_USDC.id, "Extern1111111111111111111111111111111111111");
    const sent = await executeAction(current, out.id, [await stampPayload(key, out.payloads[0].payload)]);
    expect(sent.status).toBe("completed");
    expect(mock.balance(current.gatewayUserId!, MOCK_USDC.id)).toBe("0");
    await expect(executeAction(current, out.id, [])).rejects.toMatchObject({ code: "expired" }); // one use only
  });

  it("opens a session only for a device that can sign the challenge", async () => {
    const { key, wallet } = await deviceWallet();
    const nonce = await createChallenge(key.publicKeyHex);
    const stranger = await generateDeviceKey();
    await expect(redeemChallenge(key.publicKeyHex, nonce, await signDerHex(stranger, nonce))).rejects.toMatchObject({ code: "bad_signature" });
    // A failed attempt burns the challenge, so it cannot be replayed with a better guess.
    await expect(redeemChallenge(key.publicKeyHex, nonce, await signDerHex(key, nonce))).rejects.toBeInstanceOf(AppError);
    const good = await createChallenge(key.publicKeyHex);
    const opened = await redeemChallenge(key.publicKeyHex, good, await signDerHex(key, good));
    expect(opened.id).toBe(wallet.id);
    await expect(redeemChallenge(key.publicKeyHex, good, await signDerHex(key, good))).rejects.toMatchObject({ code: "bad_challenge" }); // single use

    const token = await createSession(wallet.id);
    const request = new Request("http://x/api/wallet", { headers: { cookie: `a=b; unwrap_session=${token}` } });
    expect((await walletFromRequest(request)).id).toBe(wallet.id);
    await expect(walletFromRequest(new Request("http://x/api/wallet"))).rejects.toMatchObject({ code: "signed_out" });
  });
});

describe("a demo gift", () => {
  it("runs the whole flow on live prices without touching a wallet or an order", async () => {
    const { gift, manageToken } = await createGift(input({ mode: "demo", amountUsd: 25 }));
    expect(gift.gatewayUserId).toBeUndefined();
    let current = await simulatePayment(manageToken);
    expect(current.status).toBe("buying");
    await new Promise((resolve) => setTimeout(resolve, 2600));
    current = await advanceGift(gift.id);
    expect(current.status).toBe("ready");
    expect(Number(current.shares)).toBeCloseTo(25 / APPLE.price, 6);

    const { wallet } = await deviceWallet();
    const claimed = await claimGift(claimTokenFor(manageToken), wallet);
    expect(claimed.status).toBe("claimed");
    const after = (await getWallet(wallet.id))!;
    expect(after.demo.holdings[APPLE.id]).toBe(current.shares);
    expect(after.gatewayUserId).toBeUndefined();

    const view = await walletView(after);
    expect(view.holdings[0].demo).toBe(true);
    const sale = await prepareSell(after, APPLE.id, true);
    expect(sale.payloads).toHaveLength(0);
    await executeAction(after, sale.id, []);
    const sold = (await getWallet(wallet.id))!;
    expect(sold.demo.holdings[APPLE.id]).toBeUndefined();
    expect(Number(sold.demo.cashUsd)).toBeCloseTo(25, 1);
    await expect(prepareWithdraw(sold, MOCK_USDC.id, PAYER)).rejects.toMatchObject({ code: "demo_only" });

    expect(mock.calls.some((call) => call.startsWith("POST /v1/gateway/orders") || call.startsWith("POST /v1/gateway/transfers") || call.includes("/users"))).toBe(false);
  });

  it("only lets pretend money pay for demo gifts", async () => {
    const { manageToken } = await createGift(input());
    await expect(simulatePayment(manageToken)).rejects.toMatchObject({ code: "live_gift" });
  });
});
