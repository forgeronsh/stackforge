import type { z } from "zod";

/*
 * Between Zod and SQLite. A row schema says how each field is stored (TEXT, INTEGER, REAL) and
 * read back: dates as RFC 3339 text, booleans as 0 or 1, objects and arrays as JSON text. The
 * same decoding turns what a query read from the database into what its output schema expects.
 */

interface Def {
  type: string;
  innerType?: z.ZodType;
  in?: z.ZodType;
  getter?: () => z.ZodType;
  shape?: Record<string, z.ZodType>;
  element?: z.ZodType;
  valueType?: z.ZodType;
  options?: z.ZodType[];
  values?: unknown[];
  checks?: { _zod: { def: { check: string; format?: string } } }[];
}

const def = (schema: z.ZodType): Def => (schema as unknown as { _zod: { def: Def } })._zod.def;

const WRAPPERS = new Set([
  "optional",
  "nullable",
  "default",
  "prefault",
  "readonly",
  "catch",
  "nonoptional",
]);

/** The schema under optional, nullable, default and the like; `nullable` says if null fits. */
export function unwrap(schema: z.ZodType): { core: z.ZodType; nullable: boolean } {
  let current = schema;
  let nullable = false;
  for (let depth = 0; depth < 32; depth += 1) {
    const d = def(current);
    if (d.type === "optional" || d.type === "nullable" || d.type === "default")
      nullable ||= d.type !== "default";
    if (WRAPPERS.has(d.type) && d.innerType) current = d.innerType;
    else if (d.type === "pipe" && d.in) current = d.in;
    else if (d.type === "lazy" && d.getter) current = d.getter();
    else break;
  }
  return { core: current, nullable };
}

/** The Zod type under optional, nullable and the like: `string`, `date`, `array`. */
export const typeOf = (schema: z.ZodType): string => def(unwrap(schema).core).type;

/** What a list holds, or undefined for anything else. */
export const elementOf = (schema: z.ZodType): z.ZodType | undefined =>
  typeOf(schema) === "array" ? def(unwrap(schema).core).element : undefined;

export type Storage = "TEXT" | "INTEGER" | "REAL" | "JSON";

/** How a value of this schema is stored. */
export function storageOf(schema: z.ZodType): Storage {
  const { core } = unwrap(schema);
  const d = def(core);
  switch (d.type) {
    case "string":
    case "enum":
    case "date":
    case "template_literal":
      return "TEXT";
    case "boolean":
    case "bigint":
      return "INTEGER";
    case "number":
      return isInteger(core) ? "INTEGER" : "REAL";
    case "literal":
      return typeof d.values?.[0] === "number"
        ? "REAL"
        : typeof d.values?.[0] === "boolean"
          ? "INTEGER"
          : "TEXT";
    default:
      return "JSON";
  }
}

function isInteger(schema: z.ZodType): boolean {
  const format = (schema as unknown as { format?: string | null }).format;
  if (format === "safeint" || format === "int32" || format === "uint32") return true;
  return (def(schema).checks ?? []).some((c) => c._zod.def.format?.includes("int") ?? false);
}

/** The fields of an object schema, or undefined. */
export function shapeOf(schema: z.ZodType): Record<string, z.ZodType> | undefined {
  const { core } = unwrap(schema);
  return def(core).type === "object" ? def(core).shape : undefined;
}

/** A JS value as SQL stores it. */
export function encode(value: unknown, schema?: z.ZodType): null | number | string {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number" || typeof value === "string") {
    if (schema && storageOf(schema) === "JSON") return JSON.stringify(value);
    return value;
  }
  if (typeof value === "bigint") return value.toString();
  return JSON.stringify(value);
}

/**
 * What the schema expects, from what SQL (or JSON) gave. Leaves anything it does not know as is.
 * `inJson`: the value comes from a JSON text already read, where the text "1" is not a number.
 */
export function decode(value: unknown, schema: z.ZodType, inJson = false): unknown {
  if (value === null || value === undefined)
    return value === null && unwrap(schema).nullable ? null : undefined;
  const { core } = unwrap(schema);
  const d = def(core);
  const within = inJson || typeof value === "string";
  switch (d.type) {
    case "date":
      return typeof value === "string" || typeof value === "number" ? new Date(value) : value;
    case "boolean":
      return typeof value === "number" ? value !== 0 : value;
    case "bigint":
      return typeof value === "string" || typeof value === "number" ? BigInt(value) : value;
    case "object": {
      const parsed = typeof value === "string" ? safeJson(value) : value;
      if (typeof parsed !== "object" || parsed === null || !d.shape) return parsed;
      const out: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };
      for (const [key, field] of Object.entries(d.shape)) {
        if (key in out) out[key] = decode(out[key], field, within);
      }
      return out;
    }
    case "array": {
      const parsed = typeof value === "string" ? safeJson(value) : value;
      return Array.isArray(parsed) && d.element
        ? parsed.map((item) => decode(item, d.element!, within))
        : parsed;
    }
    case "record": {
      const parsed = typeof value === "string" ? safeJson(value) : value;
      if (typeof parsed !== "object" || parsed === null || !d.valueType) return parsed;
      return Object.fromEntries(
        Object.entries(parsed as Record<string, unknown>).map(([k, v]) => [
          k,
          // SQL gives no record: what this one holds is read already.
          decode(v, d.valueType!, true),
        ]),
      );
    }
    case "union":
    case "tuple":
    case "intersection":
    case "any":
    case "unknown":
      return typeof value === "string" && !inJson && storageOf(core) === "JSON"
        ? safeJson(value)
        : value;
    default:
      return value;
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** A row of the database, decoded field by field with the row schema. */
export function decodeRow(
  row: Record<string, unknown>,
  rowSchema: z.ZodType,
): Record<string, unknown> {
  return decode(row, rowSchema) as Record<string, unknown>;
}

/** Values as JSON carries them: dates as text, bigints as text. */
export function toJson(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, v: unknown) => (typeof v === "bigint" ? v.toString() : v)),
  );
}

/** Whether a field holds a date, whose text sorts by time: a date, or an ISO day or moment. */
export const isDate = (schema: z.ZodType): boolean => {
  const { core } = unwrap(schema);
  const { type } = def(core);
  const { format } = core as unknown as { format?: string | null };
  return type === "date" || (type === "string" && (format === "date" || format === "datetime"));
};
