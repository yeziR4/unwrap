import Link from "next/link";
import { HeroCard, LivePrices, SentGifts } from "@/components/HomeIslands";

const steps = [
  {
    title: "Pick a stock and an amount",
    body: "Apple, NVIDIA, the S&P 500 and 1,600 more, from $10. Add a note and choose the wrapping.",
  },
  {
    title: "Pay, and we buy it",
    body: "Send USDC to the gift's own wallet. The stock is bought at the market price the moment your payment lands.",
  },
  {
    title: "They unwrap it with a link",
    body: "No app and no sign-up. One tap creates their wallet on their own device and the stock moves into it.",
  },
];

const promises = [
  {
    title: "Theirs, not ours",
    body: "The recipient's wallet needs a key that never leaves their device. We can place orders for them, but we cannot sign one.",
  },
  {
    title: "Unclaimed? Refunded",
    body: "If nobody opens the gift in 30 days, the stock is sold and the money goes back to the wallet that paid.",
  },
  {
    title: "A real fill, with a receipt",
    body: "Every gift shows the shares bought, the price, the fee and the on-chain transaction.",
  },
];

export default function Home() {
  return (
    <div>
      <section className="mx-auto grid max-w-5xl items-center gap-10 px-4 pb-10 pt-10 sm:px-6 sm:pt-16 md:grid-cols-[1.05fr_0.95fr]">
        <div className="animate-rise">
          <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-line bg-card px-3 py-1 text-xs font-semibold text-soft">
            <span className="h-1.5 w-1.5 rounded-full bg-ribbon" /> Built on the True Markets Gateway
          </p>
          <h1 className="font-display text-[2.6rem] font-semibold leading-[1.04] tracking-tight sm:text-6xl">
            Give a share,
            <br />
            not a gift card.
          </h1>
          <p className="mt-5 max-w-md text-lg leading-relaxed text-soft">
            Send someone real Apple, NVIDIA or S&amp;P 500 stock with a link. They open it, tap once, and own it.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link href="/new" className="inline-flex h-13 items-center rounded-full bg-ribbon px-7 text-base font-semibold text-white shadow-card transition hover:bg-ribbon-dark active:scale-[0.98]">
              Send a gift
            </Link>
            <Link href="/new?demo=1" className="inline-flex h-13 items-center rounded-full border border-line bg-card px-6 text-base font-semibold transition hover:border-ink/30 active:scale-[0.98]">
              Try a demo gift
            </Link>
          </div>
          <p className="mt-3 text-xs text-faint">The demo uses live prices and no money. It takes about a minute.</p>
        </div>
        <HeroCard />
      </section>

      <LivePrices />
      <SentGifts />

      <section className="mx-auto max-w-5xl px-4 py-12 sm:px-6">
        <h2 className="font-display text-3xl font-semibold tracking-tight">How it works</h2>
        <ol className="mt-6 grid gap-4 md:grid-cols-3">
          {steps.map((step, index) => (
            <li key={step.title} className="rounded-3xl border border-line bg-card p-6 shadow-card">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-ink font-display text-lg font-semibold text-paper">{index + 1}</span>
              <h3 className="mt-4 text-lg font-semibold">{step.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-soft">{step.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="mx-auto max-w-5xl px-4 pb-6 sm:px-6">
        <div className="rounded-[2rem] bg-ink px-6 py-10 text-paper sm:px-10">
          <h2 className="font-display text-3xl font-semibold tracking-tight">Built to be trusted with a gift</h2>
          <div className="mt-8 grid gap-8 md:grid-cols-3">
            {promises.map((promise) => (
              <div key={promise.title}>
                <h3 className="text-lg font-semibold text-gold">{promise.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-paper/70">{promise.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
