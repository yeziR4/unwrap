import { AppError } from "./errors";
import { isGatewayError } from "./gateway";
import { getStore } from "./store";

/**
 * True Markets caps how many users an organization may create (a new one is allowed 5; support raises it).
 * Every gift and every recipient is a user, so when the cap is reached no new real gift can start and no
 * new recipient can claim. The Gateway answers `422 failed_precondition` with no code. We remember that for
 * a while so the site offers the demo up front instead of failing at the last step.
 */
const KEY = "flag:user-limit";
const REMEMBER_SECONDS = 30 * 60;

export async function atCapacity(): Promise<boolean> {
  return Boolean(await getStore().get<number>(KEY));
}

/** Run a call that creates a Gateway user, turning the organization's user cap into a clear error. */
export async function creatingUser<T>(create: () => Promise<T>): Promise<T> {
  try {
    const result = await create();
    if (await atCapacity()) await getStore().del(KEY);
    return result;
  } catch (error) {
    if (isGatewayError(error) && error.status === 422 && error.type === "failed_precondition" && !error.code) {
      await getStore().set(KEY, Date.now(), REMEMBER_SECONDS);
      throw new AppError(
        "capacity",
        "Real gifts are at capacity: True Markets limits how many wallets a new organization can open, and this preview has opened them all. No money has moved. Demo gifts still work, and a gift that is already wrapped is safe.",
        503,
      );
    }
    throw error;
  }
}
