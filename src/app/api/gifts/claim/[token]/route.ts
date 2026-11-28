import { z } from "zod";
import { verifySignature } from "@/lib/server/crypto";
import { AppError } from "@/lib/server/errors";
import { advanceGift, claimGift, giftByClaimToken, toPublic } from "@/lib/server/gifts";
import { assertStocksAllowed, json, rateLimit, restrictedCountryName, route } from "@/lib/server/http";
import { assertPublicKey, createSession, getOrCreateWallet, sessionCookie } from "@/lib/server/wallets";

export const maxDuration = 120;

const tokenSchema = z.string().min(16).max(64);

/** What the recipient sees when they open the link. */
export const GET = route(async (request, context: { params: Promise<{ token: string }> }) => {
  await rateLimit(request, "claim-view", 120, 60);
  const token = tokenSchema.parse((await context.params).token);
  let gift = await giftByClaimToken(token);
  // A claim whose answer was lost is settled here, so a refresh shows the truth.
  if (gift.status === "claiming") gift = await advanceGift(gift.id);
  const restrictedCountry = gift.mode === "live" ? await restrictedCountryName(request) : null;
  return json({ gift: await toPublic(gift), restrictedCountry });
});

const claimSchema = z.object({
  publicKey: z.string(),
  /** DER signature, hex, over `unwrap-claim:{token}`: proves this device holds the wallet key. */
  signature: z.string().regex(/^[0-9a-f]+$/i).max(200),
});

/**
 * Claim the gift into a wallet only this device can sign for. The stock moves
 * from the gift's wallet to the recipient's wallet with a Gateway transfer.
 */
export const POST = route(async (request, context: { params: Promise<{ token: string }> }) => {
  await rateLimit(request, "claim", 15, 600);
  const token = tokenSchema.parse((await context.params).token);
  const body = claimSchema.parse(await request.json());
  const publicKey = assertPublicKey(body.publicKey);
  if (!verifySignature(publicKey, `unwrap-claim:${token}`, body.signature)) {
    throw new AppError("bad_signature", "This device could not prove it holds the wallet key.", 401);
  }
  const found = await giftByClaimToken(token);
  if (found.mode === "live" && found.status !== "claimed") await assertStocksAllowed(request);

  const wallet = await getOrCreateWallet(publicKey);
  const gift = await claimGift(token, wallet);
  const session = await createSession(wallet.id);
  return json({ gift: await toPublic(gift) }, { headers: { "Set-Cookie": sessionCookie(session) } });
});
