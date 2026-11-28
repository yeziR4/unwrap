import { z } from "zod";
import { env } from "@/lib/server/env";
import { createGift } from "@/lib/server/gifts";
import { assertStocksAllowed, json, rateLimit, route } from "@/lib/server/http";

export const maxDuration = 60;

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => value.replace(/[\u0000-\u001f\u007f]/g, " "));

const schema = z.object({
  assetId: z.string().uuid(),
  amountUsd: z.number().finite(),
  senderName: text(40).pipe(z.string().min(1, "Add your name")),
  recipientName: text(40).pipe(z.string().min(1, "Add who it is for")),
  message: text(280),
  theme: z.enum(["holiday", "birthday", "congrats", "thanks", "classic"]),
  mode: z.enum(["live", "demo"]),
});

/** Create a gift. A live gift gets its own Gateway wallet to be paid into. */
export const POST = route(async (request) => {
  const input = schema.parse(await request.json());
  await rateLimit(request, `create-${input.mode}`, input.mode === "live" ? 10 : 40, 3600);
  if (input.amountUsd < env.minGiftUsd || input.amountUsd > env.maxGiftUsd) {
    throw new z.ZodError([
      { code: "custom", path: ["amountUsd"], message: `Choose an amount from $${env.minGiftUsd} to $${env.maxGiftUsd}`, input: input.amountUsd },
    ]);
  }
  if (input.mode === "live") await assertStocksAllowed(request);
  const { manageToken } = await createGift(input);
  return json({ manageToken }, { status: 201 });
});
