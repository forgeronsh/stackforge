// An amount as people type it: "84,000", "84 000", "1234,50" or "€1,234.50".

/** What was typed as a number; null when there is none. */
export function parseAmount(text: string): number | null {
  const digits = text.replace(/[^\d.,]/g, "");
  if (!/\d/.test(digits)) return null;
  // The last mark is the decimal one only when one or two digits follow it.
  const cents = /[.,](\d{1,2})$/.exec(digits);
  const whole = (cents ? digits.slice(0, cents.index) : digits).replace(/[.,]/g, "");
  return Number(`${whole || "0"}.${cents?.[1] ?? "0"}`);
}

/** The amount in a field, before it is changed. */
export const amountText = (amount: number | null): string =>
  amount === null ? "" : amount.toLocaleString("en-US", { maximumFractionDigits: 2 });
