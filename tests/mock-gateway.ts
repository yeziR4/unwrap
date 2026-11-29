import { createHash, generateKeyPairSync, randomUUID, verify } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { verifyStamp } from "../src/lib/server/crypto";
import { fromUnits, toUnits } from "../src/lib/shared/decimal";

/**
 * A stand-in for the True Markets Gateway, shaped after the published OpenAPI
 * specs. It checks the same things the real one does: the ES256 token challenge,
 * the TM-On-Behalf-Of header, and a valid stamp from the user's own signer key on
 * every payload. Tests and local development point TM_API_BASE at it.
 */

type MockUser = {
  user_id: string;
  external_ref_id: string;
  signer_public_key: string;
  created_at: string;
  solana: string;
  evm: string;
  balances: Map<string, bigint>; // asset id -> units at that asset's decimals
};

type MockOrder = {
  order_id: string;
  userId: string;
  asset_id: string;
  side: "buy" | "sell";
  spendUsdc: bigint;
  feeUsdc: bigint;
  baseQty: bigint;
  payload: string;
  status: string;
  created_at: string;
  updated_at: string;
  tx?: string;
};

type MockTransfer = {
  id: string;
  userId: string;
  asset_id: string;
  qty: bigint;
  to: string;
  from: string | null;
  direction: "in" | "out";
  payload: string;
  status: string;
  created_at: string;
  updated_at: string;
  tx: string;
};

export const MOCK_ASSETS = [
  { id: "00000000-0000-4000-8000-00000000a001", symbol: "AAPLX", name: "Apple", chain: "solana", address: "XsAAPL1111111111111111111111111111111111111", decimals: 8, venue: "defi", type: "spot", asset_class: "stock", issuer: "xstocks", tradeable: true, status: "active", price: 360 },
  { id: "00000000-0000-4000-8000-00000000a002", symbol: "NVDAX", name: "NVIDIA", chain: "solana", address: "XsNVDA1111111111111111111111111111111111111", decimals: 8, venue: "defi", type: "spot", asset_class: "stock", issuer: "xstocks", tradeable: true, status: "active", price: 180 },
  { id: "00000000-0000-4000-8000-00000000a003", symbol: "TSLAX", name: "Tesla", chain: "solana", address: "XsTSLA1111111111111111111111111111111111111", decimals: 8, venue: "defi", type: "spot", asset_class: "stock", issuer: "xstocks", tradeable: true, status: "active", price: 420 },
  { id: "00000000-0000-4000-8000-00000000a004", symbol: "SPYX", name: "SP500", chain: "solana", address: "XsSPY11111111111111111111111111111111111111", decimals: 8, venue: "defi", type: "spot", asset_class: "stock", issuer: "xstocks", tradeable: true, status: "active", price: 690 },
  { id: "00000000-0000-4000-8000-00000000a005", symbol: "KOON", name: "Coca-Cola (Ondo Tokenized)", chain: "solana", address: "OnKO111111111111111111111111111111111111111", decimals: 8, venue: "defi", type: "spot", asset_class: "stock", issuer: "ondo", tradeable: true, status: "active", price: 70 },
  { id: "00000000-0000-4000-8000-00000000c001", symbol: "USDC", name: "USD Coin", chain: "solana", address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, venue: "defi", type: "spot", asset_class: "crypto", tradeable: true, status: "active", stable: true, price: 1 },
  { id: "00000000-0000-4000-8000-00000000b001", symbol: "AAPLC", name: "Apple", chain: "base", address: "0xaaaa", decimals: 18, venue: "defi", type: "spot", asset_class: "stock", issuer: "coinbase", tradeable: true, status: "active", price: 360 },
] as const;

export const MOCK_USDC = MOCK_ASSETS[5];

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function fakeSolanaAddress(seed: string): string {
  const hash = createHash("sha256").update(seed).digest();
  let out = "";
  for (let i = 0; i < 43; i++) out += BASE58[hash[i % hash.length] % BASE58.length];
  return out;
}

