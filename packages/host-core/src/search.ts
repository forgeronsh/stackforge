/**
 * Full-text search of a table (`database.search`): an FTS5 index the host builds and keeps, and
 * what a person means when they type badly. SQLite finds words; it does not find a word with a
 * typing mistake, nor one from its middle. The index knows every word of the table, so the words
 * asked for are compared with that list, and the ones close enough are searched too, nearest
 * first: the word and its plural, what begins with it, what contains it, one mistake, two.
 *
 * `crates/sf-host/src/search.rs` is the same in Rust; the conformance suite holds both to the
 * same answers.
 */
import type { SqlValue } from "@stackforge/contracts/host-api";

import type { SqlCell, SqlDriver, SqlParam } from "./driver.ts";

export interface Search {
  table: string;
  /** The fields searched, and what a word found in each weighs. */
  fields: Record<string, number>;
  text: string;
  typos?: boolean | undefined;
  /** A condition on the columns of the table. */
  where?: { sql: string; params?: SqlValue[] | undefined } | undefined;
  limit?: number | undefined;
}

interface SearchHit {
  id: SqlCell;
  /** Found only by allowing typing mistakes. */
  approximate: boolean;
}

export interface Found {
  hits: SearchHit[];
  /** The words searched, the nearest first; `*` ends one that is a beginning. */
  words: string[];
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Where the indexes are listed: one row per index, with the fields it was built for. */
const INDEXES = "_sf_search";
/** `$` is in no name of a table: the parts of an index never take another's name. */
const indexOf = (table: string) => `${INDEXES}_${table}$`;

/** Whether a table is part of an index: a backup leaves it out, and the next search rebuilds it. */
export const isSearchTable = (name: string): boolean =>
  name === INDEXES || (name.startsWith(`${INDEXES}_`) && name.includes("$"));

/** SQLite takes the accents off, but leaves `œ` and `æ` as they are. */
const indexed = (column: string) =>
  [
    ["œ", "oe"],
    ["Œ", "oe"],
    ["æ", "ae"],
    ["Æ", "ae"],
  ].reduce((inner, [from, to]) => `replace(${inner}, '${from}', '${to}')`, column);

const listed = (driver: SqlDriver) =>
  driver.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [INDEXES]).rows
    .length > 0;

function dropIndex(driver: SqlDriver, index: string): void {
  for (const part of ["i", "d", "u"]) driver.exec(`DROP TRIGGER IF EXISTS ${quote(index + part)}`);
  driver.exec(`DROP TABLE IF EXISTS ${quote(`${index}words`)}`);
  driver.exec(`DROP TABLE IF EXISTS ${quote(index)}`);
}

/**
 * Drops every index: before a migration, which may change or remove what they are on, and before
 * the tables are replaced. The next search builds its own again.
 */
export function dropSearch(driver: SqlDriver): void {
  if (!listed(driver)) return;
  for (const [index] of driver.exec(`SELECT name FROM ${INDEXES}`).rows)
    dropIndex(driver, String(index));
  driver.exec(`DROP TABLE ${INDEXES}`);
}

/** Builds the index of a table unless it is there for these fields already. */
export function ensureIndex(driver: SqlDriver, table: string, fields: readonly string[]): void {
  const index = indexOf(table);
  const wanted = JSON.stringify(fields);
  if (listed(driver)) {
    const built = driver.exec(`SELECT fields FROM ${INDEXES} WHERE name = ?`, [index]);
    if (built.rows[0]?.[0] === wanted) return;
  } else driver.exec(`CREATE TABLE ${INDEXES} (name TEXT PRIMARY KEY, fields TEXT NOT NULL)`);
  dropIndex(driver, index);
  const on = quote(table);
  const names = fields.map((_, i) => `c${i}`).join(", ");
  const values = (row: string) => fields.map((f) => indexed(row + quote(f))).join(", ");
  // The index keeps the words, not the text (`content=''`): a row leaves it by its number alone,
  // whatever it held. Deleting first also takes out a row that a REPLACE removed unseen.
  const remove = (row: string) => `DELETE FROM ${quote(index)} WHERE rowid = ${row}.rowid;`;
  const add = `INSERT INTO ${quote(index)} (rowid, ${names}) VALUES (NEW.rowid, ${values("NEW.")});`;
  const trigger = (part: string, when: string, body: string) =>
    `CREATE TRIGGER ${quote(index + part)} AFTER ${when} BEGIN ${body} END`;
  const differs = fields.map((f) => `OLD.${quote(f)} IS NOT NEW.${quote(f)}`).join(" OR ");
  for (const sql of [
    `CREATE VIRTUAL TABLE ${quote(index)} USING fts5(${names}, content='', contentless_delete=1,
       tokenize='unicode61 remove_diacritics 2')`,
    `INSERT INTO ${quote(index)} (rowid, ${names}) SELECT rowid, ${values(`${on}.`)} FROM ${on}`,
    `CREATE VIRTUAL TABLE ${quote(`${index}words`)} USING fts5vocab('${index}', 'row')`,
    trigger("i", `INSERT ON ${on}`, remove("NEW") + add),
    trigger("d", `DELETE ON ${on}`, remove("OLD")),
    trigger(
      "u",
      `UPDATE ON ${on} WHEN OLD.rowid <> NEW.rowid OR ${differs}`,
      remove("OLD") + remove("NEW") + add,
    ),
  ])
    driver.exec(sql);
  driver.exec(`INSERT OR REPLACE INTO ${INDEXES} (name, fields) VALUES (?, ?)`, [index, wanted]);
}

