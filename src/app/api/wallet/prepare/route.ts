import { z } from "zod";
import { assertStocksAllowed, json, rateLimit, route } from "@/lib/server/http";
import { prepareSell, prepareWithdraw, walletFromRequest } from "@/lib/server/wallets";

export const maxDuration = 60;

const schema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("sell"), assetId: z.string().max(64), demo: z.boolean() }),
  z.object({ kind: z.literal("withdraw"), assetId: z.string().uuid(), to: z.string().max(64) }),
]);

/**
 * Place the order or transfer with True Markets and return the unsigned payloads.
 * Nothing moves yet: the recipient's device has to sign them first.
 */
export const POST = route(async (request) => {
  await rateLimit(request, "prepare", 20, 60);
  const wallet = await walletFromRequest(request);
  const body = schema.parse(await request.json());
  if (body.kind === "sell") {
    if (!body.demo) await assertStocksAllowed(request);
    return json({ action: await prepareSell(wallet, body.assetId, body.demo) });
  }
  return json({ action: await prepareWithdraw(wallet, body.assetId, body.to) });
});