export class MockGateway {
  readonly organizationId = "0f5c2b1e-7d3a-4a8e-9c2b-1a2b3c4d5e6f";
  readonly apiKeyFile: { key_id: string; private_key: Record<string, string> };
  private readonly apiPublicKey;
  private readonly tokens = new Set<string>();
  readonly users = new Map<string, MockUser>();
  readonly orders = new Map<string, MockOrder>();
  readonly transfers = new Map<string, MockTransfer>();
  /** Calls seen, for assertions: "POST /v1/gateway/orders". */
  readonly calls: string[] = [];
  /** Fail the next matching call once: key is "METHOD path-prefix". */
  private readonly failures: { match: string; status: number; body: object; after?: () => void }[] = [];
  /** Pretend new users need a second request before their wallets exist. */
  walletsLagOnce = false;
  /** As on the live Gateway: an organization may create only so many users (a new one gets 5). Null means no cap. */
  userLimit: number | null = null;
  feeBps = 20n;
  private server?: Server;
  url = "";

  constructor() {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.apiPublicKey = publicKey;
    this.apiKeyFile = {
      key_id: randomUUID(),
      private_key: privateKey.export({ format: "jwk" }) as Record<string, string>,
    };
  }

  async start(port = 0): Promise<string> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((error) => {
        this.send(res, 500, { type: "internal", message: String(error), request_id: randomUUID() });
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(port, "127.0.0.1", resolve));
    const address = this.server.address();
    this.url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : port}`;
    return this.url;
  }

  async stop() {
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }

  failNext(match: string, status: number, body: object = {}, after?: () => void) {
    this.failures.push({ match, status, body: { type: "unavailable", message: "injected failure", request_id: randomUUID(), ...body }, after });
  }

  /** Simulate an on-chain USDC payment arriving at a user's Solana address. */
  deposit(address: string, usdc: string, from = "PayerWa11et1111111111111111111111111111111111"): boolean {
    const user = [...this.users.values()].find((candidate) => candidate.solana === address);
    if (!user) return false;
    const units = toUnits(usdc, 6);
    user.balances.set(MOCK_USDC.id, (user.balances.get(MOCK_USDC.id) ?? 0n) + units);
    const id = randomUUID();
    const at = new Date().toISOString();
    this.transfers.set(id, { id, userId: user.user_id, asset_id: MOCK_USDC.id, qty: units, to: address, from, direction: "in", payload: "", status: "completed", created_at: at, updated_at: at, tx: `mocktx${id.slice(0, 8)}` });
    return true;
  }

  userByRef(ref: string) {
    return [...this.users.values()].find((user) => user.external_ref_id === ref);
  }

  balance(userId: string, assetId: string): string {
    const asset = MOCK_ASSETS.find((candidate) => candidate.id === assetId)!;
    return fromUnits(this.users.get(userId)?.balances.get(assetId) ?? 0n, asset.decimals);
  }

  private send(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  }

  private error(res: ServerResponse, status: number, type: string, message: string, code?: string) {
    this.send(res, status, { type, code, message, request_id: randomUUID() });
  }

  private async body(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    return text ? JSON.parse(text) : {};
  }

  private asset(id: unknown) {
    return MOCK_ASSETS.find((asset) => asset.id === id);
  }

  private transferJson(t: MockTransfer) {
    const asset = this.asset(t.asset_id)!;
    const qty = fromUnits(t.qty, asset.decimals);
    const done = t.status === "completed";
    return {
      id: t.id, status: t.status, direction: t.direction, venue: "defi", asset_id: t.asset_id, asset_symbol: asset.symbol,
      chain: "solana", network: null, from: t.from, to: t.to, qty, qty_unit: "base",
      sent: done && t.direction === "out" ? qty : "0", fee: "0", received: done ? qty : "0",
      tx_hash: done ? t.tx : "", explorer_url: done ? `https://solscan.io/tx/${t.tx}` : null, failure_reason: null,
      payloads: t.status === "awaiting_signature" ? [{ digest: createHash("sha256").update(t.payload).digest("hex"), payload: t.payload }] : [],
      created_at: t.created_at, updated_at: t.updated_at,
    };
  }

  private orderJson(o: MockOrder) {
    const asset = this.asset(o.asset_id)!;
    const done = o.status === "complete";
    return {
      order_id: o.order_id, asset_id: o.asset_id, asset_symbol: asset.symbol, base_asset: asset.symbol, quote_asset: "USDC",
      type: "market", side: o.side, price: String(asset.price), qty: o.side === "buy" ? fromUnits(o.spendUsdc, 6) : fromUnits(o.baseQty, asset.decimals),
      qty_unit: o.side === "buy" ? "quote" : "base", executed_qty: done ? fromUnits(o.baseQty, asset.decimals) : "0", leaves_qty: "0",
      executed_vwap: done ? String(asset.price) : "0", fee: done ? fromUnits(o.feeUsdc, 6) : "0",
      tx_hash: done ? o.tx : undefined, explorer_url: done ? `https://solscan.io/tx/${o.tx}` : undefined,
      venue: "defi", chain: "solana", status: o.status, created_at: o.created_at, updated_at: o.updated_at, asset_type: "spot", placed_by: "user",
    };
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url || "/", "http://mock");
    const path = url.pathname;
    const method = req.method || "GET";
    this.calls.push(`${method} ${path}`);

    const failureIndex = this.failures.findIndex((failure) => `${method} ${path}`.startsWith(failure.match));
    if (failureIndex >= 0) {
      const [failure] = this.failures.splice(failureIndex, 1);
      failure.after?.();
      return this.send(res, failure.status, failure.body);
    }

    /* ----- public ----- */
    if (method === "GET" && path === "/v1/gateway/assets") {
      return this.send(res, 200, { data: MOCK_ASSETS.map(({ price: _price, ...asset }) => ({ ...asset, icon: null, image: {} })) });
    }
    if (method === "GET" && path === "/v1/gateway/assets/restrictions") {
      return this.send(res, 200, { data: [{ asset_class: "stock", countries: [{ code: "US", name: "United States" }, { code: "GB", name: "United Kingdom" }] }] });
    }
    if (method === "GET" && path === "/v1/gateway/assets/availability") {
      return this.send(res, 200, { country: "DE", allowed_product_types: ["spot"], allowed_asset_classes: ["crypto", "stock"] });
    }
    if (method === "GET" && path === "/v1/defi/market/prices") {
      const asset = MOCK_ASSETS.find((candidate) => candidate.symbol === url.searchParams.get("symbol"));
      if (!asset) return this.error(res, 404, "not_found", "symbol not found");
      const price = String(asset.price);
      return this.send(res, 200, { symbol: asset.symbol, candles: [
        { interval: "1h", openPrice: price, closePrice: price, highPrice: price, lowPrice: price },
        { interval: "24h", openPrice: String(asset.price * 0.99), closePrice: price, highPrice: price, lowPrice: price },
        { interval: "30s", openPrice: price, closePrice: price, highPrice: price, lowPrice: price },
      ] });
    }

    /* ----- auth ----- */
    if (method === "POST" && path === "/v1/auth/api-key/token") {
      const body = await this.body(req);
      const timestamp = Number(body.timestamp);
      const signed = Buffer.from(`${body.key_id}.${timestamp}`);
      const okTime = Math.abs(Date.now() / 1000 - timestamp) <= 30;
      const okKey = body.key_id === this.apiKeyFile.key_id;
      const okSig = verify("sha256", signed, { key: this.apiPublicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(String(body.signature), "base64url"));
      if (!okTime || !okKey || !okSig) return this.error(res, 401, "unauthenticated", "bad api key signature");
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const claims = Buffer.from(JSON.stringify({ exp, tm: { organization_id: this.organizationId } })).toString("base64url");
      const token = `mock.${claims}.${randomUUID()}`;
      this.tokens.add(token);
      return this.send(res, 200, { access_token: token, token_type: "Bearer", expires_in: new Date(exp * 1000).toISOString() });
    }

    const bearer = (req.headers.authorization || "").replace(/^Bearer /, "");
    if (!this.tokens.has(bearer)) return this.error(res, 401, "unauthenticated", "missing or invalid token");

    /* ----- accounts ----- */
    const usersPath = `/v1/account/organizations/${this.organizationId}/users`;
    if (method === "POST" && path === usersPath) {
      const body = await this.body(req);
      const ref = String(body.external_ref_id || "");
      const signer = String(body.signer_public_key || "");
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(ref)) return this.error(res, 400, "invalid_argument", "bad external_ref_id");
      if (!/^0[23][0-9a-f]{64}$/i.test(signer)) return this.error(res, 400, "invalid_argument", "bad signer_public_key");
      let user = this.userByRef(ref);
      const existed = Boolean(user);
      if (!user) {
        // A new reference is refused at the cap, with no code; re-sending an existing one still works.
        if (this.userLimit !== null && this.users.size >= this.userLimit) return this.error(res, 422, "failed_precondition", "organization user limit reached");
        const id = randomUUID();
        user = { user_id: id, external_ref_id: ref, signer_public_key: signer.toLowerCase(), created_at: new Date().toISOString(), solana: fakeSolanaAddress(`sol:${id}`), evm: `0x${createHash("sha256").update(`evm:${id}`).digest("hex").slice(0, 40)}`, balances: new Map() };
        this.users.set(id, user);
        if (this.walletsLagOnce) {
          this.walletsLagOnce = false;
          return this.error(res, 503, "unavailable", "wallets are not ready yet");
        }
      }
      return this.send(res, existed ? 200 : 201, this.userJson(user));
    }
    if (method === "GET" && path.startsWith(`${usersPath}/`)) {
      const user = this.users.get(path.slice(usersPath.length + 1));
      return user ? this.send(res, 200, this.userJson(user)) : this.error(res, 404, "not_found", "no such user");
    }

    /* ----- everything below acts for a user ----- */
    const onBehalf = req.headers["tm-on-behalf-of"];
    const user = typeof onBehalf === "string" ? this.users.get(onBehalf) : undefined;
    if (!user) return this.error(res, typeof onBehalf === "string" ? 403 : 400, "permission_denied", "TM-On-Behalf-Of names no user of this organization");

    if (method === "GET" && path === "/v1/gateway/balances") {
      const data = [...user.balances.entries()].filter(([, units]) => units > 0n).map(([assetId, units]) => {
        const asset = this.asset(assetId)!;
        const amount = fromUnits(units, asset.decimals);
        return { asset_id: assetId, venue: "defi", symbol: asset.symbol, name: asset.name, chain: "solana", address: asset.address, decimals: asset.decimals, total: amount, available: amount, held: "0", allocated: "0", stable: asset.symbol === "USDC", tradeable: true };
      });
      return this.send(res, 200, { data });
    }

    if (method === "POST" && path === "/v1/gateway/quotes") {
      const body = await this.body(req);
      const asset = this.asset(body.asset_id);
      if (!asset) return this.error(res, 400, "invalid_argument", "unknown asset");
      const spend = toUnits(String(body.qty), 6);
      const fee = (spend * this.feeBps) / 10_000n;
      return this.send(res, 200, { qty: (Number(fromUnits(spend, 6)) / asset.price).toFixed(8), price: String(asset.price), notional: fromUnits(spend, 6), fee: fromUnits(fee, 6) });
    }

    if (method === "POST" && path === "/v1/gateway/orders") {
      const body = await this.body(req);
      const asset = this.asset(body.asset_id);
      if (!asset || asset.symbol === "USDC") return this.error(res, 400, "invalid_argument", "unknown asset");
      const usdc = user.balances.get(MOCK_USDC.id) ?? 0n;
      const held = user.balances.get(asset.id) ?? 0n;
      const side = body.side as "buy" | "sell";
      let spendUsdc = 0n, feeUsdc = 0n, baseQty = 0n;
      if (side === "buy") {
        if (body.qty_unit !== "quote") return this.error(res, 400, "invalid_argument", "market buys are sized in quote");
        spendUsdc = toUnits(String(body.qty), 6);
        feeUsdc = (spendUsdc * this.feeBps) / 10_000n;
        // price has at most 2 decimals: base units (8dp) = usdc units (6dp) * 100 / price
        baseQty = (spendUsdc * 100n * 100n) / BigInt(Math.round(asset.price * 100));
        const qtyOut = fromUnits(baseQty, asset.decimals);
        if (spendUsdc + feeUsdc > usdc) {
          return this.send(res, 201, { order_id: "", quote: { base_asset: asset.symbol, quote_asset: "USDC", qty: String(body.qty), qty_out: qtyOut, fee: fromUnits(feeUsdc, 6), fee_asset: "USDC", issues: ["Insufficient balance"] } });
        }
      } else {
        if (body.qty_unit !== "base") return this.error(res, 400, "invalid_argument", "defi sells are sized in base");
        baseQty = toUnits(String(body.qty), asset.decimals);
        if (baseQty > held) return this.error(res, 422, "failed_precondition", "insufficient balance", "insufficient_balance");
        spendUsdc = (baseQty * BigInt(Math.round(asset.price * 100))) / (100n * 100n);
        feeUsdc = (spendUsdc * this.feeBps) / 10_000n;
      }
      const id = randomUUID();
      const at = new Date().toISOString();
      const payload = `${JSON.stringify({ organizationId: this.organizationId, type: "ACTIVITY_TYPE_SIGN_TRANSACTION_V2", parameters: { order: id } })}\n`;
      this.orders.set(id, { order_id: id, userId: user.user_id, asset_id: asset.id, side, spendUsdc, feeUsdc, baseQty, payload, status: "initialized", created_at: at, updated_at: at });
      return this.send(res, 201, {
        order_id: id, status: "initialized", venue: "defi",
        payloads: [{ digest: createHash("sha256").update(payload).digest("hex"), payload }],
        quote: { base_asset: asset.symbol, quote_asset: "USDC", qty: side === "buy" ? fromUnits(spendUsdc, 6) : fromUnits(baseQty, asset.decimals), qty_out: side === "buy" ? fromUnits(baseQty, asset.decimals) : fromUnits(spendUsdc - feeUsdc, 6), fee: fromUnits(feeUsdc, 6), fee_asset: "USDC", issues: [] },
      });
    }

    const executeOrder = path.match(/^\/v1\/gateway\/orders\/([^/]+)\/execute$/);
    if (method === "POST" && executeOrder) {
      const order = this.orders.get(executeOrder[1]);
      const body = await this.body(req);
      if (!order || order.userId !== user.user_id) return this.error(res, 404, "not_found", "no such order");
      if (order.status !== "initialized") return this.error(res, 409, "conflict", "already submitted", "already_submitted");
      const signatures = body.signatures as string[];
      if (body.auth_type !== "api_key" || !Array.isArray(signatures) || signatures.length !== 1 || !verifyStamp(signatures[0], order.payload, user.signer_public_key)) {
        return this.error(res, 403, "permission_denied", "the stamp was not made by this user's signer key");
      }
      this.settleOrder(order, user);
      return this.send(res, 200, { status: order.status });
    }

    const oneOrder = path.match(/^\/v1\/gateway\/orders\/([^/]+)$/);
    if (method === "GET" && oneOrder) {
      const order = this.orders.get(oneOrder[1]);
      return order && order.userId === user.user_id ? this.send(res, 200, this.orderJson(order)) : this.error(res, 404, "not_found", "no such order");
    }

    if (method === "POST" && path === "/v1/gateway/transfers") {
      const body = await this.body(req);
      const asset = this.asset(body.asset_id);
      if (!asset) return this.error(res, 400, "invalid_argument", "unknown asset");
      const qty = toUnits(String(body.qty), asset.decimals);
      // As observed on the live Gateway: any transfer worth under $5 is refused, and that is checked before the balance.
      if (Number(fromUnits(qty, asset.decimals)) * asset.price < 5) return this.error(res, 400, "invalid_argument", "transfer amount is below minimum transfer size", "amount_below_minimum");
      if (qty <= 0n || qty > (user.balances.get(asset.id) ?? 0n)) return this.error(res, 422, "failed_precondition", "insufficient balance for bridge debit", "insufficient_balance");
      const id = randomUUID();
      const at = new Date().toISOString();
      const payload = `${JSON.stringify({ organizationId: this.organizationId, type: "ACTIVITY_TYPE_SIGN_TRANSACTION_V2", parameters: { transfer: id, to: body.to } })}\n`;
      const transfer: MockTransfer = { id, userId: user.user_id, asset_id: asset.id, qty, to: String(body.to), from: null, direction: "out", payload, status: "awaiting_signature", created_at: at, updated_at: at, tx: `mocktx${id.slice(0, 8)}` };
      this.transfers.set(id, transfer);
      return this.send(res, 201, this.transferJson(transfer));
    }

    const executeTransfer = path.match(/^\/v1\/gateway\/transfers\/([^/]+)\/execute$/);
    if (method === "POST" && executeTransfer) {
      const transfer = this.transfers.get(executeTransfer[1]);
      const body = await this.body(req);
      if (!transfer || transfer.userId !== user.user_id) return this.error(res, 404, "not_found", "no such transfer");
      if (transfer.status !== "awaiting_signature") return this.error(res, 409, "conflict", "already executed");
      const signatures = body.signatures as string[];
      if (body.auth_type !== "api_key" || !Array.isArray(signatures) || signatures.length !== 1 || !verifyStamp(signatures[0], transfer.payload, user.signer_public_key)) {
        return this.error(res, 403, "permission_denied", "the stamp was not made by this user's signer key");
      }
      this.settleTransfer(transfer, user);
      return this.send(res, 200, this.transferJson(transfer));
    }

    const oneTransfer = path.match(/^\/v1\/gateway\/transfers\/([^/]+)$/);
    if (method === "GET" && oneTransfer) {
      const transfer = this.transfers.get(oneTransfer[1]);
      return transfer && transfer.userId === user.user_id ? this.send(res, 200, this.transferJson(transfer)) : this.error(res, 404, "not_found", "no such transfer");
    }

    if (method === "GET" && path === "/v1/gateway/transfers") {
      const data = [...this.transfers.values()].filter((t) => t.userId === user.user_id).reverse().map((t) => this.transferJson(t));
      return this.send(res, 200, { data, pagination: { next_cursor: null, limit: 20 } });
    }

    if (method === "GET" && path === "/v1/gateway/transactions") {
      const orders = [...this.orders.values()].filter((o) => o.userId === user.user_id && o.status !== "initialized").map((o) => {
        // Same shape as the live feed: the order is nested, and asset_flow says which way the stock moved.
        const order = this.orderJson(o) as Record<string, unknown>;
        return { id: o.order_id, type: "order", asset_flow: o.side === "sell" ? "out" : "in", status: "completed", created_at: String(order.created_at), qty: order.executed_qty, asset_symbol: this.asset(o.asset_id)?.symbol ?? null, explorer_url: order.explorer_url ?? null, order };
      });
      const transfers = [...this.transfers.values()].filter((t) => t.userId === user.user_id && t.status === "completed").map((t) => {
        const transfer = this.transferJson(t) as Record<string, unknown>;
        return { id: t.id, type: "transfer", asset_flow: t.direction, status: "completed", created_at: String(transfer.created_at), qty: transfer.qty, asset_symbol: transfer.asset_symbol ?? null, explorer_url: transfer.explorer_url ?? null, transfer };
      });
      const data = [...orders, ...transfers].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
      return this.send(res, 200, { data, pagination: { next_cursor: null, limit: 25 } });
    }

    return this.error(res, 404, "not_found", `mock gateway has no route for ${method} ${path}`);
  }

  private userJson(user: MockUser) {
    return { user_id: user.user_id, external_ref_id: user.external_ref_id, created_at: user.created_at, wallets: [{ address: user.solana, chain_family: "solana" }, { address: user.evm, chain_family: "evm" }] };
  }

  /** Apply an order to balances. Exposed so a test can land an order whose response was "lost". */
  settleOrder(order: MockOrder, user = this.users.get(order.userId)!) {
    const usdc = user.balances.get(MOCK_USDC.id) ?? 0n;
    const held = user.balances.get(order.asset_id) ?? 0n;
    if (order.side === "buy") {
      user.balances.set(MOCK_USDC.id, usdc - order.spendUsdc - order.feeUsdc);
      user.balances.set(order.asset_id, held + order.baseQty);
    } else {
      user.balances.set(order.asset_id, held - order.baseQty);
      user.balances.set(MOCK_USDC.id, usdc + order.spendUsdc - order.feeUsdc);
    }
    order.status = "complete";
    order.tx = `mocktx${order.order_id.slice(0, 8)}`;
    order.updated_at = new Date().toISOString();
  }

  settleTransfer(transfer: MockTransfer, user = this.users.get(transfer.userId)!) {
    user.balances.set(transfer.asset_id, (user.balances.get(transfer.asset_id) ?? 0n) - transfer.qty);
    transfer.from = user.solana;
    transfer.status = "completed";
    transfer.updated_at = new Date().toISOString();
    const receiver = [...this.users.values()].find((candidate) => candidate.solana === transfer.to);
    if (receiver) {
      receiver.balances.set(transfer.asset_id, (receiver.balances.get(transfer.asset_id) ?? 0n) + transfer.qty);
      const id = randomUUID();
      this.transfers.set(id, { ...transfer, id, userId: receiver.user_id, direction: "in", payload: "", status: "completed" });
    }
  }
}
