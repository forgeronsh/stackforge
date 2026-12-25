/*
 * Which words of a result answer what the person typed, to mark them. The same rules as the
 * engine's, close enough for a mark: no accents, no capitals, no plurals, the last word may be
 * unfinished, and a mistake or two when the result was found that way.
 */

const fold = (text: string) => text.toLowerCase().normalize("NFD").replaceAll(/\p{M}/gu, "");
const singular = (word: string) =>
  word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word;

const wordsOf = (text: string): string[] =>
  fold(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");

/** Mistakes between two words: a letter missing, added, changed, or two swapped. */
function mistakes(a: string, b: string): number {
  let before: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      let cost = Math.min((last[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (last[j - 1] ?? 0) + same);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        cost = Math.min(cost, (before[j - 2] ?? 0) + 1);
      row.push(cost);
    }
    before = last;
    last = row;
  }
  return last[b.length] ?? 0;
}

function answers(word: string, typed: string, approximate: boolean): boolean {
  if (singular(word) === singular(typed) || word.startsWith(typed)) return true;
  if (!approximate || typed.length < 4 || /\d/.test(typed)) return false;
  return mistakes(word, typed) <= (typed.length < 8 ? 1 : 2);
}

/** `text` in pieces, those that answer `typed` marked. */
export function marked(
  text: string,
  typed: string,
  approximate = false,
): { text: string; hit: boolean }[] {
  const asked = wordsOf(typed);
  const out: { text: string; hit: boolean }[] = [];
  for (const [i, piece] of text.split(/([\p{L}\p{N}\p{M}]+)/u).entries()) {
    if (piece === "") continue;
    const hit = i % 2 === 1 && asked.some((word) => answers(fold(piece), word, approximate));
    const last = out.at(-1);
    if (last && last.hit === hit) last.text += piece;
    else out.push({ text: piece, hit });
  }
  return out;
}
