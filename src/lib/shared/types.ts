/** Shapes shared by the server and the browser. Nothing secret lives here. */

export type GiftAsset = {
  /** The Gateway asset id an order is placed with. */
  id: string;
  /** The token symbol in the catalog, e.g. AAPLX. */
  symbol: string;
  /** The stock ticker people know, e.g. AAPL. */
  ticker: string;
  name: string;
  icon: string | null;
  chain: string;
  issuer: string | null;
  decimals: number;
};

export type PricedAsset = GiftAsset & {
  price: number | null;
  /** Percent change over the last 24 hours. */
  change24h: number | null;
  featured?: boolean;
};

export type GiftStatus =
  | "awaiting_funds"
  | "funded"
  | "buying"
  | "ready"
  | "claiming"
  | "claimed"
  | "refunding"
  | "refunded"
  | "cancelled";

export type CardTheme = "holiday" | "birthday" | "congrats" | "thanks" | "classic";

export type GiftEvent = { at: string; type: string; detail?: string; link?: string };

/** What the recipient sees before and after claiming. No secrets, no addresses of the giver. */
export type PublicGift = {
  mode: "live" | "demo";
  status: GiftStatus;
  asset: GiftAsset;
  senderName: string;
  recipientName: string;
  message: string;
  theme: CardTheme;
  createdAt: string;
  expiresAt: string | null;
  /** Shares bought for this gift, once the order has filled. */
  shares: string | null;
  /** What the giver paid in for the shares. */
  costUsd: string | null;
  /** Current value of the shares, from live market data. */
  valueUsd: number | null;
  price: number | null;
  claimedAt: string | null;
  claimExplorerUrl: string | null;
};

/** What the giver sees on their private manage link. */
export type SenderGift = PublicGift & {
  amountUsd: string;
  depositAddress: string | null;
  depositChain: string;
  depositAsset: { symbol: string; mint: string };
  fundedUsd: string | null;
  order: {
    status: string;
    executedQty: string | null;
    vwap: string | null;
    fee: string | null;
    explorerUrl: string | null;
  } | null;
  refund: { to: string | null; amountUsd: string | null; explorerUrl: string | null } | null;
  refundAddressKnown: boolean;
  claimUrl: string | null;
  fundingDeadline: string | null;
  events: GiftEvent[];
  notice: string | null;
};

export type Holding = {
  assetId: string;
  symbol: string;
  ticker: string;
  name: string;
  icon: string | null;
  quantity: string;
  price: number | null;
  valueUsd: number | null;
  change24h: number | null;
  stable: boolean;
  demo: boolean;
  chain: string | null;
};

export type WalletActivity = {
  id: string;
  at: string;
  kind: "gift" | "sell" | "withdraw" | "deposit" | "buy" | "other";
  title: string;
  detail: string;
  link: string | null;
  demo: boolean;
};

export type WalletView = {
  address: string | null;
  evmAddress: string | null;
  holdings: Holding[];
  totalUsd: number;
  activity: WalletActivity[];
  liveEnabled: boolean;
};

export type UnsignedPayloadDto = { digest: string; payload: string };

export type PreparedAction = {
  id: string;
  kind: "sell" | "withdraw";
  demo: boolean;
  payloads: UnsignedPayloadDto[];
  summary: { youSend: string; youGet: string; fee: string | null };
};

export type ApiError = { error: { code: string; message: string; requestId?: string } };
