import { z } from "zod";
import { json, rateLimit, route } from "@/lib/server/http";
import { executeAction, walletFromRequest } from "@/lib/server/wallets";

export const maxDuration = 120;

const schema = z.object({
  id: z.string().max(40),
  signatures: z.array(z.string().max(4096)).max(8),
});

/** Execute a prepared sell or withdrawal with the stamps the device made. Never retried. */
export const POST = route(async (request) => {
  await rateLimit(request, "execute", 20, 60);
  const wallet = await walletFromRequest(request);
  const body = schema.parse(await request.json());
  return json({ result: await executeAction(wallet, body.id, body.signatures) });
});
