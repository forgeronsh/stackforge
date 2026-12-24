/** Characters of an excerpt, about two lines of a list. */
const LENGTH = 160;
/** What is kept before the first word found. */
const BEFORE = 40;

const WORD = /[\p{L}\p{N}\p{M}]+/gu;

/** As the host gives the words it searched: no accents, no capitals. */
const fold = (word: string) =>
  word
    .toLowerCase()
    .replaceAll("œ", "oe")
    .replaceAll("æ", "ae")
    .normalize("NFD")
    .replaceAll(/\p{M}/gu, "");

/**
 * A few words around the first of `words` found in `texts` (the fields searched, the heaviest
 * first); the beginning of the first text when none is.
 */
export function excerptOf(texts: readonly string[], words: readonly string[]): string {
  const whole = new Set(words.flatMap((w) => (w.endsWith("*") ? [] : w.split(" "))));
  const starts = words.filter((w) => w.endsWith("*")).map((w) => w.slice(0, -1));
  for (const text of texts) {
    for (const { 0: word, index } of text.matchAll(WORD)) {
      const folded = fold(word);
      if (whole.has(folded) || starts.some((start) => folded.startsWith(start)))
        return cut(text, index);
    }
  }
  return cut(texts.find((text) => text !== "") ?? "", 0);
}

function cut(text: string, at: number): string {
  let from = Math.max(0, at - BEFORE);
  // From the start of a word, unless there is none on the way.
  if (from > 0) from += Math.max(0, text.slice(from, at).search(/(?<=\s)\S/));
  let to = Math.min(text.length, from + LENGTH);
  if (to < text.length) {
    const space = text.slice(from, to).search(/\s\S*$/);
    if (from + space > at) to = from + space;
  }
  const shown = text.slice(from, to).replaceAll(/\s+/g, " ").trim();
  return `${from > 0 ? "…" : ""}${shown}${to < text.length ? "…" : ""}`;
}
