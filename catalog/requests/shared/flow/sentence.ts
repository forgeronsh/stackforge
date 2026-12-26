// "3 days off next week", "a laptop for €1,200": the request a sentence starts. Plain rules, no
// model: it fills what it is sure of, and the person checks the form before it goes.
import { nextWorkdays, period } from "./dates.ts";
import { euro } from "./flow.ts";
import type { FormFieldValue } from "./form.ts";

export interface Readable {
  id: string;
  name: string;
  words: string;
  fields: readonly FormFieldValue[];
}
export interface Started {
  type: string;
  values: Record<string, string>;
  /** What was understood, said back. */
  said: string;
}

const DAY = 86_400_000;
const plain = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const wordsOf = (text: string): string[] =>
  plain(text)
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** How well a type answers these words: the ones it is known by. */
export function score(type: Pick<Readable, "name" | "words">, text: string): number {
  const known = wordsOf(`${type.name} ${type.words}`).filter((w) => w.length > 2);
  return wordsOf(text).filter((w) => w.length > 2 && known.some((k) => k === w || k === `${w}s`))
    .length;
}

/** €1,200, 1200 euros, 80 €: a number alone is not an amount. */
function amountIn(text: string): number | null {
  const found = /€\s?(\d[\d,. ]*)|(\d[\d,. ]*)\s?(?:€|euros?\b|eur\b)/i.exec(text);
  const digits = (found?.[1] ?? found?.[2])
    ?.trim()
    .replace(/[ ,](?=\d{3}\b)/g, "")
    .replace(",", ".");
  const amount = Number(digits ?? Number.NaN);
  return amount > 0 ? amount : null;
}

/** "tomorrow", "next week", "3 days": the first and the last day, when a start is said. */
function daysIn(text: string, today: string): { from: string; to: string } | null {
  const said = plain(text);
  const start = Date.parse(today);
  const nextMonday = start + ((8 - new Date(start).getUTCDay()) % 7 || 7) * DAY;
  const at = /\b(next week|semaine prochaine)\b/.test(said)
    ? nextMonday
    : /\b(tomorrow|demain)\b/.test(said)
      ? start + DAY
      : null;
  if (at === null) return null;
  const count = Number(/\b(\d{1,2})\s?(?:days?|jours?)\b/.exec(said)?.[1] ?? 0);
  const whole = /\b(week|semaine)\b/.test(said) && count === 0;
  const days = nextWorkdays(
    new Date(at).toISOString().slice(0, 10),
    whole ? 5 : Math.max(1, count),
  );
  return { from: days[0]!, to: days.at(-1)! };
}

export function readSentence(
  text: string,
  types: readonly Readable[],
  today: string,
): Started | null {
  if (wordsOf(text).length < 3) return null;
  const best = [...types].sort((a, b) => score(b, text) - score(a, text))[0];
  if (best === undefined || score(best, text) === 0) return null;
  const values: Record<string, string> = {};
  const said = [best.name];
  const title = best.fields.find((f) => f.kind === "text");
  if (title)
    values[title.id] = text
      .trim()
      .replace(/^\p{Ll}/u, (c) => c.toUpperCase())
      .slice(0, 200);
  const money = best.fields.find((f) => f.kind === "money");
  const amount = amountIn(text);
  if (money && amount !== null) {
    values[money.id] = String(amount);
    said.push(euro(amount));
  }
  const days = best.fields.some((f) => f.kind === "period") ? daysIn(text, today) : null;
  if (days) {
    Object.assign(values, days);
    said.push(period(days.from, days.to));
  }
  return { type: best.id, values, said: said.join(", ") };
}
