/**
 * The conditions of the rules an admin writes in an app: "the customer is a key account", "the
 * amount is over €500". The app names its facts once; from them come the schema to store a
 * condition, whether it holds, and the words a screen shows. What a rule then does is the app's.
 */
import { z } from "zod";

export type FactValue = string | number | boolean | readonly string[] | null | undefined;

export interface Option {
  value: string;
  label: string;
}

export type Fact =
  /** An amount or a count. `currency` writes €500, `unit` writes 10 days. */
  | { type: "number"; label: string; currency?: string; unit?: string }
  /** One value of a list. */
  | { type: "choice"; label: string; options: readonly Option[] }
  /** Several values of a list: labels, teams. */
  | { type: "tags"; label: string; options: readonly Option[] }
  /** Words, compared without their case. */
  | { type: "text"; label: string };

export type Operator =
  | "is"
  | "isNot"
  | "over"
  | "under"
  | "atLeast"
  | "atMost"
  | "contains"
  | "anyOf"
  | "noneOf";

export interface Condition<Field extends string = string> {
  field: Field;
  op: Operator;
  value: string | number | string[];
}

/**
 * The shape of a condition, whatever its facts: for the row of a table. Check what a person sends
 * with the `schema` of `conditions()`, which also knows the values.
 */
export const condition = z.object({
  field: z.string().max(64),
  op: z.enum([
    "is",
    "isNot",
    "over",
    "under",
    "atLeast",
    "atMost",
    "contains",
    "anyOf",
    "noneOf",
  ]) satisfies z.ZodType<Operator>,
  value: z.union([z.string().max(500), z.number(), z.array(z.string().max(500)).max(100)]),
});

/** The operators each type of fact knows, in the order a menu shows them. */
export const OPERATORS = {
  number: ["over", "under", "atLeast", "atMost", "is"],
  choice: ["is", "isNot", "anyOf", "noneOf"],
  tags: ["contains", "anyOf", "noneOf"],
  text: ["contains", "is", "isNot"],
} as const satisfies Record<Fact["type"], readonly Operator[]>;

/** The words of each operator, as they stand between a fact and its value. */
export const OPERATOR_WORDS: Record<Operator, string> = {
  is: "is",
  isNot: "is not",
  over: "is over",
  under: "is under",
  atLeast: "is at least",
  atMost: "is at most",
  contains: "contains",
  anyOf: "is one of",
  noneOf: "is none of",
};

/** A list of labels takes the plural: "the labels include Bug or Refund". */
const TAGS_WORDS: Partial<Record<Operator, string>> = {
  contains: "include",
  anyOf: "include",
  noneOf: "do not include",
};

/** What the short form says before the value ("Over €500"); nothing for a plain "is". */
const SHORT: Partial<Record<Operator, string>> = {
  isNot: "not",
  over: "over",
  under: "under",
  atLeast: "at least",
  atMost: "at most",
  noneOf: "none of",
};

const LOCALE = "en-GB";
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const plural = (n: number, unit: string) => (n === 1 ? unit.replace(/s$/, "") : unit);

/** One problem with a condition, or null: it must fit the type of its fact. */
function problem(fact: Fact | undefined, { op, value }: Condition): string | null {
  if (fact === undefined) return "This fact is not known.";
  if (!(OPERATORS[fact.type] as readonly Operator[]).includes(op)) {
    return `"${OPERATOR_WORDS[op]}" does not go with ${fact.label}.`;
  }
  if (fact.type === "number") return typeof value === "number" ? null : "Give a number.";
  if (op === "anyOf" || op === "noneOf") {
    if (!Array.isArray(value) || value.length === 0) return "Give at least one value.";
  } else if (typeof value !== "string" || value === "") return "Give a value.";
  if (fact.type === "text") return null;
  const known = new Set(fact.options.map((o) => o.value));
  return [value].flat().every((v) => known.has(String(v))) ? null : "This value is not known.";
}

