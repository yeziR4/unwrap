import { randomUUID } from "node:crypto";
import { ZodError } from "zod";
import { AppError } from "./errors";
import { env } from "./env";
import { gateway, isGatewayError } from "./gateway";
import { BusyError, getStore } from "./store";

const noStore = { "Cache-Control": "no-store" };

export function json(data: unknown, init: { status?: number; headers?: Record<string, string> } = {}) {
  return Response.json(data, { status: init.status ?? 200, headers: { ...noStore, ...init.headers } });
}

function fail(status: number, code: string, message: string, requestId: string) {
  return Response.json({ error: { code, message, requestId } }, { status, headers: noStore });
}

/** Wrap a route handler: one error shape, a request id on every failure, no stack traces to the browser. */
export function route<Args extends unknown[]>(handler: (request: Request, ...args: Args) => Promise<Response>) {
  return async (request: Request, ...args: Args): Promise<Response> => {
    const requestId = randomUUID();
    try {
      if (request.method !== "GET" && request.method !== "HEAD") assertSameOrigin(request);
      return await handler(request, ...args);
    } catch (error) {
      if (error instanceof AppError) return fail(error.status, error.code, error.message, requestId);
      if (error instanceof ZodError) {
        const first = error.issues[0];
        return fail(400, "invalid", first ? `${first.path.join(".") || "request"}: ${first.message}` : "Invalid request", requestId);
      }
      if (error instanceof BusyError) return fail(409, "busy", "That is already in progress. Give it a moment.", requestId);
      if (isGatewayError(error)) {
        const id = error.requestId || requestId;
        if (error.code === "country_restricted") {
          return fail(451, "country_restricted", "True Markets does not offer tokenized stocks from this region.", id);
        }
        if (error.code === "not_configured") return fail(503, "not_configured", "Live gifts are not switched on here yet.", id);
        if (error.code === "amount_below_minimum") {
          return fail(422, "below_minimum", "True Markets cannot move less than $5 at a time. Nothing was sent.", id);
        }
        if (error.status === 422 && error.type === "failed_precondition" && !error.code) {
          return fail(422, "limit", "This app has reached a True Markets limit. Please try again later.", id);
        }
        console.error(`[gateway] ${error.status} ${error.type}/${error.code ?? "-"} ${error.message} request_id=${id}`);
        return fail(502, "gateway", "True Markets could not complete that just now. Nothing was lost. Try again.", id);
      }
      console.error(`[unwrap] ${requestId}`, error);
      return fail(500, "internal", "Something went wrong on our side.", requestId);
    }
  };
}

/** Browsers send Origin on cross-site POSTs. Refuse any that is not this site. */
function assertSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return;
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  try {
    if (new URL(origin).host !== host) throw new AppError("forbidden", "Cross-site requests are not allowed.", 403);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("forbidden", "Cross-site requests are not allowed.", 403);
  }
}

export function clientIp(request: Request): string {
  return (request.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "local";
}

/** Fixed-window rate limit per client. */
export async function rateLimit(request: Request, name: string, limit: number, windowSeconds: number) {
  const bucket = Math.floor(Date.now() / (windowSeconds * 1000));
  const count = await getStore().increment(`rate:${name}:${clientIp(request)}:${bucket}`, windowSeconds + 5);
  if (count > limit) throw new AppError("rate_limited", "Too many requests. Wait a moment and try again.", 429);
}

export function originOf(request: Request): string {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/+$/, "");
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || "localhost:3000";
  const proto = request.headers.get("x-forwarded-proto") || (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`;
}

/* ---------- country gate ---------- */

const geoCache = globalThis as unknown as { __unwrapRestricted?: { at: number; codes: Map<string, string> } };

/** Countries where True Markets does not offer tokenized stocks, read live from the Gateway. */
export async function stockRestrictedCountries(): Promise<Map<string, string>> {
  const cached = geoCache.__unwrapRestricted;
  if (cached && Date.now() - cached.at < 3600_000) return cached.codes;
  try {
    const { data } = await gateway.restrictions();
    const rule = data.find((entry) => entry.asset_class === "stock");
    const codes = new Map((rule?.countries ?? []).map((country) => [country.code.toUpperCase(), country.name]));
    geoCache.__unwrapRestricted = { at: Date.now(), codes };
    return codes;
  } catch {
    return cached?.codes ?? new Map();
  }
}

export function countryOf(request: Request): string | null {
  const code = request.headers.get("x-vercel-ip-country") || request.headers.get("cf-ipcountry");
  return code && /^[A-Za-z]{2}$/.test(code) ? code.toUpperCase() : null;
}

/** Null when the visitor may hold tokenized stocks; otherwise the country name. */
export async function restrictedCountryName(request: Request): Promise<string | null> {
  if (process.env.GEO_GATE === "off") return null;
  const code = countryOf(request);
  if (!code) return null;
  return (await stockRestrictedCountries()).get(code) ?? null;
}

export async function assertStocksAllowed(request: Request) {
  const name = await restrictedCountryName(request);
  if (name) {
    throw new AppError("country_restricted", `Tokenized stocks are not offered in ${name}, so live gifts are unavailable there. Demo gifts still work.`, 451);
  }
}

export function assertCron(request: Request) {
  const secret = env.cronSecret;
  if (!secret) {
    if (env.isProd) throw new AppError("forbidden", "Cron is not configured.", 403);
    return;
  }
  if (request.headers.get("authorization") !== `Bearer ${secret}`) throw new AppError("forbidden", "Not allowed.", 403);
}
