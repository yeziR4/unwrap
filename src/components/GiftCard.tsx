"use client";

import type { CardTheme } from "@/lib/shared/types";
import { StockIcon } from "./ui";

export const THEMES: Record<CardTheme, { label: string; emoji: string; card: string; ribbon: string; bow: string }> = {
  holiday: { label: "Holidays", emoji: "🎄", card: "from-[#0f5c45] to-[#0a3d2e]", ribbon: "#d93f3a", bow: "#f0564f" },
  birthday: { label: "Birthday", emoji: "🎂", card: "from-[#e8527a] to-[#c2356b]", ribbon: "#ffd166", bow: "#ffe08f" },
  congrats: { label: "Congrats", emoji: "🎉", card: "from-[#3b3fb6] to-[#262a86]", ribbon: "#e2ad45", bow: "#f3c869" },
  thanks: { label: "Thank you", emoji: "💛", card: "from-[#0e7c86] to-[#0a565d]", ribbon: "#ffd9a0", bow: "#ffe9c7" },
  classic: { label: "Classic", emoji: "🎁", card: "from-[#2a2723] to-[#141210]", ribbon: "#e2ad45", bow: "#f3c869" },
};

export type GiftCardProps = {
  theme: CardTheme;
  stockName: string;
  ticker: string;
  icon: string | null;
  recipientName: string;
  senderName: string;
  /** Right-hand headline: "$25" before the buy, the share count after. */
  headline: string;
  subline?: string;
  /** Covered in wrapping paper. */
  wrapped?: boolean;
  /** Plays the unwrap animation once `wrapped` flips to false. */
  unwrapping?: boolean;
  demo?: boolean;
  className?: string;
};

export function GiftCard(props: GiftCardProps) {
  const theme = THEMES[props.theme];
  const covered = props.wrapped || props.unwrapping;
  return (
    <div className={`@container relative aspect-[1.586] w-full select-none ${props.className ?? ""}`}>
      {/* The card itself */}
      <div className={`card-sheen absolute inset-0 overflow-hidden rounded-[1.6rem] bg-linear-to-br ${theme.card} p-[6%] text-white shadow-lift`}>
        <div className="flex h-full flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[clamp(0.65rem,2.6cqw,0.8rem)] font-medium uppercase tracking-[0.18em] text-white/65">A gift for</p>
              <p className="truncate font-display text-[clamp(1.2rem,6cqw,1.9rem)] font-semibold leading-tight">{props.recipientName || "Someone special"}</p>
            </div>
            <span className="rounded-full bg-white/95 p-1 shadow-card">
              <StockIcon icon={props.icon} ticker={props.ticker} size={44} />
            </span>
          </div>
          <div className="flex items-end justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate font-display text-[clamp(1.5rem,8cqw,2.6rem)] font-semibold leading-none">{props.stockName}</p>
              <p className="mt-1.5 truncate text-[clamp(0.7rem,2.8cqw,0.85rem)] text-white/70">
                {props.ticker} · from {props.senderName || "you"}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="font-display text-[clamp(1.3rem,6.5cqw,2.1rem)] font-semibold leading-none">{props.headline}</p>
              {props.subline && <p className="mt-1.5 text-[clamp(0.65rem,2.6cqw,0.8rem)] text-white/70">{props.subline}</p>}
            </div>
          </div>
        </div>
        {props.demo && (
          <span className="absolute left-1/2 top-3 -translate-x-1/2 rounded-full bg-white/90 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#8a5a00]">
            Demo
          </span>
        )}
      </div>

      {/* Wrapping paper: two halves that part when the gift is opened */}
      {covered && (
        <div className="pointer-events-none absolute inset-0" aria-hidden="true">
          {(["left", "right"] as const).map((side) => (
            <div
              key={side}
              className={`wrap-paper absolute inset-y-0 w-1/2 bg-linear-to-br ${theme.card} transition-all duration-700 ease-[cubic-bezier(0.6,0,0.2,1)] ${
                side === "left" ? "left-0 origin-left rounded-l-[1.6rem]" : "right-0 origin-right rounded-r-[1.6rem]"
              } ${props.unwrapping ? (side === "left" ? "-translate-x-[70%] -rotate-12 opacity-0" : "translate-x-[70%] rotate-12 opacity-0") : ""}`}
            />
          ))}
          <div
            className={`absolute inset-y-0 left-1/2 w-[9%] -translate-x-1/2 shadow-sm transition-all duration-500 ${props.unwrapping ? "scale-y-0 opacity-0" : ""}`}
            style={{ background: theme.ribbon }}
          />
          <div
            className={`absolute inset-x-0 top-1/2 h-[14%] -translate-y-1/2 shadow-sm transition-all duration-500 ${props.unwrapping ? "scale-x-0 opacity-0" : ""}`}
            style={{ background: theme.ribbon }}
          />
          <div className={`absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 transition-all duration-500 ${props.unwrapping ? "scale-150 opacity-0" : ""}`}>
            <svg width="120" height="80" viewBox="0 0 120 80" className="drop-shadow-md">
              <ellipse cx="34" cy="36" rx="30" ry="18" transform="rotate(18 34 36)" fill={theme.bow} />
              <ellipse cx="86" cy="36" rx="30" ry="18" transform="rotate(-18 86 36)" fill={theme.bow} />
              <ellipse cx="34" cy="36" rx="15" ry="7" transform="rotate(18 34 36)" fill={theme.ribbon} opacity="0.55" />
              <ellipse cx="86" cy="36" rx="15" ry="7" transform="rotate(-18 86 36)" fill={theme.ribbon} opacity="0.55" />
              <rect x="48" y="24" width="24" height="26" rx="8" fill={theme.ribbon} />
            </svg>
          </div>
        </div>
      )}
    </div>
  );
}