interface Word {
  text: string;
  /** How many rows have it. */
  rows: number;
  singular: string;
  letters: number;
}

/** Words listed at most: beyond, mistakes in the rarest ones are no longer found. */
const MAX_WORDS = 200_000;
/** Below this many words, the list is read again after any write; above, every few seconds. */
const SMALL = 10_000;
const FRESH_MS = 5000;

/**
 * The words of each index, kept while the database is open. Reading them takes a tenth of a
 * second for 80,000 words, too long for each search: a busy large table lags by a few seconds,
 * for words written with a mistake only (the exact ones are found by the index itself).
 */
export class SearchWords {
  readonly #kept = new Map<string, { words: Word[]; at: number; changes: number }>();

  clear(): void {
    this.#kept.clear();
  }

  /** `changes` counts what was written so far; null inside writes about to be undone. */
  of(driver: SqlDriver, table: string, changes: number | null): Word[] {
    const kept = this.#kept.get(table);
    if (
      kept !== undefined &&
      (kept.changes === changes || (kept.words.length > SMALL && Date.now() - kept.at < FRESH_MS))
    )
      return kept.words;
    const words = driver
      .exec(
        `SELECT term, doc FROM ${quote(`${indexOf(table)}words`)}
           WHERE length(term) BETWEEN 2 AND 40 LIMIT ${MAX_WORDS}`,
      )
      .rows.map(([term, rows]) => {
        const word = String(term);
        return { text: word, rows: Number(rows), singular: singular(word), letters: letters(word) };
      });
    if (changes !== null) this.#kept.set(table, { words, at: Date.now(), changes });
    return words;
  }
}

/** Without accents or capitals, as the index keeps a word. */
const fold = (value: string) =>
  value
    .toLowerCase()
    .replaceAll("œ", "oe")
    .replaceAll("æ", "ae")
    .normalize("NFD")
    .replaceAll(/\p{M}/gu, "");

/** A French or English plural without its mark: `chevaux` and `cheval`, `notes` and `note`. */
function singular(word: string): string {
  if (word.length < 4) return word;
  if (word.endsWith("eaux")) return word.slice(0, -1);
  if (word.endsWith("aux")) return `${word.slice(0, -3)}al`;
  return word.endsWith("s") || word.endsWith("x") ? word.slice(0, -1) : word;
}

/** The letters a to z a word has, one bit each: two words far apart are told so at once. */
function letters(word: string): number {
  let bits = 0;
  for (let i = 0; i < word.length; i += 1) {
    const place = word.charCodeAt(i) - 97;
    if (place >= 0 && place < 26) bits |= 1 << place;
  }
  return bits;
}

function countBits(bits: number): number {
  let count = 0;
  for (let left = bits; left !== 0; left &= left - 1) count += 1;
  return count;
}

const FAR = 99;

/**
 * How many mistakes lie between two words: a letter more, less, or another, or two exchanged.
 * `max` and beyond is `FAR`. With `start`, between `a` and the nearest beginning of `b`.
 */
function mistakes(a: string, b: string, max: number, start: boolean): number {
  if (a.length - b.length > max || (!start && b.length - a.length > max)) return FAR;
  let before: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    let least = i;
    for (let j = 1; j <= b.length; j += 1) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      let cost = Math.min(last[j]! + 1, row[j - 1]! + 1, last[j - 1]! + same);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        cost = Math.min(cost, before[j - 2]! + 1);
      row.push(cost);
      least = Math.min(least, cost);
    }
    if (least > max) return FAR;
    before = last;
    last = row;
  }
  const cost = start ? Math.min(...last) : last[b.length]!;
  return cost > max ? FAR : cost;
}

/** The mistakes allowed in a word, by its length. None in a number or a reference. */
function allowed(word: string): number {
  if (word.length < 4 || /\d/.test(word)) return 0;
  return word.length < 8 ? 1 : 2;
}

/** Words of the table searched for one word asked for, at each step. */
const NEAREST = 30;

