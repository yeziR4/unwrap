import { json, rateLimit, route } from "@/lib/server/http";
import { walletFromRequest, walletView } from "@/lib/server/wallets";

/** The recipient's holdings and activity, read live from the Gateway. */
export const GET = route(async (request) => {
  await rateLimit(request, "wallet", 120, 60);
  const wallet = await walletFromRequest(request);
  return json({ wallet: await walletView(wallet) });
});
