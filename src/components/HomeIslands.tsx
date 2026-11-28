"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/client/api";
import { percent, timeAgo, usd } from "@/lib/client/format";
import { listSentGifts, type SentGift } from "@/lib/client/mygifts";
import type { PricedAsset } from "@/lib/shared/types";
import { GiftCard } from "./GiftCard";
import { Badge, StockIcon } from "./ui";

function useFeatured() {
  const [assets, setAssets] = useState<PricedAsset[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api<{ assets: PricedAsset[] }>("/api/assets", { signal: controller.signal })
      .then((data) => setAssets(data.assets))
      .catch(() => setAssets((current) => current ?? []));
    return () => controller.abort();
  }, []);
  return assets;
}

/** The hero: a wrapped gift that opens itself to show what is inside. */
export function HeroCard() {
  const apple = useFeatured()?.find((asset) => asset.ticker === "AAPL");
  const [open, setOpen] = useState(false);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    const first = setTimeout(() => setOpen(true), 1400);
    const second = setTimeout(() => setGone(true), 2200);
    return () => {
      clearTimeout(first);
      clearTimeout(second);
    };
  }, []);
  return (
    <div className="mx-auto w-full max-w-md animate-float md:max-w-none">
      <GiftCard
        theme="holiday"
        stockName="Apple"
        ticker="AAPL"
        icon={apple?.icon ?? null}
        recipientName="Tobi"
        senderName="Amara"
        headline="$25"
        subline="of Apple stock"
        wrapped={!open}
        unwrapping={open && !gone}
      />
    </div>
  );
}

/** Live prices from the Market Data API: proof the catalog is real before anyone clicks. */
export function LivePrices() {
  const assets = useFeatured();
  if (assets && assets.length === 0) return null;
  return (
    <section className="border-y border-line/70 bg-card/60">
      <div className="mx-auto flex max-w-5xl gap-3 overflow-x-auto px-4 py-4 sm:px-6 [scrollbar-width:none]">
        {(assets ?? Array.from({ length: 6 })).map((asset, index) =>
          asset ? (
            <Link
              key={asset.id}
              href={`/new?stock=${asset.ticker}`}
              className="flex shrink-0 items-center gap-3 rounded-2xl border border-line bg-card px-3.5 py-2.5 transition hover:border-ink/30"
            >
              <StockIcon icon={asset.icon} ticker={asset.ticker} size={32} />
              <span className="leading-tight">
                <span className="block text-sm font-semibold">{asset.name}</span>
                <span className="block text-xs text-soft">
                  {usd(asset.price)}{" "}
                  <span className={asset.change24h !== null && asset.change24h < 0 ? "text-down" : "text-up"}>{percent(asset.change24h)}</span>
                </span>
              </span>
            </Link>
          ) : (
            <div key={index} className="skeleton h-[54px] w-40 shrink-0" />
          ),
        )}
      </div>
    </section>
  );
}

/** Gifts sent from this browser, so the giver can find their way back. */
export function SentGifts() {
  const [gifts, setGifts] = useState<SentGift[]>([]);
  useEffect(() => setGifts(listSentGifts()), []);
  if (gifts.length === 0) return null;
  return (
    <section className="mx-auto max-w-5xl px-4 pt-10 sm:px-6">
      <h2 className="text-sm font-semibold uppercase tracking-wider text-faint">Gifts you sent from this browser</h2>
      <ul className="mt-3 grid gap-2 sm:grid-cols-2">
        {gifts.slice(0, 6).map((gift) => (
          <li key={gift.token}>
            <Link href={`/s/${gift.token}`} className="flex items-center justify-between rounded-2xl border border-line bg-card px-4 py-3 text-sm transition hover:border-ink/30">
              <span>
                <span className="font-semibold">{gift.stock}</span> <span className="text-soft">for {gift.to}</span>
              </span>
              <span className="flex items-center gap-2 text-xs text-faint">
                {gift.demo && <Badge tone="demo">Demo</Badge>}
                {timeAgo(gift.createdAt)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