function nearest(found: Word[]): string[] {
  return found
    .toSorted((a, b) => b.rows - a.rows || (a.text < b.text ? -1 : 1))
    .slice(0, NEAREST)
    .map((w) => w.text);
}

/** One word asked for, or words between quotes, which are searched as they are. */
interface Asked {
  text: string;
  exact: boolean;
  last: boolean;
}

const MAX_ASKED = 16;

function asked(input: string): Asked[] {
  const terms: Asked[] = [];
  for (const [i, part] of input.split('"').entries()) {
    const words = fold(part)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w !== "");
    if (i % 2 === 1 && words.length > 0)
      terms.push({ text: words.join(" "), exact: true, last: false });
    else terms.push(...words.map((word) => ({ text: word, exact: false, last: false })));
  }
  const kept = terms.slice(0, MAX_ASKED);
  const last = kept.at(-1);
  // The word being typed: its beginning is enough, unless a space says it is finished.
  if (last !== undefined && !last.exact) last.last = true;
  return kept;
}

/** The steps of a search, from the words as written to two mistakes. */
const STEPS = 5;
const MISTAKES_FROM = 3;

/** What to search for `term` at each step, as FTS5 writes it. */
function widened(term: Asked, typos: boolean, words: () => Word[]): (step: number) => string[] {
  const { text: word, last } = term;
  const exact = [word];
  if (term.exact) return (step) => (step === 0 ? exact : []);
  const begins = last ? word.length >= 2 : word.length >= 3;
  let close: [string[], string[]] | undefined;
  const mistaken = (): [string[], string[]] => {
    const max = allowed(word);
    const found: [Word[], Word[]] = [[], []];
    if (max === 0) return [[], []];
    const bits = letters(word);
    for (const w of words()) {
      const { length } = w.text;
      if (length < word.length - max || (!last && length > word.length + max)) continue;
      const missing = countBits(bits & ~w.letters);
      if (missing > max) continue;
      let count = FAR;
      if (length <= word.length + max && countBits(w.letters & ~bits) <= max)
        count = mistakes(word, w.text, max, false);
      if (count === FAR && last && length > word.length && missing <= 1)
        count = mistakes(word, w.text, 1, true);
      if (count === 1) found[0].push(w);
      else if (count === 2) found[1].push(w);
    }
    return [nearest(found[0]), nearest(found[1])];
  };
  return (step) => {
    switch (step) {
      case 0: {
        if (!typos) return exact;
        const base = singular(word);
        return [
          ...exact,
          ...nearest(words().filter((w) => w.singular === base && w.text !== word)),
        ];
      }
      case 1:
        return begins ? [`${word}*`] : [];
      case 2:
        return typos && word.length >= 3
          ? nearest(words().filter((w) => !w.text.startsWith(word) && w.text.includes(word)))
          : [];
      default:
        if (!typos) return [];
        close ??= mistaken();
        return close[step === MISTAKES_FROM ? 0 : 1];
    }
  };
}

/** Words between quotes for FTS5; none has a quote or a `*` of its own. */
const phrase = (word: string) => (word.endsWith("*") ? `"${word.slice(0, -1)}"*` : `"${word}"`);

/** The rows that answer a search, the best first. The index must be there (`ensureIndex`). */
export function search(
  driver: SqlDriver,
  { table, fields, text, typos = true, where, limit = 20 }: Search,
  params: readonly SqlParam[],
  words: () => Word[],
): Found {
  const terms = asked(text);
  if (terms.length === 0) return { hits: [], words: [] };
  const index = quote(indexOf(table));
  const on = quote(table);
  const sql = `SELECT ${on}."id" FROM ${index} JOIN ${on} ON ${on}.rowid = ${index}.rowid
    WHERE ${index} MATCH ?${where === undefined ? "" : ` AND (${where.sql})`}
    ORDER BY bm25(${index}, ${Object.values(fields).join(", ")}), ${index}.rowid LIMIT `;
  const steps = terms.map((term) => widened(term, typos, words));
  const wanted: string[][] = terms.map(() => []);
  const searched: string[] = [];
  const hits = new Map<SqlCell, SearchHit>();
  for (let step = 0; step < STEPS && hits.size < limit; step += 1) {
    const added = steps.map((next) => next(step));
    if (added.every((a) => a.length === 0)) continue;
    for (const [i, a] of added.entries()) wanted[i]!.push(...a);
    searched.push(...added.flat());
    if (wanted.some((w) => w.length === 0)) continue;
    const match = wanted.map((w) => `(${w.map(phrase).join(" OR ")})`).join(" AND ");
    for (const [id = null] of driver.exec(sql + (limit + hits.size), [match, ...params]).rows) {
      if (hits.size === limit) break;
      if (!hits.has(id)) hits.set(id, { id, approximate: step >= MISTAKES_FROM });
    }
  }
  return { hits: [...hits.values()], words: searched };
}
