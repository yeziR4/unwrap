import { readFileSync } from "node:fs";

/**
 * All configuration comes from the environment. Nothing here is sent to the browser.
 *
 *   TM_API_KEY_JSON  contents of the organization API key file from the True Markets dashboard
 *   TM_KEY_FILE      or a path to that file (local development)
 *   TM_API_BASE      defaults to production; point at the mock Gateway for tests
 *   SIGNER_SEED      secret that every gift wallet's signer key is derived from
 */

export type ApiKeyFile = {
  key_id: string;
  private_key: { kty: string; crv: string; d: string; x: string; y: string };
};

function readApiKey(): ApiKeyFile | null {
  const inline = process.env.TM_API_KEY_JSON;
  const file = process.env.TM_KEY_FILE;
  try {
    if (inline) return JSON.parse(inline) as ApiKeyFile;
    if (file) return JSON.parse(readFileSync(file, "utf8")) as ApiKeyFile;
  } catch {
    throw new Error("The True Markets API key could not be parsed as JSON");
  }
  return null;
}

let cachedKey: ApiKeyFile | null | undefined;

export const env = {
  get apiBase(): string {
    return (process.env.TM_API_BASE || "https://api.truemarkets.co").replace(/\/+$/, "");
  },
  get apiKey(): ApiKeyFile | null {
    if (cachedKey === undefined) cachedKey = readApiKey();
    return cachedKey;
  },
  get signerSeed(): string | null {
    const seed = process.env.SIGNER_SEED;
    return seed && seed.length >= 32 ? seed : null;
  },
  /** On Vercel only Upstash survives between requests; a gift holding real money must not live in memory. */
  get durableStore(): boolean {
    return Boolean(this.upstash) || !process.env.VERCEL;
  },
  /** Live gifts need the organization key, the signer seed and storage that lasts. */
  get liveEnabled(): boolean {
    return Boolean(this.apiKey && this.signerSeed && this.durableStore);
  },
  get sessionSecret(): string {
    return process.env.SESSION_SECRET || this.signerSeed || "dev-only-session-secret-change-me";
  },
  get cronSecret(): string | null {
    return process.env.CRON_SECRET || null;
  },
  get upstash(): { url: string; token: string } | null {
    const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
    return url && token ? { url, token } : null;
  },
  /** Days a ready gift waits to be claimed before it can be refunded. */
  get claimWindowDays(): number {
    return Number(process.env.CLAIM_WINDOW_DAYS || 30);
  },
  /** Hours an unpaid gift stays open. */
  get fundingWindowHours(): number {
    return Number(process.env.FUNDING_WINDOW_HOURS || 24);
  },
  get minGiftUsd(): number {
    return Number(process.env.MIN_GIFT_USD || 10);
  },
  get maxGiftUsd(): number {
    return Number(process.env.MAX_GIFT_USD || 500);
  },
  get isProd(): boolean {
    return process.env.NODE_ENV === "production";
  },
};

/** Test hook: forget the cached API key after the environment changes. */
export function resetEnvCache() {
  cachedKey = undefined;
}
