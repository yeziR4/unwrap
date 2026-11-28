"use client";

/**
 * The giver has no account. Their private manage links are remembered in this
 * browser so they can come back to a gift they sent.
 */
export type SentGift = { token: string; to: string; stock: string; createdAt: string; demo: boolean };

const KEY = "unwrap.sent";

export function listSentGifts(): SentGift[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "[]") as SentGift[];
  } catch {
    return [];
  }
}

export function rememberSentGift(gift: SentGift) {
  try {
    const all = [gift, ...listSentGifts().filter((entry) => entry.token !== gift.token)].slice(0, 30);
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* private browsing: the link on screen still works */
  }
}
