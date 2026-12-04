# Unwrap

**Give a share, not a gift card.** Send someone tokenized Apple, NVIDIA or S&P 500 stock as a link. They open it, tap once, and own it in a wallet only their device can sign for.

Built on the [True Markets Gateway](https://docs.truemarkets.co/gateway) for the True Markets Call for Builders.

- **Giver:** picks a stock and an amount, pays in USDC, gets a link. No account.
- **Recipient:** opens the link, unwraps the gift, claims it. No app, no sign-up, no seed phrase.
- **If nobody claims it:** the stock is sold and the money goes back to the wallet that paid.

## Why this exists

Gifting stock today means brokerage accounts on both sides, forms, and days of waiting. Gateway makes a different shape possible: a user and a wallet can be created with one API call, so a gift can have *its own wallet*, and the recipient's wallet can be created at the moment they open the link.

Every gift also creates a new funded user. For any fintech building on Gateway, that is a growth loop: each customer who sends a gift brings in the next one with stock already in their account.

## How a gift moves

```
giver                        Unwrap server                     True Markets Gateway
  │  pick stock, amount  ───────▶ create gift
  │                               create user "gift_<id>" ───▶ POST /v1/account/organizations/{org}/users
  │  ◀── deposit address + QR ─── (signer key derived for this gift only)
  │
  │  send USDC on Solana ────────────────────────────────────▶ gift wallet
  │                               see the balance ───────────▶ GET  /v1/gateway/balances
  │                               market buy ────────────────▶ POST /v1/gateway/orders
  │                               stamp payloads, execute ───▶ POST /v1/gateway/orders/{id}/execute
  │  ◀── claim link ──────────────
  │
recipient
  │  open link, unwrap
  │  create key on device ──────▶ create user "w_<id>" ──────▶ POST /v1/account/organizations/{org}/users
  │  (non-extractable P-256)      (signer_public_key = the device's key)
  │                               transfer the stock ────────▶ POST /v1/gateway/transfers  (+ execute)
  │  ◀── "it's yours" ───────────
  │
  │  later: sell or withdraw ───▶ place order / transfer ────▶ returns unsigned payloads
  │  sign payloads on device ───▶ execute with signatures ───▶ POST …/execute
```

A gift is a small state machine (`src/lib/server/gifts.ts`):

```
awaiting_funds → funded → buying → ready → claiming → claimed
                    └────────────────┴──→ refunding → refunded
awaiting_funds → cancelled            (never paid)
```

## Where the Gateway is used

| Gateway call | What Unwrap uses it for | File |
| --- | --- | --- |
| `POST /v1/auth/api-key/token` | Mint the organization token (ES256 challenge), re-minted before the hour is up | `src/lib/server/gateway.ts` |
| `POST /v1/account/organizations/{id}/users` | One user per gift (server-signed) and one per recipient (device-signed) | `gateway.ts`, `gifts.ts`, `wallets.ts` |
| `GET /v1/gateway/assets` | The giftable catalog: tokenized stocks on Solana, read live | `src/lib/server/catalog.ts` |
| `GET /v1/gateway/assets/restrictions` | Country gate: live gifts are refused where stocks are not offered | `src/lib/server/http.ts` |
| `GET /v1/gateway/assets/availability` | Health check: can this server's region trade stocks | `src/app/api/health/route.ts` |
| `GET /v1/defi/market/prices` | Live prices and 24h change everywhere a value is shown | `catalog.ts` |
| `GET /v1/gateway/balances` | Detect the payment, size the order, show the recipient's holdings | `gifts.ts`, `wallets.ts` |
| `POST /v1/gateway/quotes` | Fee estimate before sizing the buy | `gifts.ts` |
| `POST /v1/gateway/orders` + `/execute` | Buy the gift; sell on refund; recipient's own sells | `gifts.ts`, `wallets.ts` |
| `GET /v1/gateway/orders/{id}` | Settle every order by reading it, never by executing twice | `gifts.ts` |
| `POST /v1/gateway/transfers` + `/execute` | Deliver the stock to the recipient; refund the giver; recipient withdrawals | `gifts.ts`, `wallets.ts` |
| `GET /v1/gateway/transfers` | Find the paying address so an unclaimed gift can be refunded without asking | `gifts.ts` |
| `GET /v1/gateway/transactions` | The recipient's activity feed | `wallets.ts` |

## Who can move what

Gateway wallets need two approvals: a signer key and True Markets. Unwrap uses both of the setups the docs describe, on purpose.

| Wallet | Signer key lives | Why |
| --- | --- | --- |
| **Gift wallet** (holds the stock until it is claimed) | On the server, derived per gift with HKDF from one secret seed | The buy, the delivery and the refund must run without the giver present. Nothing per-gift is stored, so a leaked database contains no signing keys, and one key can never sign for another gift. |
| **Recipient wallet** | On the recipient's device: a WebCrypto P-256 key created as **non-extractable** and kept in IndexedDB | After delivery Unwrap can place an order for the recipient but can never sign one. Selling or withdrawing needs their device. |

The recipient's browser stamps each unsigned payload exactly as Gateway returned it (`src/lib/client/signer-core.ts`): ECDSA P-256 / SHA-256 → DER → `{publicKey, signature, scheme: "SIGNATURE_SCHEME_TK_API_P256"}` → base64url.

## Built to not lose money

There is no test mode on Gateway, so the failure handling is the product.

- **Nothing is executed twice.** An order or transfer id is written to storage *before* it is executed. If the response is lost, the next step reads the order or transfer and continues from what actually happened. `execute` is never retried.
- **`quote_stale`** places a fresh order. **An empty `order_id`** (wallet cannot fund the buy) steps the size down and tries again, since nothing was created.
- **503 on user creation** repeats the same request, as the docs prescribe. **429** waits for `X-RateLimit-Reset`.
- **The $5 transfer minimum.** The live Gateway refuses any transfer worth less than $5 (`amount_below_minimum`), which the first real gift ran into. So gifts start at $10, a first payment under $6 is not spent, and a gift that falls under $5 is held with a plain message until the giver tops it up: USDC sent to the same address buys more of the same stock.
- **One gift, one mover.** A lock per gift means two requests can never advance the same gift at once; double claims are refused.
- **Refunds are automatic.** A scheduled sweep (`/api/cron/sweep`) settles late payments, finishes stuck steps and refunds gifts that expired unclaimed.
- **Link secrets are never stored.** The recipient link is derived from the giver's private link; only hashes are kept. Sessions are httpOnly cookies, opened by signing a one-time challenge with the device key.
- **Every error carries a request id**, including the Gateway's own `request_id` when it has one.
- Input validation (zod), per-IP rate limits, same-origin checks on every write, and security headers.

## Try it

**Demo gift (no money, about a minute):** press *Try a demo gift*. It runs the whole flow on live True Markets prices: create, "pay", unwrap, claim into a device wallet, sell. Demo holdings are labelled DEMO everywhere and never touch an order or a transfer.

**Real gift:** press *Send a gift*, pay the USDC, share the link. On 2 December 2026 one gift went from payment to cash-out on the live site in about five minutes: bought, delivered to a wallet made in the recipient's browser, sold and withdrawn to an outside wallet, the last two signed on the recipient's device. The orders and on-chain links are in [docs/SUBMISSION.md](docs/SUBMISSION.md).

Tokenized stocks are not offered in the United States, the United Kingdom and some other countries. Unwrap reads the live restrictions list and offers the demo there instead.

## Run it locally

```bash
npm install
cp .env.example .env.local
```

**Against the mock Gateway (no funds needed).** The mock in `tests/mock-gateway.ts` follows the published OpenAPI specs and checks the same things the real one does: the ES256 token challenge, `TM-On-Behalf-Of`, and a valid stamp from the user's own signer key on every payload.

```bash
npm run mock        # mock Gateway on :4010, writes .data/mock-api-key.json
# .env.local:
#   TM_API_BASE=http://127.0.0.1:4010
#   TM_KEY_FILE=.data/mock-api-key.json
#   SIGNER_SEED=<any 32+ characters>
npm run dev
# simulate the giver's payment arriving:
curl -X POST http://127.0.0.1:4011/deposit -d '{"address":"<the gift address>","amount":"10"}'
```

**Against True Markets.** Create an organization and an API key at [dashboard.truemarkets.co](https://dashboard.truemarkets.co), then set `TM_KEY_FILE` (or `TM_API_KEY_JSON`) and a real `SIGNER_SEED`. Every order moves real funds; start with a few dollars. `GET /api/health` confirms the key works and that the server's region may trade stocks.

## Tests

```bash
npm test          # 22 tests against the mock Gateway
npm run typecheck
npm run lint
```

The suite covers the full gift lifecycle, lost execute responses for both orders and transfers (no double buy, no double send), stale quotes, failed transfers, wallet-creation lag, refunds on cancel and on expiry, double-claim refusal, device-key stamps verified by an independent implementation, wrong-key rejection, and session challenges.

## Deploy

The app is a standard Next.js project.

1. Deploy to Vercel. `vercel.json` pins functions to Frankfurt (`fra1`), because Gateway rejects stock orders that arrive from a restricted region.
2. Add Upstash Redis from the Vercel Marketplace (it sets the storage variables).
3. Set `TM_API_KEY_JSON`, `SIGNER_SEED` and `CRON_SECRET`.
4. Open `/api/health`.

## Known limits, and what comes next

- **The recipient's key lives in one browser.** Clearing that browser's data removes it, and with a two-approval wallet nobody else can sign. The wallet says so plainly and offers "send to another wallet". The fix is passkeys: Gateway's user creation already accepts a WebAuthn attestation, which would move the key into the device's synced credential store.
- **A wallet per gift needs room to open wallets.** True Markets caps the users an organization may create (a new one gets 5; support raises it), and every gift and every recipient is a user. The first real orders used all 5 on submission day; True Markets raised the cap on request, and the public site accepts real gifts again. If the cap is reached, the site offers the demo gift and says why. Recycling the wallets of finished gifts would stretch a cap, but the design assumes a production allowance.
- **Refunds have not run with real money.** Buying, topping up, delivery, a device-signed sell and a device-signed withdrawal are all proven on the live Gateway (see the submission notes). The automatic refund of an unclaimed gift is covered by tests against the mock only.
- **Givers pay in USDC on Solana.** Gateway's ramp endpoints would let a giver pay by card.
- **One chain.** Gifts settle on Solana (xStocks and Ondo listings). The catalog also lists stocks on Base and Robinhood Chain.
- **The mock is not the Gateway.** It is written from the public specs; the live integration is proven by real orders (see the submission notes).

## Stack

Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, zod, Upstash Redis, WebCrypto, Vitest.
