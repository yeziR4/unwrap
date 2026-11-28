/**
 * Money and token amounts travel as decimal strings. These helpers do exact
 * arithmetic on them with BigInt so no amount is ever rounded by a float.
 */

export function toUnits(value: string | number, decimals: number): bigint {
  const text = typeof value === "number" ? value.toFixed(decimals) : value.trim();
  if (!/^-?\d*(\.\d*)?$/.test(text) || text === "" || text === "." || text === "-") {
    throw new Error(`not a decimal: ${value}`);
  }
  const negative = text.startsWith("-");
  const [whole = "0", fraction = ""] = text.replace("-", "").split(".");
  const padded = (fraction + "0".repeat(decimals)).slice(0, decimals);
  const units = BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt(padded || "0");
  return negative ? -units : units;
}

export function fromUnits(units: bigint, decimals: number): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const fraction = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/** Truncate a decimal string to a number of places without rounding up. */
export function truncate(value: string, decimals: number): string {
  return fromUnits(toUnits(value, decimals), decimals);
}

export function isPositive(value: string | undefined | null): boolean {
  if (!value) return false;
  try {
    return toUnits(value, 18) > 0n;
  } catch {
    return false;
  }
}

/** a - b, at the given precision, never below zero. */
export function subtract(a: string, b: string, decimals: number): string {
  const result = toUnits(a, decimals) - toUnits(b, decimals);
  return fromUnits(result < 0n ? 0n : result, decimals);
}

export function gte(a: string, b: string, decimals = 18): boolean {
  return toUnits(a, decimals) >= toUnits(b, decimals);
}
