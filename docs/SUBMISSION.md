# Submission kit

Everything to paste into DevSpot, plus the video script. Items marked **TODO** are still open.

## Project name

Unwrap

## Tagline

Give a share, not a gift card: send tokenized U.S. stocks as a link.

## Project summary

Unwrap lets anyone gift a piece of Apple, NVIDIA or the S&P 500 with a link. The giver needs no account. The recipient needs no app, no sign-up and no seed phrase.

THE PROBLEM

Gifting stock today means a brokerage account on both sides, paperwork, and days of waiting. So people give gift cards instead, which lose value the moment they are bought.

HOW IT WORKS

1. The giver picks a stock and an amount (from $10), adds a note and chooses the wrapping.
2. Unwrap creates a True Markets Gateway user for that gift alone. The giver pays by sending USDC to its wallet.
3. The moment the payment lands, Unwrap buys the stock with a Gateway market order and hands the giver a link.
4. The recipient opens the link and unwraps the gift. One tap creates a wallet on their own device and a Gateway transfer moves the stock into it.
5. If nobody claims the gift in 30 days, the stock is sold and the USDC is sent back to the wallet that paid.

WHAT MAKES IT DIFFERENT

- A wallet per gift. Each gift is its own Gateway user with its own signer key, derived on the server from one secret. No per-gift key is stored anywhere.
- The recipient really owns it. Their signer key is a non-extractable WebCrypto key created in their browser and registered as the Gateway user's signer. After delivery Unwrap can place an order for them but cannot sign one: selling or withdrawing needs their device.
- A growth loop for any fintech on Gateway. Every gift creates a new user who already holds stock.
- No money is needed to try it. The demo gift runs the whole flow on live True Markets prices and is labelled DEMO everywhere.

WHICH SURFACE USES THE GATEWAY

All of it: user creation (Accounts API), the asset catalog and country restrictions, live prices (Market Data API), balances, quotes, orders and execution, transfers and execution, and transactions. The README maps each endpoint to the file that calls it.

PRODUCTION READINESS

- Nothing is executed twice: every order and transfer id is saved before it is executed, and an unknown outcome is settled by reading it.
- quote_stale places a fresh order; an unfundable order steps down in size; 503 on user creation repeats the request; 429 waits for the reset.
- Automatic refunds for unclaimed gifts, run by a scheduled sweep.
- Live country gate from the Gateway restrictions list; the server is pinned to Frankfurt.
- Link secrets are never stored, sessions are httpOnly, every error shows a request id.
- True Markets will not move less than $5, so gifts start at $10 and a gift that falls under $5 can be topped up by the giver.
- 22 tests run the full lifecycle against a mock Gateway built from the public OpenAPI specs.

REAL ORDERS

- Buy (29 Nov 2026): a giver paid 5.00 USDC and Unwrap bought 0.00997105 MSFTX (Microsoft) at $501.45, fee $0.025, six seconds after the payment landed. Gateway order 6a9d7e9a-0c2c-4184-9461-8f379041e7d1. https://solscan.io/tx/5zpyDrjuSL3QYJiD67UrQBapY4hdjQ4cLMvAnJYyh7aY8VAHPyQ4dpVPKVdkPSkJ1UHNSr4JZG3Z7vhMWyqgxgTa
- Top-up (29 Nov 2026): the gift was worth $4.95, under True Markets' $5 transfer minimum, so the giver sent 5 more USDC and Unwrap bought another 0.00995096 MSFTX. Gateway order 0665bdfd-20a3-4d01-beed-8dfd769b1857. https://solscan.io/tx/5YmaPfNuc7zYe7hNHpV7p6MQ8z8KRhMzgHraKs7Z1qkgZPYVgfmEwUrTcx1RKkmpXMz96vHj3m4RXmH97m2qkFaz
- Delivery (29 Nov 2026): the recipient claimed in a second browser. A device key was created there, a new Gateway user was registered with it as signer, and a Gateway transfer sent the gift's 0.01992201 MSFTX to its wallet in 1.5 seconds (0.01969585 arrived after the transfer fee). Transfer 743a4d1d-491d-46d9-9b96-8e2fd7e4acae. https://solscan.io/tx/5fWno1i7jLvHgx99SNqgqXHsGF7krvJqbyQ1gXUPhfnqzfZ2RKCHtAG55Pj9qKBRxrRRJXfnT153dLLq2tpnjkgm
- Sell (29 Nov 2026): the recipient sold all 0.01969585 MSFTX for 9.78 USDC from their wallet. True Markets returned an unsigned order, the browser signed it with its device key, and only then did it execute. https://solscan.io/tx/469BGNU5b47tjAP2e6DUoKEhb1yprHD5CQ1j6B4hqVmia8rg8QMBJLtvod7BihjZHi9PNB4Hka5qQiM9LoKHJjhd

- Withdrawal (29 Nov 2026): the recipient sent the 9.78436 USDC to an outside Solana wallet. The browser signed the transfer with its device key; 9.783604 USDC arrived about 4 seconds later. Transfer 3f290010-bc57-4fd0-82bf-5e996e0aeaf9. https://solscan.io/tx/43T1LhJpfut7LxT44xdrQJ6yzskDVjk2NNtjGgUV4PLbdFQY9bXZPLsQrZgxMdjHG2dnf5jgCF3m9MdMZkz5NCxR

THE WHOLE JOURNEY ON THE LIVE SITE (2 Dec 2026)