function holdsOne({ op, value }: Condition, fact: FactValue): boolean {
  // Nothing is known: no condition holds, not even "is not", so that a rule never acts blindly.
  if (fact === null || fact === undefined) return false;
  if (typeof fact === "number") {
    const wanted = Number(value);
    if (op === "over") return fact > wanted;
    if (op === "under") return fact < wanted;
    if (op === "atLeast") return fact >= wanted;
    if (op === "atMost") return fact <= wanted;
    return op === "is" && fact === wanted;
  }
  const wanted = [value].flat().map((v) => String(v).toLowerCase());
  if (typeof fact === "object") {
    const has = fact.some((v) => wanted.includes(v.toLowerCase()));
    return op === "noneOf" ? !has : (op === "contains" || op === "anyOf") && has;
  }
  const known = String(fact).toLowerCase();
  if (op === "contains") return wanted.every((v) => known.includes(v));
  if (op === "is" || op === "anyOf") return wanted.includes(known);
  return (op === "isNot" || op === "noneOf") && !wanted.includes(known);
}

export interface Conditions<Field extends string> {
  facts: Record<Field, Fact>;
  /** One condition, checked against the type of its fact: for a table or the input of an action. */
  schema: z.ZodType<Condition<Field>, Condition<Field>>;
  /** Whether all of them hold. No condition always holds; a fact that is not known never does. */
  holds(list: readonly Condition<Field>[], facts: Partial<Record<Field, FactValue>>): boolean;
  /** Each condition with whether it holds: "Try it" shows which one stopped the rule. */
  explain(
    list: readonly Condition<Field>[],
    facts: Partial<Record<Field, FactValue>>,
  ): { condition: Condition<Field>; holds: boolean; sentence: string }[];
  /** "the amount is over €500 and the customer is Key account"; "always" without a condition. */
  sentence(list: readonly Condition<Field>[]): string;
  /** "Over €500", "Over 10 days", "Key account": beside a step or in a chip. */
  short(condition: Condition<Field>): string;
}

export function conditions<Field extends string>(facts: Record<Field, Fact>): Conditions<Field> {
  const factOf = (field: string): Fact | undefined =>
    Object.hasOwn(facts, field) ? facts[field as Field] : undefined;

  const valueWords = ({ field, value }: Condition): string => {
    const fact = factOf(field);
    if (fact?.type === "number") {
      const n = Number(value);
      if (fact.currency !== undefined) {
        return new Intl.NumberFormat(LOCALE, {
          style: "currency",
          currency: fact.currency,
          minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
        }).format(n);
      }
      const written = new Intl.NumberFormat(LOCALE).format(n);
      return fact.unit === undefined ? written : `${written} ${plural(n, fact.unit)}`;
    }
    const options = fact !== undefined && "options" in fact ? fact.options : [];
    const names = [value].flat().map((v) => {
      const label = options.find((o) => o.value === v)?.label;
      return label ?? (fact?.type === "text" ? `“${v}”` : String(v));
    });
    return new Intl.ListFormat(LOCALE, { type: "disjunction" }).format(names);
  };

  const sentenceOf = (condition: Condition): string => {
    const fact = factOf(condition.field);
    const verb =
      (fact?.type === "tags" ? TAGS_WORDS[condition.op] : undefined) ??
      OPERATOR_WORDS[condition.op];
    return `${fact?.label ?? condition.field} ${verb} ${valueWords(condition)}`;
  };

  return {
    facts,
    schema: condition.check((ctx) => {
      const message = problem(factOf(ctx.value.field), ctx.value);
      if (message !== null) {
        ctx.issues.push({ code: "custom", message, input: ctx.value, path: ["value"] });
      }
    }) as unknown as z.ZodType<Condition<Field>, Condition<Field>>,
    holds: (list, known) => list.every((c) => holdsOne(c, known[c.field])),
    explain: (list, known) =>
      list.map((condition) => ({
        condition,
        holds: holdsOne(condition, known[condition.field]),
        sentence: sentenceOf(condition),
      })),
    sentence: (list) =>
      list.length === 0
        ? "always"
        : new Intl.ListFormat(LOCALE, { type: "conjunction" }).format(list.map(sentenceOf)),
    short: (condition) =>
      capital([SHORT[condition.op], valueWords(condition)].filter(Boolean).join(" ")),
  };
}
