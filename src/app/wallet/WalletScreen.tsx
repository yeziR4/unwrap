"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Badge, Button, CopyButton, ErrorNotice, Notice, Sheet, StockIcon } from "@/components/ui";
import { api, ApiFailure, describeError } from "@/lib/client/api";
import { percent, shares, shortAddress, timeAgo, usd } from "@/lib/client/format";
import { loadDeviceKey } from "@/lib/client/signer";
import { signDerHex, stampPayload, type DeviceKey } from "@/lib/client/signer-core";
import type { Holding, PreparedAction, WalletView } from "@/lib/shared/types";

type Problem = { message: string; requestId?: string } | null;
type Flow =
  | { step: "choose"; holding: Holding }
  | { step: "address"; holding: Holding }
  | { step: "confirm"; holding: Holding; action: PreparedAction }
  | { step: "done"; holding: Holding; kind: "sell" | "withdraw"; status: string; link: string | null };

export function WalletScreen() {
  const [wallet, setWallet] = useState<WalletView | null>(null);
  const [deviceKey, setDeviceKey] = useState<DeviceKey | null>(null);
  const [state, setState] = useState<"loading" | "empty" | "ready">("loading");
  const [error, setError] = useState<Problem>(null);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [flowError, setFlowError] = useState<Problem>(null);
  const [busy, setBusy] = useState(false);
  const [address, setAddress] = useState("");

  const fetchWallet = useCallback(async () => {
    const data = await api<{ wallet: WalletView }>("/api/wallet");
    setWallet(data.wallet);
    setState("ready");
  }, []);

  /** Open a session by signing a one-time challenge with the key this device holds. */
  const signIn = useCallback(async (key: DeviceKey) => {
    const { nonce } = await api<{ nonce: string }>(`/api/wallet/session?publicKey=${key.publicKeyHex}`);
    await api("/api/wallet/session", { body: { publicKey: key.publicKeyHex, nonce, signature: await signDerHex(key, nonce) } });
  }, []);

  const load = useCallback(async () => {
    try {
      const key = await loadDeviceKey();
      setDeviceKey(key);
      if (!key) return setState("empty");
      try {
        await fetchWallet();
      } catch (cause) {
        if (!(cause instanceof ApiFailure) || cause.status !== 401) throw cause;
        await signIn(key);
        await fetchWallet();
      }
    } catch (cause) {
      if (cause instanceof ApiFailure && cause.status === 404) setState("empty");
      else {
        setError(describeError(cause));
        setState((current) => (current === "loading" ? "ready" : current));
      }
    }
  }, [fetchWallet, signIn]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (state !== "ready") return;
    const interval = setInterval(() => {
      if (document.visibilityState === "visible" && !flow) fetchWallet().catch(() => undefined);
    }, 20000);
    return () => clearInterval(interval);
  }, [state, flow, fetchWallet]);

  function closeFlow() {
    setFlow(null);
    setFlowError(null);
    setAddress("");
    setBusy(false);
  }

  async function prepare(holding: Holding, kind: "sell" | "withdraw") {
    setBusy(true);
    setFlowError(null);
    try {
      const body = kind === "sell" ? { kind, assetId: holding.assetId, demo: holding.demo } : { kind, assetId: holding.assetId, to: address };
      const { action } = await api<{ action: PreparedAction }>("/api/wallet/prepare", { body });
      setFlow({ step: "confirm", holding, action });
    } catch (cause) {
      setFlowError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function confirm(holding: Holding, action: PreparedAction) {
    if (!deviceKey) return;
    setBusy(true);
    setFlowError(null);
    try {
      // Each payload is signed here, on this device, exactly as True Markets sent it.
      const signatures = await Promise.all(action.payloads.map((payload) => stampPayload(deviceKey, payload.payload)));
      const { result } = await api<{ result: { status: string; link: string | null } }>("/api/wallet/execute", { body: { id: action.id, signatures } });
      setFlow({ step: "done", holding, kind: action.kind, status: result.status, link: result.link });
      fetchWallet().catch(() => undefined);
    } catch (cause) {
      setFlowError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  if (state === "loading") {
    return (
      <div className="space-y-4">
        <div className="skeleton h-10 w-40" />
        <div className="skeleton h-36 w-full" />
        <div className="skeleton h-20 w-full" />
      </div>
    );
  }

  if (state === "empty") {
    return (
      <div className="py-12 text-center">
        <h1 className="font-display text-4xl font-semibold tracking-tight">No wallet on this device yet</h1>
        <p className="mx-auto mt-3 max-w-sm text-soft">
          A wallet is created the first time you claim a gift, and it lives on the device you claimed it with. Open your gift link on that
          device.
        </p>
        <Link href="/new?demo=1" className="mt-6 inline-flex h-12 items-center rounded-full bg-ink px-6 font-semibold text-paper">
          Send yourself a demo gift
        </Link>
      </div>
    );
  }

  const holdings = wallet?.holdings ?? [];

  return (
    <div className="space-y-8">
      <header>
        <p className="text-sm font-semibold uppercase tracking-wider text-faint">My wallet</p>
        <p className="mt-1 font-display text-5xl font-semibold tracking-tight tabular-nums">{usd(wallet?.totalUsd ?? 0)}</p>
        {wallet?.address && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-soft">
            <span className="font-mono">{shortAddress(wallet.address, 6, 6)}</span>
            <CopyButton value={wallet.address} label="Copy address" />
            <a href={`https://solscan.io/account/${wallet.address}`} target="_blank" rel="noreferrer" className="font-semibold text-pine underline underline-offset-4">
              Solscan ↗
            </a>
          </div>
        )}
      </header>

      <ErrorNotice error={error} />

      <section aria-labelledby="holdings">
        <h2 id="holdings" className="text-sm font-semibold uppercase tracking-wider text-faint">
          Holdings
        </h2>
        {holdings.length === 0 ? (
          <p className="mt-3 rounded-3xl border border-dashed border-line px-5 py-8 text-center text-sm text-soft">Nothing here yet. Claimed gifts show up in this list.</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {holdings.map((holding) => (
              <li key={`${holding.assetId}-${holding.demo}`}>
                <button
                  type="button"
                  onClick={() => setFlow({ step: "choose", holding })}
                  className="flex w-full items-center gap-4 rounded-3xl border border-line bg-card p-4 text-left shadow-card transition hover:border-ink/30"
                >
                  <StockIcon icon={holding.icon} ticker={holding.ticker} size={44} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate font-semibold">{holding.name}</span>
                      {holding.demo && <Badge tone="demo">Demo</Badge>}
                    </span>
                    <span className="block text-sm text-soft">
                      {holding.stable ? usd(holding.quantity) : `${shares(holding.quantity)} ${holding.ticker}`}
                    </span>
                  </span>
                  <span className="text-right">
                    <span className="block font-semibold tabular-nums">{usd(holding.valueUsd)}</span>
                    {!holding.stable && (
                      <span className={`block text-sm tabular-nums ${holding.change24h !== null && holding.change24h < 0 ? "text-down" : "text-up"}`}>{percent(holding.change24h)}</span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Notice tone="info">
        <strong className="font-semibold text-ink">This wallet lives on this device.</strong> Its signing key was created in this browser and cannot be
        copied out, so nobody else, including Unwrap and True Markets, can move what is in it. Clearing this browser’s data removes the key: to be
        safe, sell or send your stock to a wallet you back up.
      </Notice>

      {wallet && wallet.activity.length > 0 && (
        <section aria-labelledby="activity">
          <h2 id="activity" className="text-sm font-semibold uppercase tracking-wider text-faint">
            Activity
          </h2>
          <ul className="mt-3 divide-y divide-line rounded-3xl border border-line bg-card">
            {wallet.activity.map((entry) => (
              <li key={entry.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                <span className="min-w-0">
                  <span className="flex items-center gap-2 font-medium">
                    <span aria-hidden="true">{entry.kind === "gift" ? "🎁" : entry.kind === "sell" ? "↗" : entry.kind === "withdraw" ? "→" : "↓"}</span>
                    <span className="truncate">{entry.title}</span>
                    {entry.demo && <Badge tone="demo">Demo</Badge>}
                  </span>
                  <span className="block truncate text-xs text-soft">{entry.detail}</span>
                </span>
                <span className="shrink-0 text-right text-xs text-faint">
                  {timeAgo(entry.at)}
                  {entry.link && (
                    <a href={entry.link} target="_blank" rel="noreferrer" className="ml-2 font-semibold text-pine underline underline-offset-2">
                      tx ↗
                    </a>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Sheet open={Boolean(flow)} onClose={closeFlow} title={flow ? sheetTitle(flow) : ""}>
        {flow?.step === "choose" && (
          <div className="space-y-3">
            <p className="text-sm text-soft">
              You hold {flow.holding.stable ? usd(flow.holding.quantity) : `${shares(flow.holding.quantity)} ${flow.holding.ticker}`}, worth {usd(flow.holding.valueUsd)}.
            </p>
            <ErrorNotice error={flowError} />
            {!flow.holding.stable && (
              <Button className="w-full" size="lg" loading={busy} onClick={() => prepare(flow.holding, "sell")}>
                Sell for {flow.holding.demo ? "demo dollars" : "USDC"}
              </Button>
            )}
            {!flow.holding.demo && (
              <Button variant="secondary" className="w-full" size="lg" onClick={() => setFlow({ step: "address", holding: flow.holding })}>
                Send to another wallet
              </Button>
            )}
            {flow.holding.demo && flow.holding.stable && <p className="text-sm text-soft">Demo dollars are pretend. They cannot be sent anywhere.</p>}
          </div>
        )}

        {flow?.step === "address" && (
          <div className="space-y-4">
            <label className="block text-sm">
              <span className="mb-1.5 block font-medium">Solana address to send to</span>
              <input
                value={address}
                onChange={(event) => setAddress(event.target.value.trim())}
                placeholder="e.g. your Phantom or exchange deposit address"
                className="h-12 w-full rounded-2xl border border-line bg-card px-4 font-mono text-sm outline-none focus:border-ink/40"
                autoFocus
              />
            </label>
            <Notice tone="warn">Transfers are final. Check the address, and make sure the destination accepts {flow.holding.symbol} on Solana.</Notice>
            <ErrorNotice error={flowError} />
            <Button className="w-full" size="lg" loading={busy} disabled={address.length < 32} onClick={() => prepare(flow.holding, "withdraw")}>
              Review
            </Button>
          </div>
        )}

        {flow?.step === "confirm" && (
          <div className="space-y-4">
            <dl className="divide-y divide-line rounded-2xl border border-line text-sm">
              <SummaryRow label={flow.action.kind === "sell" ? "You sell" : "You send"} value={flow.action.summary.youSend} />
              <SummaryRow label={flow.action.kind === "sell" ? "You get about" : "Destination"} value={flow.action.summary.youGet} />
              {flow.action.summary.fee && <SummaryRow label="Fee" value={flow.action.summary.fee} />}
            </dl>
            <p className="text-xs leading-relaxed text-faint">
              {flow.action.demo
                ? "This is a demo holding, so nothing real is sold."
                : "Confirming signs this on your device and submits it through True Markets. Market prices move, so the final amount can differ slightly."}
            </p>
            <ErrorNotice error={flowError} />
            <Button variant="ribbon" className="w-full" size="lg" loading={busy} onClick={() => confirm(flow.holding, flow.action)}>
              {flow.action.kind === "sell" ? "Sign and sell" : "Sign and send"}
            </Button>
          </div>
        )}

        {flow?.step === "done" && (
          <div className="space-y-4 text-center">
            <p className="text-4xl" aria-hidden="true">
              {["complete", "completed"].includes(flow.status) ? "✅" : ["unknown", "failed", "canceled"].includes(flow.status) ? "⚠️" : "⏳"}
            </p>
            <p className="font-semibold">
              {["complete", "completed"].includes(flow.status)
                ? flow.kind === "sell"
                  ? "Sold. The cash is in your wallet."
                  : "Sent."
                : flow.status === "unknown"
                  ? "We lost the connection, so we cannot tell yet whether this went through. Check your holdings in a minute before trying again."
                  : ["failed", "canceled"].includes(flow.status)
                    ? "It did not go through. Nothing was sold or sent."
                    : "Submitted. It will show in your activity once it settles."}
            </p>
            {flow.link && (
              <a href={flow.link} target="_blank" rel="noreferrer" className="inline-block text-sm font-semibold text-pine underline underline-offset-4">
                View on-chain ↗
              </a>
            )}
            <Button variant="secondary" className="w-full" onClick={closeFlow}>
              Done
            </Button>
          </div>
        )}
      </Sheet>
    </div>
  );
}

function sheetTitle(flow: Flow): string {
  if (flow.step === "address") return `Send ${flow.holding.ticker}`;
  if (flow.step === "confirm") return flow.action.kind === "sell" ? `Sell ${flow.holding.ticker}` : `Send ${flow.holding.ticker}`;
  if (flow.step === "done") return "All set";
  return flow.holding.name;
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <dt className="text-soft">{label}</dt>
      <dd className="text-right font-medium">{value}</dd>
    </div>
  );
}
