import { atCapacity } from "@/lib/server/capacity";
import { env } from "@/lib/server/env";
import { json, restrictedCountryName, route } from "@/lib/server/http";

/** What this visitor can do here: whether live gifts are on, and whether their country allows them. */
export const GET = route(async (request) => {
  return json({
    liveEnabled: env.liveEnabled,
    // True Markets caps the wallets an organization may open; when the cap is hit, only demo gifts can start.
    atCapacity: env.liveEnabled ? await atCapacity() : false,
    minUsd: env.minGiftUsd,
    maxUsd: env.maxGiftUsd,
    claimWindowDays: env.claimWindowDays,
    restrictedCountry: await restrictedCountryName(request),
  });
});
