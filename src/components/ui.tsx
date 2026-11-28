"use client";

import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "ribbon" | "secondary" | "ghost" | "danger";
  size?: "md" | "lg";
  loading?: boolean;
};

const variants: Record<NonNullable<ButtonProps["variant"]>, string> = {
  primary: "bg-ink text-paper hover:bg-ink/85 shadow-card",
  ribbon: "bg-ribbon text-white hover:bg-ribbon-dark shadow-card",
  secondary: "bg-card text-ink border border-line hover:border-ink/30",
  ghost: "text-soft hover:bg-wash hover:text-ink",
  danger: "bg-card text-down border border-line hover:border-down/40",
};

export function Button({ variant = "primary", size = "md", loading, disabled, children, className = "", ...rest }: ButtonProps) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center gap-2 rounded-full font-semibold transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 ${
        size === "lg" ? "h-13 px-7 text-base" : "h-11 px-5 text-sm"
      } ${variants[variant]} ${className}`}
    >
      {loading && <Spinner />}
      {children}
    </button>
  );
}

export function Spinner({ className = "" }: { className?: string }) {
  return (
    <svg className={`h-4 w-4 animate-spin ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function Badge({ tone = "neutral", children }: { tone?: "neutral" | "demo" | "good" | "warn"; children: ReactNode }) {
  const tones = {
    neutral: "bg-wash text-soft",
    demo: "bg-gold-soft text-[#8a5a00] ring-1 ring-gold/50",
    good: "bg-pine-soft text-pine",
    warn: "bg-[#fdecea] text-ribbon-dark",
  };
  return <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${tones[tone]}`}>{children}</span>;
}

export function DemoBadge() {
  return <Badge tone="demo">Demo · no real money</Badge>;
}

export function StockIcon({ icon, ticker, size = 40 }: { icon: string | null; ticker: string; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (!icon || broken) {
    return (
      <span
        className="inline-flex shrink-0 items-center justify-center rounded-full bg-ink font-semibold text-paper"
        style={{ width: size, height: size, fontSize: size * 0.3 }}
        aria-hidden="true"
      >
        {ticker.slice(0, 4)}
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- icons come from the True Markets catalog at runtime
    <img
      src={icon}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      className="shrink-0 rounded-full bg-white object-cover ring-1 ring-line"
      style={{ width: size, height: size }}
    />
  );
}

export function CopyButton({ value, label = "Copy", className = "" }: { value: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
        } catch {
          const area = document.createElement("textarea");
          area.value = value;
          document.body.appendChild(area);
          area.select();
          document.execCommand("copy");
          area.remove();
        }
        setCopied(true);
        timer.current = setTimeout(() => setCopied(false), 1800);
      }}
      className={`inline-flex h-9 items-center gap-1.5 rounded-full border border-line bg-card px-3.5 text-xs font-semibold transition hover:border-ink/30 ${className}`}
    >
      <span aria-live="polite">{copied ? "Copied ✓" : label}</span>
    </button>
  );
}

/** A bottom sheet on phones, a centred dialog on larger screens. */
export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" aria-label="Close" className="absolute inset-0 bg-ink/40 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative w-full max-w-md animate-rise rounded-t-3xl bg-card p-6 shadow-lift sm:rounded-3xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-display text-xl font-semibold">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-9 w-9 items-center justify-center rounded-full text-soft hover:bg-wash">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warn" | "error" | "good"; children: ReactNode }) {
  const tones = {
    info: "border-line bg-wash/70 text-soft",
    warn: "border-gold/60 bg-gold-soft text-[#7a5200]",
    error: "border-ribbon/30 bg-[#fdecea] text-ribbon-dark",
    good: "border-pine/20 bg-pine-soft text-pine",
  };
  return <div className={`rounded-2xl border px-4 py-3 text-sm leading-relaxed ${tones[tone]}`}>{children}</div>;
}

export function ErrorNotice({ error }: { error: { message: string; requestId?: string } | null }) {
  if (!error) return null;
  return (
    <Notice tone="error">
      {error.message}
      {error.requestId && <span className="mt-1 block font-mono text-[11px] opacity-70">Reference {error.requestId}</span>}
    </Notice>
  );
}

export function PageShell({ children, narrow = false }: { children: ReactNode; narrow?: boolean }) {
  return <div className={`mx-auto w-full px-4 py-8 sm:px-6 sm:py-12 ${narrow ? "max-w-xl" : "max-w-5xl"}`}>{children}</div>;
}
