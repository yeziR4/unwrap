import { z } from "zod";
import { advanceGift, giftByManageToken, requestRefund, simulatePayment, toSender } from "@/lib/server/gifts";
import { json, originOf, rateLimit, route } from "@/lib/server/http";

export const maxDuration = 120;

const tokenSchema = z.string().min(16).max(64);

/** The giver's private view. Reading it also moves the gift forward (payment seen, order filled). */
export const GET = route(async (request, context: { params: Promise<{ token: string }> }) => {
  await rateLimit(request, "manage", 180, 60);
  const token = tokenSchema.parse((await context.params).token);
  const found = await giftByManageToken(token);
  const gift = await advanceGift(found.id);
  return json({ gift: await toSender(gift, token, originOf(request)) });
});

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("simulate_payment") }),
  z.object({ action: z.literal("refund"), to: z.string().trim().max(64).optional() }),
]);

export const POST = route(async (request, context: { params: Promise<{ token: string }> }) => {
  await rateLimit(request, "manage-action", 20, 60);
  const token = tokenSchema.parse((await context.params).token);
  const body = actionSchema.parse(await request.json());
  const gift = body.action === "simulate_payment" ? await simulatePayment(token) : await requestRefund(token, body.to || undefined);
  return json({ gift: await toSender(gift, token, originOf(request)) });
});
