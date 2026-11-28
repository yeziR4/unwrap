import { sweepGifts } from "@/lib/server/gifts";
import { assertCron, json, route } from "@/lib/server/http";

export const maxDuration = 300;

/** Scheduled: settle late payments, finish stuck steps, and refund gifts nobody claimed. */
export const GET = route(async (request) => {
  assertCron(request);
  return json(await sweepGifts());
});
