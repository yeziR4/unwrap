"use client";

import confetti from "canvas-confetti";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { GiftCard } from "@/components/GiftCard";
import { Button, DemoBadge, ErrorNotice, Notice } from "@/components/ui";
import { api, ApiFailure, describeError } from "@/lib/client/api";
import { daysUntil, shares, usd } from "@/lib/client/format";
import { getOrCreateDeviceKey } from "@/lib/client/signer";
import { signDerHex } from "@/lib/client/signer-core";
import type { PublicGift } from "@/lib/shared/types";

type Stage = "wrapped" | "unwrapping" | "open";

export function ClaimView({ token }: { token: string }) {
  const [gift, setGift] = useState<PublicGift | null>(null);
  const [restrictedCountry, setRestrictedCountry] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [stage, setStage] = useState<Stage>("wrapped");
  const [claiming, setClaiming] = useState(false);
  const [justClaimed, setJustClaimed] = useState(false);
  const [error, setError] = useState<{ message: string; requestId?: string } | null>(null);
  const celebrated = useRef(false);
  const [now, setNow] = useState(0);
  useEffect(() => setNow(Date.now()), [gift]);

  const load = useCallback(async () => {
    try {
      const data = await api<{ gift: PublicGift; restrictedCountry: string | null }>(`/api/gifts/claim/${token}`);
      setGift(data.gift);
      setRestrictedCountry(data.restrictedCountry);
      // A gift that was already opened does not need the ceremony again.
      if (data.gift.status === "claimed") setStage("open");
    } catch (cause) {
      if (cause instanceof ApiFailure && cause.status === 404) setMissing(true);
      else setError(describeError(cause));
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  // While the transfer settles, keep checking until it lands.
  const status = gift?.status;
  useEffect(() => {
    if (status !== "claiming" && status !== "funded" && status !== "buying") return;
    const interval = setInterval(load, 3000);
    return () => clearInterval(interval);
  }, [status, load]);

  useEffect(() => {
    if (status === "claimed" && justClaimed && !celebrated.current) {
      celebrated.current = true;
      const colors = ["#d93f3a", "#e2ad45", "#0f5c45", "#ffffff"];
      confetti({ particleCount: 120, spread: 80, origin: { y: 0.55 }, colors });
      setTimeout(() => confetti({ particleCount: 70, spread: 110, origin: { y: 0.5 }, colors }), 350);
    }
  }, [status, justClaimed]);

  function unwrap() {
    if (stage !== "wrapped") return;
    setStage("unwrapping");
    setTimeout(() => setStage("open"), 800);
  }

  async function claim() {
    setClaiming(true);
    setError(null);
    try {
      // The wallet key is made here, in this browser, and cannot be exported from it.
      const key = await getOrCreateDeviceKey();
      const signature = await signDerHex(key, `unwrap-claim:${token}`);
      const data = await api<{ gift: PublicGift }>(`/api/gifts/claim/${token}`, { body: { publicKey: key.publicKeyHex, signature } });
      setJustClaimed(true);
      setGift(data.gift);
    } catch (cause) {
      setError(describeError(cause));
      load();
    } finally {
      setClaiming(false);
    }
  }

  if (missing) {
    return (
      <div className="py-16 text-center">
        <h1 className="font-display text-3xl font-semibold">This gift link doesn’t work</h1>
        <p className="mt-3 text-soft">It may have been copied incompletely. Ask the person who sent it to share it again.</p>
      </div>
    );
  }
  if (!gift) {
    return (
      <div className="space-y-6">
        <ErrorNotice error={error} />
        <div className="skeleton mx-auto h-8 w-2/3" />
        <div className="skeleton aspect-[1.586] w-full" />
      </div>
    );
  }

  const demo = gift.mode === "demo";
  const claimed = gift.status === "claimed";
  const pending = gift.status === "claiming";
  const notReady = ["awaiting_funds", "funded", "buying"].includes(gift.status);
  const gone = ["refunding", "refunded", "cancelled"].includes(gift.status);
  const days = daysUntil(gift.expiresAt);
  const expired = gift.status === "ready" && gift.expiresAt !== null && now > 0 && Date.parse(gift.expiresAt) < now;

  return (
    <div className="space-y-6 text-center">
      <header className="animate-rise">
        {demo && (
          <div className="mb-3">
            <DemoBadge />
          </div>
        )}
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-ribbon">{claimed ? "It's yours" : "A gift for you"}</p>
        <h1 className="mt-2 font-display text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">
          {claimed ? `You own a piece of ${gift.asset.name}.` : stage === "open" ? `${gift.senderName} gave you ${gift.asset.name} stock.` : `${gift.recipientName}, ${gift.senderName} sent you something.`}
        </h1>
      </header>

      <button
        type="button"
        onClick={unwrap}
        disabled={stage !== "wrapped"}
        aria-label={stage === "wrapped" ? "Unwrap your gift" : undefined}
        className={`block w-full rounded-[1.6rem] text-left transition ${stage === "wrapped" ? "animate-wiggle cursor-pointer hover:scale-[1.01]" : "cursor-default"}`}
      >
        <GiftCard
          theme={gift.theme}
          stockName={gift.asset.name}
          ticker={gift.asset.ticker}
          icon={gift.asset.icon}
          recipientName={gift.recipientName}
          senderName={gift.senderName}
          headline={gift.valueUsd !== null ? usd(gift.valueUsd) : gift.costUsd ? usd(gift.costUsd) : ""}
          subline={gift.shares ? `${shares(gift.shares)} shares` : undefined}
          wrapped={stage === "wrapped"}
          unwrapping={stage === "unwrapping"}
          demo={demo}
        />
      </button>

      {stage === "wrapped" && (
        <Button variant="ribbon" size="lg" className="w-full animate-rise" onClick={unwrap}>
          Unwrap it
        </Button>
      )}

      {stage === "open" && (
        <div className="animate-rise space-y-5">
          {gift.message && (
            <figure className="rounded-3xl border border-line bg-card px-6 py-5 text-left shadow-card">
              <blockquote className="font-display text-xl leading-snug">“{gift.message}”</blockquote>
              <figcaption className="mt-2 text-sm text-soft">— {gift.senderName}</figcaption>
            </figure>
          )}

          {gift.shares && (
            <dl className="grid grid-cols-3 divide-x divide-line rounded-3xl border border-line bg-card py-4 text-center">
              <Stat label="Shares" value={shares(gift.shares)} />
              <Stat label="Worth now" value={usd(gift.valueUsd)} />
              <Stat label="Share price" value={usd(gift.price)} />
            </dl>
          )}

          <ErrorNotice error={error} />

          {claimed ? (
            <div className="space-y-3">
              <Notice tone="good">
                {demo
                  ? "This demo gift is in your demo wallet. A real gift arrives the same way, as tokenized stock on Solana."
                  : "The stock is in your wallet. Only this device can sign to sell or move it."}
              </Notice>
              <Link href="/wallet" className="inline-flex h-13 w-full items-center justify-center rounded-full bg-ink px-7 text-base font-semibold text-paper shadow-card transition hover:bg-ink/85">
                Open my wallet
              </Link>
              {gift.claimExplorerUrl && (
                <a href={gift.claimExplorerUrl} target="_blank" rel="noreferrer" className="inline-block text-sm font-semibold text-pine underline underline-offset-4">
                  See it arrive on-chain ↗
                </a>
              )}
            </div>
          ) : pending ? (
            <Notice tone="info">Your gift is on its way to your wallet. This takes a few seconds…</Notice>
          ) : gone ? (
            <Notice tone="warn">{gift.senderName} cancelled this gift, so it can no longer be claimed.</Notice>
          ) : expired ? (
            <Notice tone="warn">This gift expired before it was claimed. Ask {gift.senderName} to send a new one.</Notice>
          ) : notReady ? (
            <Notice tone="info">This gift is still being wrapped. It will be ready in a moment; this page updates on its own.</Notice>
          ) : restrictedCountry ? (
            <Notice tone="warn">
              Tokenized stocks are not offered in {restrictedCountry}, so this gift cannot be claimed from here. {gift.senderName} can cancel it for a
              full refund.
            </Notice>
          ) : (
            <div className="space-y-3">
              <Button variant="ribbon" size="lg" className="w-full" onClick={claim} loading={claiming}>
                {claiming ? "Creating your wallet…" : "Claim my gift"}
              </Button>
              <p className="text-xs leading-relaxed text-faint">
                No sign-up. Claiming creates a wallet on this device and moves the stock into it. The key to that wallet never leaves this
                browser{days !== null ? `. Claim within ${days} days` : ""}.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="px-2">
      <dt className="text-[11px] font-semibold uppercase tracking-wider text-faint">{label}</dt>
      <dd className="mt-1 font-display text-xl font-semibold tabular-nums">{value}</dd>
    </div>
  );
}
