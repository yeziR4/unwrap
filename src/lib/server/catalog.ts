import type { GiftAsset, PricedAsset } from "@/lib/shared/types";
import { gateway } from "./gateway";

/**
 * The giftable catalog: tokenized stocks that settle on Solana, read live from
 * GET /v1/gateway/assets. Nothing is hard-coded except which tickers are featured.
 */

type CatalogRow = {
  id: string;
  symbol: string;
  name: string;
  chain: string | null;
  address?: string | null;
  decimals?: number;
  venue: string;
  type: string;
  asset_class?: string;
  issuer?: string;
  icon?: string;
  image?: { small?: string; thumb?: string };
  tradeable?: boolean;
  status?: string;
  stable?: boolean;
};

export const GIFT_CHAIN = "solana";

/** Tickers shown first, with the names people actually use. */
const FEATURED: Record<string, string> = {
  AAPL: "Apple",
  NVDA: "NVIDIA",
  TSLA: "Tesla",
  MSFT: "Microsoft",
  AMZN: "Amazon",
  GOOGL: "Alphabet",
  META: "Meta",
  SPY: "S&P 500",
  QQQ: "Nasdaq 100",
  GLD: "Gold",
  NFLX: "Netflix",
  KO: "Coca-Cola",
};

type Catalog = {
  loadedAt: number;
  giftable: GiftAsset[];
  byId: Map<string, GiftAsset>;
  addressById: Map<string, string>;
  usdc: { id: string; mint: string; decimals: number } | null;
  all: Map<string, CatalogRow>;
};

const cache = globalThis as unknown as {
  __unwrapCatalog?: Catalog;
  __unwrapCatalogLoad?: Promise<Catalog>;
  __unwrapPrices?: Map<string, { at: number; price: number | null; change24h: number | null }>;
};

const CATALOG_TTL_MS = 10 * 60_000;
const PRICE_TTL_MS = 30_000;

function tickerOf(row: CatalogRow): string {
  const symbol = row.symbol.toUpperCase();
  if (row.issuer === "xstocks" && symbol.endsWith("X")) return symbol.slice(0, -1);
  if (row.issuer === "ondo" && symbol.endsWith("ON")) return symbol.slice(0, -2);
  return symbol;
}

function cleanName(name: string): string {
  return name
    .replace(/\s*\((Ondo )?Tokenized\)/i, "")
    .replace(/\s+xStock$/i, "")
    .trim();
}

async function loadCatalog(): Promise<Catalog> {
  const { data } = await gateway.publicGet<{ data: CatalogRow[] }>("/v1/gateway/assets?asset_class=crypto,stock");
  const all = new Map<string, CatalogRow>();
  const byTicker = new Map<string, { asset: GiftAsset; rank: number }>();
  const addressById = new Map<string, string>();
  let usdc: Catalog["usdc"] = null;

  for (const row of data) {
    all.set(row.id, row);
    if (row.address) addressById.set(row.id, row.address);
    if (row.symbol === "USDC" && row.chain === GIFT_CHAIN && row.venue === "defi") {
      usdc = { id: row.id, mint: row.address || "", decimals: row.decimals ?? 6 };
    }
    const giftable =
      row.asset_class === "stock" &&
      row.chain === GIFT_CHAIN &&
      row.venue === "defi" &&
      row.type === "spot" &&
      row.tradeable !== false &&
      (row.status ?? "active") === "active";
    if (!giftable) continue;

    const ticker = tickerOf(row);
    // xStocks listings are preferred; Ondo fills in tickers xStocks does not list.
    const rank = row.issuer === "xstocks" ? 0 : 1;
    const existing = byTicker.get(ticker);
    if (existing && existing.rank <= rank) continue;
    byTicker.set(ticker, {
      rank,
      asset: {
        id: row.id,
        symbol: row.symbol,
        ticker,
        name: FEATURED[ticker] ?? cleanName(row.name),
        icon: row.image?.small || row.icon || null,
        chain: GIFT_CHAIN,
        issuer: row.issuer ?? null,
        decimals: row.decimals ?? 8,
      },
    });
  }

  const giftable = [...byTicker.values()].map((entry) => entry.asset).sort((a, b) => a.name.localeCompare(b.name));
  return {
    loadedAt: Date.now(),
    giftable,
    byId: new Map(giftable.map((asset) => [asset.id, asset])),
    addressById,
    usdc,
    all,
  };
}

