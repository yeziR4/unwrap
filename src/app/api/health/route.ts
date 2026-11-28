import { getCatalog } from "@/lib/server/catalog";
import { env } from "@/lib/server/env";
import { gateway } from "@/lib/server/gateway";
import { json, route } from "@/lib/server/http";

/** Is the Gateway reachable, is the key working, and can this server's region trade stocks? */
export const GET = route(async () => {
  const checks: Record<string, unknown> = { liveEnabled: env.liveEnabled, store: env.upstash ? "upstash" : process.env.VERCEL ? "memory (not durable: add Upstash Redis)" : "file" };
  try {
    const catalog = await getCatalog();
    checks.catalog = { giftableStocks: catalog.giftable.length, usdcOnSolana: Boolean(catalog.usdc) };
  } catch {
    checks.catalog = "unreachable";
  }
  try {
    const availability = await gateway.availability();
    checks.serverRegion = { country: availability.country, stocksAllowed: availability.allowed_asset_classes.includes("stock") };
  } catch {
    checks.serverRegion = "unknown";
  }
  if (env.liveEnabled) {
    try {
      await gateway.organizationId();
      checks.organizationToken = "ok";
    } catch {
      checks.organizationToken = "failed";
    }
  }
  return json(checks);
});