After the submission closed, one gift was taken from payment to cash-out on https://unwrap-rouge.vercel.app in about five minutes:

- Buy: 10.50 USDC landed at 15:04:15 UTC and Unwrap bought 0.03120802 GLDX at $336.45, fee $0.0525. Gateway order 2ad3e2ae-63a2-4def-ad25-b84fbecbf2bc. https://solscan.io/tx/2KWUpDSKxq7EQMhnw5zLWc5R1iFvT11W5bKFK6NqNejGJGFYJfU85R6EkkhCNQWhCDuvLEnH9mHoseXqQopiggC5
- Delivery: the recipient claimed in a second browser and the gift reached their new wallet in 1.3 seconds (0.03086898 GLDX arrived after the transfer fee). Transfer d425e145-fdd0-461c-9a68-baa984b3b9be. https://solscan.io/tx/3tyA2k4pHsvY6uX6mFa66tK3xzq34xrc6UvahdgVGGHCJPE3VK4VnN9tZ76pP5d8gBe84nepX7qaXCURKjVaDRjv
- Sell: signed on the recipient's device, all 0.03086898 GLDX sold at $333.19, fee $0.0517. Gateway order 8a99a8e0-2447-460a-b796-5fbf7c85cc70. https://solscan.io/tx/4VgCCtYLPzdyR45L3ygGY59dooKJX1x5UXeQvCEL5yn5WcfqAdynJUoVKgWz6tmnxbMxkfZDERkpaQMSRCsFQcxk
- Withdrawal: signed on the recipient's device, 10.285186 USDC sent to an outside Solana wallet; 10.171789 USDC arrived about 6 seconds later. Transfer d3c82286-155d-4fbd-8219-164d8455c64f. https://solscan.io/tx/4zeAQEC1UjFwF1ghHPDtHBu24z7gHA6YCi9yHhE5uWMdPMmtDnm8zGHZG1o1dJQ3ATHrmZ62w9VmGSAzyZhCBMzL

Still not exercised with real money: the automatic refund of an unclaimed gift.

A NOTE FOR JUDGES TRYING A REAL GIFT

Real gifts work on the live site, from $10 to $50, paid in USDC on Solana. A new True Markets organization may create 5 users, and in Unwrap every gift and every recipient is one; the first real orders used all 5 on submission day, and True Markets raised the cap on request the next day. If the cap is ever reached again, the site says so and offers the demo gift (same flow, live prices). From the United States, the United Kingdom and other countries where tokenized stocks are not offered, the site offers the demo gift only.

NEW VS PRE-EXISTING

Everything was built during the challenge. No pre-existing code.

## Links

- Demo: https://unwrap-rouge.vercel.app
- Repository: https://github.com/yeziR4/unwrap
- Video: **TODO**

## Technologies

True Markets Gateway, Next.js, React, TypeScript, Tailwind CSS, WebCrypto, Upstash Redis, Vercel

## Video script (about 2 minutes 30 seconds)

Record at 1280×720 or larger. Use two browsers: your usual one as the giver and a different one (for example Edge) as the recipient, so the recipient clearly has nothing set up. Do not use a private/incognito window for a real gift: the recipient's key is deleted when that window closes, and the stock could no longer be moved.

| Time | On screen | Say |
| --- | --- | --- |
| 0:00 | Landing page; let the hero gift unwrap itself | "Gifting stock usually means two brokerage accounts and a week of waiting. This is Unwrap. You send a share as a link." |
| 0:12 | Click **Send a gift**. Pick Apple, $5, type the names and a note, choose wrapping | "I pick a stock, an amount and a note. These are live True Markets prices, and there are more than sixteen hundred stocks to choose from." |
| 0:30 | Pay screen with QR and address | "Unwrap just created a True Markets Gateway user for this gift alone. I pay by sending USDC to its wallet." |
| 0:40 | Send the USDC from your wallet (cut the wait); page flips to *Wrapping*, then *It's wrapped* | "The moment the payment lands, the server places a Gateway market order and signs it with a key that exists only for this gift." |
| 0:55 | Receipt: shares, price, fee; click **View on-chain** | "Here is the real fill: shares, price, fee, and the transaction on Solana." |
| 1:05 | Copy the link. Switch to the second browser, paste it | "Now I'm the recipient. No app, no account." |
| 1:12 | Wrapped gift → click **Unwrap it** → message and value | "I unwrap it…" |
| 1:20 | Click **Claim my gift**; confetti; click **See it arrive on-chain** | "…and claim it. That one tap created a signing key inside this browser and a Gateway wallet that only this key can sign for. The stock has moved into it." |
| 1:38 | **Open my wallet**; holding with live value | "This is my wallet. Unwrap can place an order for me, but it cannot sign one." |
| 1:48 | Tap the holding → **Sell for USDC** → **Sign and sell** | "When I sell, True Markets returns an unsigned transaction, my device signs it, and only then does it execute." |
| 2:02 | Back in the giver window: status shows *Gift delivered* | "The giver sees it was opened. And if a gift is never claimed, it is sold and refunded automatically." |
| 2:12 | Landing page → **Try a demo gift** | "Judges can run this whole flow in a minute with no money, on live prices, using the demo gift." |
| 2:22 | README table of Gateway endpoints | "Every surface runs on the Gateway: users, catalog, prices, orders, transfers. Unwrap: give a share, not a gift card." |