export async function getCatalog(): Promise<Catalog> {
  const current = cache.__unwrapCatalog;
  if (current && Date.now() - current.loadedAt < CATALOG_TTL_MS) return current;
  if (!cache.__unwrapCatalogLoad) {
    cache.__unwrapCatalogLoad = loadCatalog()
      .then((catalog) => {
        cache.__unwrapCatalog = catalog;
        return catalog;
      })
      .catch((error) => {
        // A stale catalog is better than none when the refresh fails.
        if (current) return current;
        throw error;
      })
      .finally(() => {
        cache.__unwrapCatalogLoad = undefined;
      });
  }
  return cache.__unwrapCatalogLoad;
}

/** Test hook. */
export function resetCatalog() {
  cache.__unwrapCatalog = undefined;
  cache.__unwrapCatalogLoad = undefined;
  cache.__unwrapPrices = undefined;
}

export async function getGiftAsset(assetId: string): Promise<GiftAsset | null> {
  return (await getCatalog()).byId.get(assetId) ?? null;
}

export async function getUsdc() {
  const usdc = (await getCatalog()).usdc;
  if (!usdc) throw new Error("USDC on Solana is missing from the asset catalog");
  return usdc;
}

type PriceResponse = { candles?: { interval: string; openPrice: string; closePrice: string }[] };

/** Latest price and 24h change for a catalog symbol, from the public Market Data API. */
export async function getPrice(symbol: string): Promise<{ price: number | null; change24h: number | null }> {
  cache.__unwrapPrices ??= new Map();
  const cached = cache.__unwrapPrices.get(symbol);
  if (cached && Date.now() - cached.at < PRICE_TTL_MS) return cached;
  let entry = { at: Date.now(), price: null as number | null, change24h: null as number | null };
  try {
    const data = await gateway.publicGet<PriceResponse>(
      `/v1/defi/market/prices?symbol=${encodeURIComponent(symbol)}`,
    );
    const day = data.candles?.find((candle) => candle.interval === "24h");
    const latest = data.candles?.find((candle) => candle.interval === "30s") ?? data.candles?.[0] ?? day;
    const price = latest ? Number(latest.closePrice) : NaN;
    if (Number.isFinite(price) && price > 0) {
      const open = day ? Number(day.openPrice) : NaN;
      entry = {
        at: Date.now(),
        price,
        change24h: Number.isFinite(open) && open > 0 ? ((price - open) / open) * 100 : null,
      };
    }
  } catch {
    // Keep the last known price if there is one; a missing price is shown as "—".
    if (cached) entry = { ...cached, at: Date.now() - PRICE_TTL_MS + 5_000 };
  }
  cache.__unwrapPrices.set(symbol, entry);
  return entry;
}

async function withPrice(asset: GiftAsset, featured = false): Promise<PricedAsset> {
  const { price, change24h } = await getPrice(asset.symbol);
  return { ...asset, price, change24h, featured };
}

export async function featuredAssets(): Promise<PricedAsset[]> {
  const catalog = await getCatalog();
  const byTicker = new Map(catalog.giftable.map((asset) => [asset.ticker, asset]));
  const picks = Object.keys(FEATURED)
    .map((ticker) => byTicker.get(ticker))
    .filter((asset): asset is GiftAsset => Boolean(asset));
  return Promise.all(picks.map((asset) => withPrice(asset, true)));
}

export async function searchAssets(query: string, limit = 12): Promise<PricedAsset[]> {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const catalog = await getCatalog();
  const scored = catalog.giftable
    .map((asset) => {
      const ticker = asset.ticker.toLowerCase();
      const name = asset.name.toLowerCase();
      const score =
        ticker === needle ? 0 : ticker.startsWith(needle) ? 1 : name.startsWith(needle) ? 2 : name.includes(needle) ? 3 : 9;
      return { asset, score };
    })
    .filter((entry) => entry.score < 9)
    .sort((a, b) => a.score - b.score || a.asset.name.localeCompare(b.asset.name))
    .slice(0, limit);
  return Promise.all(scored.map((entry) => withPrice(entry.asset)));
}

/** Describe any catalog asset, giftable or not, for the wallet view. */
export async function describeAsset(assetId: string) {
  const catalog = await getCatalog();
  const gift = catalog.byId.get(assetId);
  if (gift) return { ...gift, stable: false };
  const row = catalog.all.get(assetId);
  if (!row) return null;
  return {
    id: row.id,
    symbol: row.symbol,
    ticker: row.asset_class === "stock" ? tickerOf(row) : row.symbol,
    name: cleanName(row.name),
    icon: row.image?.small || row.icon || null,
    chain: row.chain ?? "",
    issuer: row.issuer ?? null,
    decimals: row.decimals ?? 8,
    stable: Boolean(row.stable),
  };
}
