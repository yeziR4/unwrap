"use client";

import Link from "next/link";
import QRCode from "qrcode";
import { useCallback, useEffect, useRef, useState } from "react";
import { GiftCard } from "@/components/GiftCard";
import { Button, CopyButton, DemoBadge, ErrorNotice, Notice, Sheet, Spinner } from "@/components/ui";
import { api, ApiFailure, describeError } from "@/lib/client/api";
import { daysUntil, shares, shortAddress, timeAgo, usd } from "@/lib/client/format";
import type { GiftStatus, SenderGift } from "@/lib/shared/types";

const ACTIVE: GiftStatus[] = ["awaiting_funds", "funded", "buying", "claiming", "refunding"];

const STEPS = ["Paid", "Stock bought", "Link shared", "Claimed"];

function stepIndex(status: GiftStatus): number {
  switch (status) {
    case "awaiting_funds":
      return 0;
    case "funded":
    case "buying":
      return 1;
    case "ready":
    case "claiming":
      return 2;
    case "claimed":
      return 4;
    default:
      return -1;
  }
}

export function SenderView({ token }: { token: string }) {
  const [gift, setGift] = useState<SenderGift | null>(null);
  const [error, setError] = useState<{ message: string; requestId?: string } | null>(null);
  const [missing, setMissing] = useState(false);
  const [acting, setActing] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundTo, setRefundTo] = useState("");
  const failures = useRef(0);

  const load = useCallback(async () => {
    try {
      const data = await api<{ gift: SenderGift }>(`/api/gifts/manage/${token}`);
      setGift(data.gift);
      failures.current = 0;
      setError(null);
    } catch (cause) {
      if (cause instanceof ApiFailure && cause.status === 404) setMissing(true);
      // One failed poll is noise; show an error only if it keeps failing.
      else if (++failures.current >= 3) setError(describeError(cause));
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  // Poll quickly while something is in flight, slowly while waiting to be claimed.
  const status = gift?.status;
  useEffect(() => {
    if (!status || ["claimed", "refunded", "cancelled"].includes(status)) return;
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, ACTIVE.includes(status) ? 3000 : 15000);
    return () => clearInterval(interval);
  }, [status, load]);

  async function act(body: { action: "simulate_payment" } | { action: "refund"; to?: string }) {
    setActing(true);
    setError(null);
    try {
      const data = await api<{ gift: SenderGift }>(`/api/gifts/manage/${token}`, { body });
      setGift(data.gift);
      setRefundOpen(false);
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setActing(false);
    }
  }

  if (missing) {
    return (
      <div className="mx-auto max-w-md py-16 text-center">
        <h1 className="font-display text-3xl font-semibold">We can’t find that gift</h1>
        <p className="mt-3 text-soft">The link may be incomplete. Gifts you sent from this browser are listed on the home page.</p>
        <Link href="/" className="mt-6 inline-block font-semibold underline underline-offset-4">
          Go home
        </Link>
      </div>
    );
  }
  if (!gift) {
    return (
      <div className="grid gap-8 lg:grid-cols-[1fr_22rem]">
        <div className="skeleton h-96" />
        <div className="skeleton aspect-[1.586]" />
      </div>
    );
  }

  const demo = gift.mode === "demo";
  const current = stepIndex(gift.status);
  const sharesText = gift.shares ? `${shares(gift.shares)} shares` : usd(gift.amountUsd, 0);

  return (
    <div className="grid gap-10 lg:grid-cols-[1fr_22rem]">
      <div className="min-w-0 space-y-8">
        <header>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-display text-4xl font-semibold tracking-tight">{headline(gift)}</h1>
            {demo && <DemoBadge />}
          </div>
          <p className="mt-2 text-soft">{subhead(gift)}</p>
        </header>

        {current >= 0 && (
          <ol className="flex items-center" aria-label="Progress">
            {STEPS.map((label, index) => {
              const done = index < current;
              const active = index === current;
              return (
                <li key={label} className="flex flex-1 items-center last:flex-none">
                  <span className="flex flex-col items-center gap-1.5">
                    <span
                      className={`flex h-8 w-8 items-center justify-center rounded-full text-sm font-semibold transition ${
                        done ? "bg-pine text-white" : active ? "bg-ink text-paper ring-4 ring-ink/10" : "bg-wash text-faint"
                      }`}
                    >
                      {done ? "✓" : index + 1}
                    </span>
                    <span className={`whitespace-nowrap text-[11px] font-medium ${done || active ? "text-ink" : "text-faint"}`}>{label}</span>
                  </span>
                  {index < STEPS.length - 1 && <span className={`mx-1 mb-5 h-0.5 flex-1 rounded ${done ? "bg-pine" : "bg-line"}`} />}
                </li>
              );
            })}
          </ol>
        )}

        <ErrorNotice error={error} />
        {gift.notice && <Notice tone="warn">{gift.notice}</Notice>}

        {gift.status === "awaiting_funds" && <PayPanel gift={gift} onSimulate={() => act({ action: "simulate_payment" })} acting={acting} />}

        {(gift.status === "funded" || gift.status === "buying") && (
          <Panel>
            <div className="flex items-center gap-4">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-gold-soft text-[#8a5a00]">
                <Spinner className="h-5 w-5" />
              </span>
              <div>
                <p className="font-semibold">
                  {usd(gift.fundedUsd)} received. Buying {gift.asset.name} at the market price…
                </p>
                <p className="mt-0.5 text-sm text-soft">This usually takes a few seconds. You can keep this page open or come back later.</p>
              </div>
            </div>
          </Panel>
        )}

        {(gift.status === "ready" || gift.status === "claiming") && gift.claimUrl && <SharePanel gift={gift} />}

        {gift.status === "claimed" && (
          <Panel>
            <p className="text-lg font-semibold">🎉 {gift.recipientName} unwrapped it{gift.claimedAt ? ` ${timeAgo(gift.claimedAt)}` : ""}.</p>
            <p className="mt-1 text-sm text-soft">
              {shares(gift.shares)} shares of {gift.asset.name} now sit in a wallet only their device can sign for.
            </p>
            {gift.claimExplorerUrl && <ExplorerLink href={gift.claimExplorerUrl} label="See the delivery on-chain" />}
          </Panel>
        )}

        {(gift.status === "refunding" || gift.status === "refunded") && (
          <Panel>
            <p className="font-semibold">{gift.status === "refunded" ? "This gift was refunded." : "Refunding this gift…"}</p>
            <p className="mt-1 text-sm text-soft">
              {gift.status === "refunded"
                ? demo
                  ? "It was a demo, so no money moved."
                  : `${usd(gift.refund?.amountUsd)} in USDC was sent to ${shortAddress(gift.refund?.to, 6, 6)}.`
                : "The stock is being sold and the USDC sent back. This takes a moment."}
            </p>
            {gift.refund?.explorerUrl && <ExplorerLink href={gift.refund.explorerUrl} label="See the refund on-chain" />}
          </Panel>
        )}

        {gift.status === "cancelled" && (
          <Panel>
            <p className="font-semibold">This gift was cancelled before it was paid for.</p>
            <Link href="/new" className="mt-2 inline-block text-sm font-semibold underline underline-offset-4">
              Start a new gift
            </Link>
          </Panel>
        )}

        {gift.order?.executedQty && gift.status !== "awaiting_funds" && (
          <section aria-labelledby="receipt">
            <h2 id="receipt" className="text-sm font-semibold uppercase tracking-wider text-faint">
              Receipt
            </h2>
            <dl className="mt-3 divide-y divide-line rounded-3xl border border-line bg-card text-sm">
              <Row label="You paid" value={`${usd(gift.fundedUsd)} USDC`} />
              {/* After a top-up the gift holds more than the latest order bought: show the total, and say which buy the price is from. */}
              <Row label="Bought" value={`${shares(gift.shares ?? gift.order.executedQty)} ${gift.asset.symbol}`} />
              <Row label={toppedUp(gift) ? "Price per share, latest buy" : "Price per share"} value={usd(gift.order.vwap)} />
              <Row label={toppedUp(gift) ? "Fee, latest buy" : "Fee"} value={demo ? "None (demo)" : `${usd(gift.order.fee, 4)} USDC`} />
              <Row label="Worth now" value={usd(gift.valueUsd)} />
              {gift.order.explorerUrl && <Row label="Transaction" value={<ExplorerLink href={gift.order.explorerUrl} label="View on-chain" inline />} />}
            </dl>
          </section>
        )}

        {["awaiting_funds", "funded", "ready"].includes(gift.status) && (
          <button type="button" onClick={() => setRefundOpen(true)} className="text-sm font-medium text-soft underline-offset-4 hover:text-down hover:underline">
            {gift.status === "awaiting_funds" ? "Cancel this gift" : "Cancel and get a refund"}
          </button>
        )}

        {gift.events.length > 0 && (
          <details className="rounded-3xl border border-line bg-card/70 px-5 py-4 text-sm">
            <summary className="cursor-pointer font-semibold text-soft">Activity log</summary>
            <ul className="mt-3 space-y-2.5">
              {[...gift.events].reverse().map((event, index) => (
                <li key={index} className="flex gap-3">
                  <span className="w-20 shrink-0 text-xs text-faint">{timeAgo(event.at)}</span>
                  <span className="min-w-0">
                    <span className="font-medium">{event.type.replace(/_/g, " ")}</span>
                    {event.detail && <span className="text-soft"> — {event.detail}</span>}
                    {event.link && (
                      <>
                        {" "}
                        <a href={event.link} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                          tx
                        </a>
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      <aside className="lg:sticky lg:top-20 lg:self-start">
        <GiftCard
          theme={gift.theme}
          stockName={gift.asset.name}
          ticker={gift.asset.ticker}
          icon={gift.asset.icon}
          recipientName={gift.recipientName}
          senderName={gift.senderName}
          headline={gift.shares ? usd(gift.valueUsd) : usd(gift.amountUsd, 0)}
          subline={gift.shares ? sharesText : "to be bought"}
          demo={demo}
        />
        {gift.message && <p className="mt-4 rounded-2xl border border-line bg-card px-4 py-3 text-sm italic leading-relaxed text-soft">“{gift.message}”</p>}
        <p className="mt-4 text-xs leading-relaxed text-faint">
          Keep this page’s link private: it is the only way to manage or cancel this gift. It is saved in this browser under “Gifts you sent”.
        </p>
      </aside>

      <Sheet open={refundOpen} onClose={() => setRefundOpen(false)} title={gift.status === "awaiting_funds" ? "Cancel this gift?" : "Cancel and refund?"}>
        {gift.status === "awaiting_funds" ? (
          <p className="text-sm leading-relaxed text-soft">Nothing has been paid, so there is nothing to refund. The payment address will stop being watched.</p>
        ) : (
          <div className="space-y-3 text-sm leading-relaxed text-soft">
            <p>
              {demo
                ? "This is a demo gift, so no money moves."
                : `The ${gift.asset.name} stock will be sold at the market price and the USDC sent back. You may get slightly more or less than you paid.`}
            </p>
            {!demo && (
              <label className="block">
                <span className="mb-1.5 block font-medium text-ink">Refund to (Solana address)</span>
                <input
                  value={refundTo}
                  onChange={(event) => setRefundTo(event.target.value.trim())}
                  placeholder={gift.refundAddressKnown ? "Leave empty to use the wallet that paid" : "Your Solana wallet address"}
                  className="h-12 w-full rounded-2xl border border-line bg-card px-4 font-mono text-sm outline-none focus:border-ink/40"
                />
              </label>
            )}
          </div>
        )}
        <div className="mt-5 flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={() => setRefundOpen(false)}>
            Keep the gift
          </Button>
          <Button variant="danger" className="flex-1" loading={acting} disabled={!demo && gift.status !== "awaiting_funds" && !gift.refundAddressKnown && !refundTo} onClick={() => act({ action: "refund", to: refundTo || undefined })}>
            {gift.status === "awaiting_funds" ? "Cancel gift" : "Refund"}
          </Button>
        </div>
        <div className="mt-3">
          <ErrorNotice error={error} />
        </div>
      </Sheet>
    </div>
  );
}

function headline(gift: SenderGift): string {
  switch (gift.status) {
    case "awaiting_funds":
      return gift.mode === "demo" ? "Pay for your demo gift" : "Pay for your gift";
    case "funded":
    case "buying":
      return "Wrapping your gift…";
    case "ready":
    case "claiming":
      return "It's wrapped. Send the link.";
    case "claimed":
      return "Gift delivered";
    case "refunding":
      return "Refund in progress";
    case "refunded":
      return "Gift refunded";
    default:
      return "Gift cancelled";
  }
}

function subhead(gift: SenderGift): string {
  const stock = gift.asset.name;
  switch (gift.status) {
    case "awaiting_funds":
      return `${usd(gift.amountUsd, 0)} of ${stock} for ${gift.recipientName}. The stock is bought the moment your payment arrives.`;
    case "ready": {
      const days = daysUntil(gift.expiresAt);
      return `${gift.recipientName} can open it any time${days !== null ? ` in the next ${days} days` : ""}. After that it is refunded to you.`;
    }
    case "claiming":
      return `${gift.recipientName} is opening it right now.`;
    case "claimed":
      return `${stock} for ${gift.recipientName}, from ${gift.senderName}.`;
    default:
      return `${stock} for ${gift.recipientName}.`;
  }
}

function Panel({ children }: { children: React.ReactNode }) {
  return <section className="animate-rise rounded-3xl border border-line bg-card p-5 shadow-card sm:p-6">{children}</section>;
}

/** True when the gift holds more than its latest order bought, which means it was topped up. */
function toppedUp(gift: SenderGift) {
  const latest = Number(gift.order?.executedQty ?? 0);
  return latest > 0 && Number(gift.shares ?? 0) > latest * 1.001;
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 px-5 py-3">
      <dt className="text-soft">{label}</dt>
      <dd className="text-right font-medium tabular-nums">{value}</dd>
    </div>
  );
}

function ExplorerLink({ href, label, inline }: { href: string; label: string; inline?: boolean }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={`font-semibold text-pine underline underline-offset-4 ${inline ? "" : "mt-3 inline-block text-sm"}`}>
      {label} ↗
    </a>
  );
}

function PayPanel({ gift, onSimulate, acting }: { gift: SenderGift; onSimulate: () => void; acting: boolean }) {
  const [qr, setQr] = useState<string | null>(null);
  const demo = gift.mode === "demo";
  const address = gift.depositAddress ?? "";
  // Solana Pay: wallets that scan this prefill the address, the token and the amount.
  const payUrl = `solana:${address}?amount=${gift.amountUsd}&spl-token=${gift.depositAsset.mint}&label=Unwrap&message=${encodeURIComponent(`Gift for ${gift.recipientName}`)}`;

  useEffect(() => {
    if (demo || !address) return;
    QRCode.toDataURL(payUrl, { margin: 1, width: 360, color: { dark: "#1c1a17", light: "#ffffff" } })
      .then(setQr)
      .catch(() => setQr(null));
  }, [demo, address, payUrl]);

  if (demo) {
    return (
      <Panel>
        <p className="font-semibold">In a real gift, you would send {usd(gift.amountUsd, 0)} in USDC to the gift’s own wallet here.</p>
        <p className="mt-1 text-sm text-soft">This is a demo, so press the button and we will pretend the payment arrived. Everything after it runs on live prices.</p>
        <Button variant="ribbon" size="lg" className="mt-5 w-full sm:w-auto" onClick={onSimulate} loading={acting}>
          Simulate the payment
        </Button>
      </Panel>
    );
  }

  return (
    <Panel>
      <div className="grid gap-6 sm:grid-cols-[auto_1fr] sm:items-center">
        <div className="mx-auto h-44 w-44 overflow-hidden rounded-2xl border border-line bg-white p-2">
          {/* eslint-disable-next-line @next/next/no-img-element -- a data URL generated in this browser */}
          {qr ? <img src={qr} alt="Payment QR code" className="h-full w-full" /> : <div className="skeleton h-full w-full" />}
        </div>
        <div className="min-w-0 space-y-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-faint">Send exactly</p>
            <p className="font-display text-3xl font-semibold">
              {gift.amountUsd} <span className="text-xl text-soft">USDC on Solana</span>
            </p>
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-faint">To this address</p>
            <p className="mt-1 break-all font-mono text-sm">{address}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <CopyButton value={address} label="Copy address" />
              <CopyButton value={gift.amountUsd} label="Copy amount" />
            </div>
          </div>
        </div>
      </div>
      <div className="mt-5 flex items-center gap-3 rounded-2xl bg-wash/70 px-4 py-3 text-sm text-soft">
        <Spinner className="shrink-0" />
        <span>Waiting for your payment. This page updates on its own; you can close it and come back.</span>
      </div>
      <ul className="mt-4 space-y-1.5 text-xs leading-relaxed text-faint">
        <li>• This wallet belongs to this gift alone. Send USDC on Solana only: other tokens or networks will not arrive.</li>
        <li>• Whatever arrives is what gets invested, so a different amount simply makes a bigger or smaller gift (minimum $1).</li>
        <li>• True Markets pays the network fees. The address stays open for 24 hours.</li>
      </ul>
    </Panel>
  );
}

function SharePanel({ gift }: { gift: SenderGift }) {
  const url = gift.claimUrl!;
  const text = `${gift.senderName} sent you a gift: a piece of ${gift.asset.name}. Unwrap it here:`;
  const [canShare, setCanShare] = useState(false);
  useEffect(() => setCanShare(typeof navigator !== "undefined" && typeof navigator.share === "function"), []);
  return (
    <Panel>
      <p className="font-semibold">
        {shares(gift.shares)} shares of {gift.asset.name} are wrapped and waiting for {gift.recipientName}.
      </p>
      <p className="mt-1 text-sm text-soft">Send them this link. Whoever opens it first can claim the gift, so share it only with them.</p>
      <div className="mt-4 flex items-center gap-2 rounded-2xl border border-line bg-paper px-3 py-2">
        <span className="min-w-0 flex-1 truncate font-mono text-sm">{url}</span>
        <CopyButton value={url} label="Copy link" />
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {canShare && (
          <Button variant="ribbon" onClick={() => navigator.share({ title: "A gift for you", text, url }).catch(() => undefined)}>
            Share…
          </Button>
        )}
        <a className="inline-flex h-11 items-center rounded-full border border-line bg-card px-5 text-sm font-semibold transition hover:border-ink/30" href={`https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}`} target="_blank" rel="noreferrer">
          WhatsApp
        </a>
        <a className="inline-flex h-11 items-center rounded-full border border-line bg-card px-5 text-sm font-semibold transition hover:border-ink/30" href={`mailto:?subject=${encodeURIComponent("A gift for you")}&body=${encodeURIComponent(`${text}\n\n${url}`)}`}>
          Email
        </a>
        <a className="inline-flex h-11 items-center rounded-full border border-line bg-card px-5 text-sm font-semibold transition hover:border-ink/30" href={url} target="_blank" rel="noreferrer">
          Preview ↗
        </a>
      </div>
      {gift.status === "claiming" && <p className="mt-4 text-sm font-medium text-pine">{gift.recipientName} is claiming it now…</p>}
    </Panel>
  );
}
