import Link from "next/link";

export function Logo({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 font-display text-[1.35rem] font-semibold tracking-tight ${className}`}>
      <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">
        <rect x="2" y="9" width="22" height="15" rx="3.5" fill="#d93f3a" />
        <rect x="1" y="6.5" width="24" height="6" rx="2.5" fill="#b42f2b" />
        <rect x="11" y="6.5" width="4" height="17.5" fill="#e2ad45" />
        <ellipse cx="9.4" cy="4.6" rx="3.6" ry="2.1" transform="rotate(28 9.4 4.6)" fill="#e2ad45" />
        <ellipse cx="16.6" cy="4.6" rx="3.6" ry="2.1" transform="rotate(-28 16.6 4.6)" fill="#e2ad45" />
      </svg>
      Unwrap
    </span>
  );
}

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-line/70 bg-paper/85 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4 sm:px-6">
        <Link href="/" aria-label="Unwrap home">
          <Logo />
        </Link>
        <nav className="flex items-center gap-1 text-sm font-medium">
          <Link href="/wallet" className="whitespace-nowrap rounded-full px-3 py-2 text-soft transition hover:bg-wash hover:text-ink">
            <span className="sm:hidden">Wallet</span>
            <span className="hidden sm:inline">My wallet</span>
          </Link>
          <Link href="/new" className="whitespace-nowrap rounded-full bg-ink px-4 py-2 text-paper transition hover:bg-ink/85">
            Send a gift
          </Link>
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="mt-16 border-t border-line/70">
      <div className="mx-auto max-w-5xl space-y-3 px-4 py-8 text-xs leading-relaxed text-faint sm:px-6">
        <p>
          Unwrap gifts are tokenized stocks, bought and delivered through the{" "}
          <a className="underline underline-offset-2 hover:text-soft" href="https://truemarkets.co/gateway" target="_blank" rel="noreferrer">
            True Markets Gateway
          </a>
          . A tokenized stock tracks the price of a share; it is not the share itself and carries no voting rights. Prices move, and a
          gift can be worth less than was paid for it.
        </p>
        <p>
          Tokenized stocks are not offered in the United States, the United Kingdom and some other countries. This is a hackathon
          project, not investment advice.
        </p>
      </div>
    </footer>
  );
}
