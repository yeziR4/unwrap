"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { GiftCard, THEMES } from "@/components/GiftCard";
import { Button, DemoBadge, ErrorNotice, Notice, StockIcon } from "@/components/ui";
import { api, ApiFailure, describeError } from "@/lib/client/api";
import { percent, shares, usd } from "@/lib/client/format";
import { rememberSentGift } from "@/lib/client/mygifts";
import type { CardTheme, PricedAsset } from "@/lib/shared/types";

type Config = { liveEnabled: boolean; atCapacity?: boolean; minUsd: number; maxUsd: number; claimWindowDays: number; restrictedCountry: string | null };

const AMOUNTS = [10, 25, 50, 100, 250];

export function NewGiftForm() {
  const router = useRouter();
  const params = useSearchParams();
  const wantsDemo = params.get("demo") === "1";
  const presetTicker = params.get("stock")?.toUpperCase() ?? null;

  const [config, setConfig] = useState<Config | null>(null);
  const [featured, setFeatured] = useState<PricedAsset[] | null>(null);
  const [results, setResults] = useState<PricedAsset[] | null>(null);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [asset, setAsset] = useState<PricedAsset | null>(null);
  const [amount, setAmount] = useState<number>(25);
  const [customAmount, setCustomAmount] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [senderName, setSenderName] = useState("");
  const [message, setMessage] = useState("");
  const [theme, setTheme] = useState<CardTheme>("holiday");
  const [demo, setDemo] = useState(wantsDemo);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ message: string; requestId?: string } | null>(null);
  const [touched, setTouched] = useState(false);
  const detailsRef = useRef<HTMLDivElement>(null);
  const amountRef = useRef<HTMLElement>(null);

  /** Picking a stock moves the page on to the amount and the personal details. */
  function pickStock(candidate: PricedAsset) {
    setAsset(candidate);
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    requestAnimationFrame(() => amountRef.current?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" }));
  }

  useEffect(() => {
    api<Config>("/api/config")
      .then((data) => {
        setConfig(data);
        // Live gifts need the Gateway key on the server and a country where stocks are offered.
        if (!data.liveEnabled || data.restrictedCountry || data.atCapacity) setDemo(true);
      })
      .catch(() => setConfig({ liveEnabled: false, minUsd: 10, maxUsd: 500, claimWindowDays: 30, restrictedCountry: null }));
    api<{ assets: PricedAsset[] }>("/api/assets")
      .then((data) => {
        setFeatured(data.assets);
        const preset = presetTicker ? data.assets.find((candidate) => candidate.ticker === presetTicker) : null;
        if (preset) setAsset(preset);
      })
      .catch((cause) => {
        setFeatured([]);
        setError(describeError(cause));
      });
  }, [presetTicker]);

  // Search the whole catalog, debounced.
  useEffect(() => {
    const term = query.trim();
    if (!term) {
      setResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api<{ assets: PricedAsset[] }>(`/api/assets?q=${encodeURIComponent(term)}`, { signal: controller.signal })
        .then((data) => setResults(data.assets))
        .catch(() => undefined)
        .finally(() => setSearching(false));
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const min = config?.minUsd ?? 10;
  const max = config?.maxUsd ?? 500;
  const effectiveAmount = customAmount ? Number(customAmount) : amount;
  const amountValid = Number.isFinite(effectiveAmount) && effectiveAmount >= min && effectiveAmount <= max;
  const estimatedShares = asset?.price && amountValid ? effectiveAmount / asset.price : null;
  const liveBlocked = config ? !config.liveEnabled || Boolean(config.restrictedCountry) || Boolean(config.atCapacity) : false;

  const problems = useMemo(() => {
    const list: string[] = [];
    if (!asset) list.push("Pick a stock");
    if (!amountValid) list.push(`Choose an amount from $${min} to $${max}`);
    if (!recipientName.trim()) list.push("Say who it is for");
    if (!senderName.trim()) list.push("Add your name");
    return list;
  }, [asset, amountValid, recipientName, senderName, min, max]);

  async function submit() {
    setTouched(true);
    setError(null);
    if (problems.length || !asset) {
      detailsRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    setSubmitting(true);
    try {
      const { manageToken } = await api<{ manageToken: string }>("/api/gifts", {
        body: {
          assetId: asset.id,
          amountUsd: Math.round(effectiveAmount * 100) / 100,
          senderName: senderName.trim(),
          recipientName: recipientName.trim(),
          message: message.trim(),
          theme,
          mode: demo ? "demo" : "live",
        },
      });
      rememberSentGift({ token: manageToken, to: recipientName.trim(), stock: asset.name, createdAt: new Date().toISOString(), demo });
      router.push(`/s/${manageToken}`);
    } catch (cause) {
      // Out of True Markets wallets: fall back to the demo so the visitor can still try the flow.
      if (cause instanceof ApiFailure && cause.code === "capacity") {
        setConfig((current) => (current ? { ...current, atCapacity: true } : current));
        setDemo(true);
      }
      setError(describeError(cause));
      setSubmitting(false);
    }
  }

  const list = results ?? featured;

  return (
    <div className="grid gap-10 lg:grid-cols-[1fr_22rem]">
      <div className="space-y-10">
        <header>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-display text-4xl font-semibold tracking-tight">Send a gift</h1>
            {demo && <DemoBadge />}
          </div>
          <p className="mt-2 text-soft">Choose the stock, the amount and the wrapping. It takes about a minute.</p>
        </header>

        {config?.restrictedCountry && (
          <Notice tone="warn">
            Tokenized stocks are not offered in {config.restrictedCountry}, so live gifts are unavailable from here. You can still send a demo
            gift: it runs the whole flow on live prices with no money.
          </Notice>
        )}
        {config?.liveEnabled && config.atCapacity && !config.restrictedCountry && (
          <Notice tone="info">
            Real gifts are at capacity for now: True Markets limits how many wallets a new organization can open, and this preview has opened
            them all. This is a demo gift on live prices, and it runs the same flow.
          </Notice>
        )}
        {config && !config.liveEnabled && !config.restrictedCountry && (
          <Notice tone="info">Live gifts are not switched on for this deployment yet, so this is a demo gift on live prices.</Notice>
        )}

        {/* 1. Stock */}
        <section aria-labelledby="pick-stock">
          <h2 id="pick-stock" className="flex items-center gap-2 text-lg font-semibold">
            <Step n={1} /> Pick a stock
          </h2>
          <div className="relative mt-4">
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search 1,600+ stocks and funds, e.g. Netflix or KO"
              aria-label="Search stocks"
              className="h-12 w-full rounded-2xl border border-line bg-card px-4 text-base outline-none transition placeholder:text-faint focus:border-ink/40"
            />
            {searching && <span className="absolute right-4 top-3.5 text-xs text-faint">Searching…</span>}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {!list && Array.from({ length: 6 }).map((_, index) => <div key={index} className="skeleton h-[68px]" />)}
            {list?.map((candidate) => {
              const selected = asset?.id === candidate.id;
              return (
                <button
                  key={candidate.id}
                  type="button"
                  onClick={() => pickStock(candidate)}
                  aria-pressed={selected}
                  className={`flex items-center gap-3 rounded-2xl border bg-card p-3 text-left transition ${
                    selected ? "border-ink shadow-card ring-2 ring-ink" : "border-line hover:border-ink/30"
                  }`}
                >
                  <StockIcon icon={candidate.icon} ticker={candidate.ticker} size={38} />
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="block truncate text-sm font-semibold">{candidate.name}</span>
                    <span className="block truncate text-xs text-soft">
                      {candidate.ticker} · {usd(candidate.price)}
                    </span>
                  </span>
                  <span className={`hidden shrink-0 text-xs font-medium tabular-nums min-[420px]:block ${candidate.change24h !== null && candidate.change24h < 0 ? "text-down" : "text-up"}`}>
                    {percent(candidate.change24h)}
                  </span>
                </button>
              );
            })}
          </div>
          {results && results.length === 0 && !searching && <p className="mt-3 text-sm text-soft">Nothing matches “{query}”. Try a company name or a ticker.</p>}
          {asset && !list?.some((candidate) => candidate.id === asset.id) && (
            <p className="mt-3 text-sm text-soft">
              Selected: <span className="font-semibold text-ink">{asset.name}</span> ({asset.ticker})
            </p>
          )}
        </section>

        {/* 2. Amount */}
        <section aria-labelledby="pick-amount" ref={amountRef} className="scroll-mt-24">
          <h2 id="pick-amount" className="flex items-center gap-2 text-lg font-semibold">
            <Step n={2} /> Choose an amount
          </h2>
          <div className="mt-4 flex flex-wrap gap-2">
            {AMOUNTS.filter((value) => value >= min && value <= max).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={!customAmount && amount === value}
                onClick={() => {
                  setAmount(value);
                  setCustomAmount("");
                }}
                className={`h-12 min-w-16 rounded-2xl border px-4 text-base font-semibold transition ${
                  !customAmount && amount === value ? "border-ink bg-ink text-paper" : "border-line bg-card hover:border-ink/30"
                }`}
              >
                ${value}
              </button>
            ))}
            <label className={`flex h-12 items-center rounded-2xl border bg-card px-4 transition ${customAmount ? "border-ink ring-2 ring-ink" : "border-line"}`}>
              <span className="text-base font-semibold text-soft">$</span>
              <input
                inputMode="decimal"
                value={customAmount}
                onChange={(event) => setCustomAmount(event.target.value.replace(/[^\d.]/g, "").slice(0, 7))}
                placeholder="Other"
                aria-label="Custom amount in dollars"
                className="w-20 bg-transparent pl-1 text-base font-semibold outline-none placeholder:font-normal placeholder:text-faint"
              />
            </label>
          </div>
          <p className={`mt-3 text-sm ${amountValid ? "text-soft" : "text-down"}`}>
            {!amountValid
              ? `Choose an amount from $${min} to $${max}.`
              : estimatedShares && asset
                ? `About ${shares(estimatedShares)} shares of ${asset.name} at today's price of ${usd(asset.price)}.`
                : "The recipient gets whatever your payment buys at the market price."}
          </p>
        </section>

        {/* 3. Personalize */}
        <section aria-labelledby="personalize" ref={detailsRef}>
          <h2 id="personalize" className="flex items-center gap-2 text-lg font-semibold">
            <Step n={3} /> Make it personal
          </h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="To" value={recipientName} onChange={setRecipientName} placeholder="Their name" max={40} invalid={touched && !recipientName.trim()} autoComplete="off" />
            <Field label="From" value={senderName} onChange={setSenderName} placeholder="Your name" max={40} invalid={touched && !senderName.trim()} autoComplete="given-name" />
          </div>
          <label className="mt-3 block">
            <span className="mb-1.5 flex justify-between text-sm font-medium">
              Message <span className="font-normal text-faint">{message.length}/280</span>
            </span>
            <textarea
              value={message}
              onChange={(event) => setMessage(event.target.value.slice(0, 280))}
              rows={3}
              placeholder="Happy holidays! Here's a little piece of something that grows."
              className="w-full resize-none rounded-2xl border border-line bg-card px-4 py-3 text-base outline-none transition placeholder:text-faint focus:border-ink/40"
            />
          </label>
          <fieldset className="mt-3">
            <legend className="mb-1.5 text-sm font-medium">Wrapping</legend>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(THEMES) as CardTheme[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={theme === key}
                  onClick={() => setTheme(key)}
                  className={`flex h-11 items-center gap-2 rounded-full border px-4 text-sm font-semibold transition ${
                    theme === key ? "border-ink bg-ink text-paper" : "border-line bg-card hover:border-ink/30"
                  }`}
                >
                  <span aria-hidden="true">{THEMES[key].emoji}</span> {THEMES[key].label}
                </button>
              ))}
            </div>
          </fieldset>
        </section>
      </div>

      {/* Summary */}
      <aside className="lg:sticky lg:top-20 lg:self-start">
        <GiftCard
          theme={theme}
          stockName={asset?.name ?? "Pick a stock"}
          ticker={asset?.ticker ?? "····"}
          icon={asset?.icon ?? null}
          recipientName={recipientName}
          senderName={senderName}
          headline={amountValid ? usd(effectiveAmount, effectiveAmount % 1 === 0 ? 0 : 2) : "$—"}
          subline={estimatedShares ? `≈ ${shares(estimatedShares)} shares` : undefined}
          demo={demo}
        />
        <div className="mt-5 space-y-3">
          <ErrorNotice error={error} />
          {touched && problems.length > 0 && <Notice tone="warn">Still needed: {problems.join(" · ").toLowerCase()}.</Notice>}
          <Button variant="ribbon" size="lg" className="w-full" onClick={submit} loading={submitting}>
            {demo ? "Create demo gift" : "Continue to payment"}
          </Button>
          {!liveBlocked && (
            <button type="button" onClick={() => setDemo((value) => !value)} className="w-full text-center text-sm font-medium text-soft underline-offset-4 hover:text-ink hover:underline">
              {demo ? "Switch to a real gift" : "Just trying it out? Make it a demo gift"}
            </button>
          )}
          <p className="text-xs leading-relaxed text-faint">
            {demo
              ? "A demo gift uses live prices and pretend money. Nothing is bought."
              : `You pay in USDC on Solana on the next step. If the gift is not claimed within ${config?.claimWindowDays ?? 30} days, the stock is sold and the money is sent back to the wallet that paid.`}
          </p>
        </div>
      </aside>
    </div>
  );
}

function Step({ n }: { n: number }) {
  return <span className="flex h-7 w-7 items-center justify-center rounded-full bg-ink text-sm font-semibold text-paper">{n}</span>;
}

function Field(props: { label: string; value: string; onChange: (value: string) => void; placeholder: string; max: number; invalid?: boolean; autoComplete?: string }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium">{props.label}</span>
      <input
        value={props.value}
        onChange={(event) => props.onChange(event.target.value.slice(0, props.max))}
        placeholder={props.placeholder}
        autoComplete={props.autoComplete}
        aria-invalid={props.invalid || undefined}
        className={`h-12 w-full rounded-2xl border bg-card px-4 text-base outline-none transition placeholder:text-faint focus:border-ink/40 ${props.invalid ? "border-down" : "border-line"}`}
      />
    </label>
  );
}
