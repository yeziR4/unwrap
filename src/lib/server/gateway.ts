import { createPrivateKey, randomUUID, sign } from "node:crypto";
import { env } from "./env";

/**
 * A thin, typed client for the True Markets Gateway.
 *
 * Rules it enforces, taken from the Gateway docs:
 *  - an organization token lasts an hour and cannot be refreshed, so it is minted again before it expires
 *  - reads are retried on 429 and 5xx with backoff; anything that moves funds is never retried blindly
 *  - every error keeps its request_id so support can find the call
 */

export class GatewayError extends Error {
  constructor(
    public readonly status: number,
    public readonly type: string,
    public readonly code: string | undefined,
    message: string,
    public readonly requestId: string | undefined,
  ) {
    super(message);
    this.name = "GatewayError";
  }
  /** True when the request may never have reached True Markets, or its outcome is unknown. */
  get outcomeUnknown(): boolean {
    return this.status === 0 || this.status >= 500;
  }
}

export type UnsignedPayload = { digest: string; payload: string };

export type GatewayUser = {
  user_id: string;
  external_ref_id: string;
  created_at: string;
  wallets: { address: string; chain_family: string }[];
};

export type Balance = {
  asset_id: string;
  symbol: string;
  name?: string;
  chain: string | null;
  venue: string;
  decimals?: number;
  total: string;
  available: string;
  stable?: boolean;
};

export type OrderStatus = "initialized" | "pending" | "cancel_pending" | "complete" | "canceled" | "active" | "failed";

export type CreateOrderResponse = {
  order_id?: string;
  status?: OrderStatus;
  venue?: string;
  payloads?: UnsignedPayload[];
  quote?: {
    base_asset?: string;
    quote_asset?: string;
    qty?: string;
    qty_out?: string;
    fee?: string;
    fee_asset?: string;
    issues?: string[];
  };
};

export type OrderDetail = {
  order_id: string;
  asset_id?: string | null;
  asset_symbol?: string | null;
  side?: "buy" | "sell";
  price?: string | null;
  qty?: string;
  qty_unit?: "base" | "quote";
  executed_qty?: string;
  executed_vwap?: string;
  fee?: string;
  tx_hash?: string;
  explorer_url?: string;
  failure_reason?: string;
  status: OrderStatus;
  created_at?: string;
  updated_at: string;
};

export type TransferStatus = "awaiting_signature" | "pending" | "completed" | "failed";

export type TransferDetail = {
  id: string;
  status: TransferStatus;
  direction: "in" | "out";
  asset_id: string;
  asset_symbol: string;
  chain: string | null;
  from: string | null;
  to: string;
  qty: string;
  sent: string;
  fee: string;
  received: string;
  tx_hash: string;
  explorer_url?: string | null;
  failure_reason: string | null;
  payloads: UnsignedPayload[];
  created_at: string;
  updated_at: string;
};

export type Transaction = {
  id: string;
  type: string;
  status: string;
  created_at: string;
  [key: string]: unknown;
};

type RequestOptions = {
  body?: unknown;
  /** Adds TM-On-Behalf-Of so the call runs for this user. */
  userId?: string;
  /** Retry on 5xx and network errors. Only for calls that are safe to repeat. */
  retry?: boolean;
  /** Skip the bearer token (public endpoints). */
  anonymous?: boolean;
  timeoutMs?: number;
};

type TokenState = { token: string; expiresAt: number; organizationId: string };

