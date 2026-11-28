import { featuredAssets, searchAssets } from "@/lib/server/catalog";
import { json, rateLimit, route } from "@/lib/server/http";

/** Giftable stocks with live prices. `?q=` searches the whole catalog. */
export const GET = route(async (request) => {
  await rateLimit(request, "assets", 120, 60);
  const query = new URL(request.url).searchParams.get("q")?.slice(0, 40) ?? "";
  const assets = query.trim() ? await searchAssets(query) : await featuredAssets();
  return json({ assets });
});
