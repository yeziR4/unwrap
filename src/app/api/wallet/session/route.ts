import { z } from "zod";
import { json, rateLimit, route } from "@/lib/server/http";
import {
  assertPublicKey,
  clearSessionCookie,
  createChallenge,
  createSession,
  redeemChallenge,
  sessionCookie,
} from "@/lib/server/wallets";

/** Step 1: ask for a one-time challenge for this device key. */
export const GET = route(async (request) => {
  await rateLimit(request, "challenge", 30, 60);
  const publicKey = assertPublicKey(new URL(request.url).searchParams.get("publicKey"));
  return json({ nonce: await createChallenge(publicKey) });
});

const schema = z.object({
  publicKey: z.string(),
  nonce: z.string().max(80),
  signature: z.string().regex(/^[0-9a-f]+$/i).max(200),
});

/** Step 2: sign the challenge with the device key to open a session. */
export const POST = route(async (request) => {
  await rateLimit(request, "login", 20, 60);
  const body = schema.parse(await request.json());
  const wallet = await redeemChallenge(assertPublicKey(body.publicKey), body.nonce, body.signature);
  return json({ ok: true }, { headers: { "Set-Cookie": sessionCookie(await createSession(wallet.id)) } });
});

export const DELETE = route(async () => json({ ok: true }, { headers: { "Set-Cookie": clearSessionCookie() } }));