const globalToken = globalThis as unknown as { __unwrapToken?: TokenState; __unwrapMint?: Promise<TokenState> };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function mintToken(): Promise<TokenState> {
  const apiKey = env.apiKey;
  if (!apiKey) throw new GatewayError(0, "not_configured", "not_configured", "True Markets API key is not set", undefined);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = sign("sha256", Buffer.from(`${apiKey.key_id}.${timestamp}`), {
    key: createPrivateKey({ key: apiKey.private_key, format: "jwk" }),
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");

  const minted = await rawRequest<{ access_token: string; expires_in: string | number }>(
    "POST",
    "/v1/auth/api-key/token",
    { body: { key_id: apiKey.key_id, timestamp, signature }, anonymous: true, retry: true },
    undefined,
  );
  const claims = JSON.parse(Buffer.from(minted.access_token.split(".")[1], "base64url").toString("utf8")) as {
    exp?: number;
    tm?: { organization_id?: string };
  };
  const organizationId = claims.tm?.organization_id;
  if (!organizationId) {
    throw new GatewayError(0, "not_configured", "not_an_organization_key", "This API key is not an organization key", undefined);
  }
  const expiresAt = claims.exp
    ? claims.exp * 1000
    : typeof minted.expires_in === "string"
      ? Date.parse(minted.expires_in)
      : Date.now() + 3600_000;
  return { token: minted.access_token, expiresAt, organizationId };
}

async function getToken(force = false): Promise<TokenState> {
  const current = globalToken.__unwrapToken;
  // Mint again five minutes early: there is no refresh token.
  if (!force && current && current.expiresAt - Date.now() > 5 * 60_000) return current;
  if (!globalToken.__unwrapMint) {
    globalToken.__unwrapMint = mintToken()
      .then((state) => {
        globalToken.__unwrapToken = state;
        return state;
      })
      .finally(() => {
        globalToken.__unwrapMint = undefined;
      });
  }
  return globalToken.__unwrapMint;
}

/** Test hook: forget the cached token. */
export function resetGatewayToken() {
  globalToken.__unwrapToken = undefined;
  globalToken.__unwrapMint = undefined;
}

async function rawRequest<T>(method: string, path: string, options: RequestOptions, token: string | undefined): Promise<T> {
  const maxAttempts = options.retry ? 4 : 1;
  let lastError: GatewayError | undefined;
  let rateLimitWaits = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const requestId = randomUUID();
    const headers: Record<string, string> = { Accept: "application/json", "X-Request-Id": requestId };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = `Bearer ${token}`;
    if (options.userId) headers["TM-On-Behalf-Of"] = options.userId;

    let response: Response;
    try {
      response = await fetch(`${env.apiBase}${path}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
        cache: "no-store",
      });
    } catch (cause) {
      lastError = new GatewayError(0, "network", "network", `True Markets could not be reached: ${String(cause)}`, requestId);
      if (attempt < maxAttempts) {
        await sleep(400 * 2 ** (attempt - 1));
        continue;
      }
      throw lastError;
    }

    if (response.ok) {
      const text = await response.text();
      return (text ? JSON.parse(text) : {}) as T;
    }

    let body: { type?: string; code?: string; message?: string; request_id?: string } = {};
    try {
      body = await response.json();
    } catch {
      /* a non-JSON error body still becomes a GatewayError below */
    }
    lastError = new GatewayError(
      response.status,
      body.type || "unknown",
      body.code,
      body.message || `True Markets answered ${response.status}`,
      body.request_id || requestId,
    );

    // 429 is always safe to retry: the request was not processed.
    if (response.status === 429 && rateLimitWaits < 3) {
      rateLimitWaits++;
      const reset = Number(response.headers.get("X-RateLimit-Reset") || "1");
      await sleep(Math.min(Math.max(reset, 1), 10) * 1000);
      attempt--; // a rate-limited call does not use up an attempt
      continue;
    }
    if (options.retry && response.status >= 500 && attempt < maxAttempts) {
      await sleep(500 * 2 ** (attempt - 1));
      continue;
    }
    throw lastError;
  }
  throw lastError ?? new GatewayError(0, "unknown", undefined, "request failed", undefined);
}

async function request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
  if (options.anonymous) return rawRequest<T>(method, path, options, undefined);
  const state = await getToken();
  try {
    return await rawRequest<T>(method, path, options, state.token);
  } catch (error) {
    // A 401 usually means the token aged out early. Mint once and try again.
    if (error instanceof GatewayError && error.status === 401) {
      const fresh = await getToken(true);
      return rawRequest<T>(method, path, options, fresh.token);
    }
    throw error;
  }
}

export const gateway = {
  async organizationId(): Promise<string> {
    return (await getToken()).organizationId;
  },

  /**
   * Create a user and their wallets, or return the existing one. Safe to repeat:
   * a 503 or an empty wallets array means the wallets are still being created.
   */
  async createUser(externalRefId: string, signerPublicKey: string): Promise<GatewayUser> {
    const organizationId = await this.organizationId();
    let last: unknown;
    for (let attempt = 1; attempt <= 6; attempt++) {
      try {
        const user = await request<GatewayUser>("POST", `/v1/account/organizations/${organizationId}/users`, {
          body: { external_ref_id: externalRefId, signer_public_key: signerPublicKey },
        });
        if (user.wallets?.length) return user;
        last = new GatewayError(503, "unavailable", "wallets_pending", "The wallets are still being created", undefined);
      } catch (error) {
        if (!(error instanceof GatewayError) || (error.status !== 503 && error.status !== 0)) throw error;
        last = error;
      }
      await sleep(1500);
    }
    throw last;
  },

  /** The users this organization trades for, newest first (first page only). */
  async listUsers(limit = 100): Promise<Array<{ user_id: string; external_ref_id?: string; created_at?: string }>> {
    const organizationId = await this.organizationId();
    const page = await request<{ data?: Array<{ user_id: string; external_ref_id?: string; created_at?: string }> }>(
      "GET",
      `/v1/account/organizations/${organizationId}/users?limit=${limit}`,
      { retry: true },
    );
    return page.data ?? [];
  },

  async getUser(userId: string): Promise<GatewayUser> {
    const organizationId = await this.organizationId();
    return request<GatewayUser>("GET", `/v1/account/organizations/${organizationId}/users/${userId}`, { retry: true });
  },

  async balances(userId: string): Promise<Balance[]> {
    const result = await request<{ data: Balance[] }>("GET", "/v1/gateway/balances", { userId, retry: true });
    return result.data ?? [];
  },

  async quote(userId: string, body: { asset_id: string; qty: string; qty_unit: "base" | "quote"; side: "buy" | "sell" }) {
    return request<{ qty: string; price: string; notional: string; fee: string }>("POST", "/v1/gateway/quotes", {
      userId,
      body,
      retry: true,
    });
  },

  /** Creating an order moves nothing, so a timed-out create can be repeated. */
  async createOrder(
    userId: string,
    body: { asset_id: string; qty: string; qty_unit: "base" | "quote"; side: "buy" | "sell"; type: "market" },
  ): Promise<CreateOrderResponse> {
    return request<CreateOrderResponse>("POST", "/v1/gateway/orders", { userId, body, retry: true });
  },

  /** Never retried: an unknown outcome is resolved by reading the order. */
  async executeOrder(userId: string, orderId: string, signatures: string[]): Promise<{ status: OrderStatus }> {
    return request<{ status: OrderStatus }>("POST", `/v1/gateway/orders/${orderId}/execute`, {
      userId,
      body: { signatures, auth_type: "api_key" },
      timeoutMs: 60_000,
    });
  },

  async getOrder(userId: string, orderId: string): Promise<OrderDetail> {
    return request<OrderDetail>("GET", `/v1/gateway/orders/${orderId}`, { userId, retry: true });
  },

  async createTransfer(userId: string, body: { asset_id: string; qty: string; to: string }): Promise<TransferDetail> {
    return request<TransferDetail>("POST", "/v1/gateway/transfers", {
      userId,
      body: { ...body, qty_unit: "base" },
    });
  },

  /** Never retried: an unknown outcome is resolved by reading the transfer. */
  async executeTransfer(userId: string, transferId: string, signatures: string[]): Promise<TransferDetail> {
    return request<TransferDetail>("POST", `/v1/gateway/transfers/${transferId}/execute`, {
      userId,
      body: { signatures, auth_type: "api_key" },
      timeoutMs: 90_000,
    });
  },

  async getTransfer(userId: string, transferId: string): Promise<TransferDetail> {
    return request<TransferDetail>("GET", `/v1/gateway/transfers/${transferId}`, { userId, retry: true });
  },

  async listTransfers(userId: string): Promise<TransferDetail[]> {
    const result = await request<{ data: TransferDetail[] }>("GET", "/v1/gateway/transfers?limit=20", {
      userId,
      retry: true,
    });
    return result.data ?? [];
  },

  async transactions(userId: string): Promise<Transaction[]> {
    const result = await request<{ data: Transaction[] }>("GET", "/v1/gateway/transactions?limit=25", {
      userId,
      retry: true,
    });
    return result.data ?? [];
  },

  /** What the country this server calls from is allowed to trade. */
  async availability(): Promise<{ country: string; allowed_asset_classes: string[]; allowed_product_types: string[] }> {
    return request("GET", "/v1/gateway/assets/availability", { anonymous: true, retry: true });
  },

  async restrictions(): Promise<{ data: { asset_class?: string; venue?: string; product_type?: string; countries: { code: string; name: string }[] }[] }> {
    return request("GET", "/v1/gateway/assets/restrictions", { anonymous: true, retry: true });
  },

  async publicGet<T>(path: string): Promise<T> {
    return request<T>("GET", path, { anonymous: true, retry: true });
  },
};

export function isGatewayError(error: unknown): error is GatewayError {
  return error instanceof GatewayError;
}
