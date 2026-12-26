import { z } from "zod";

type Json = Record<string, unknown>;

/**
 * The JSON Schema of an input or output, as the build writes it: a date is an ISO string.
 * `metadata` is where descriptions and ids are read, zod's own registry when absent.
 */
export function jsonSchemaOf(
  schema: z.ZodType,
  io: "input" | "output",
  metadata: typeof z.globalRegistry = z.globalRegistry,
): Json {
  const json = z.toJSONSchema(schema, {
    target: "draft-2020-12",
    io,
    metadata,
    unrepresentable: "any",
    override: (ctx) => {
      const type = (ctx.zodSchema as unknown as { _zod: { def: { type: string } } })._zod.def.type;
      if (type === "date") Object.assign(ctx.jsonSchema, { type: "string", format: "date-time" });
    },
  });
  return json as Json;
}

/** What every provider that holds a model to a schema understands. */
const KNOWN = new Set([
  "$ref",
  "$defs",
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "anyOf",
  "enum",
  "const",
  "description",
]);
/** Said in words instead: the model reads them, and the answer is checked against Zod anyway. */
const SAID = new Set([
  "minLength",
  "maxLength",
  "pattern",
  "format",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minItems",
  "maxItems",
]);

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A schema as every provider takes it. `strict`: the provider can hold the model to it, which
 * asks that each object names all its fields and requires them.
 */
export function portable(schema: Json): { schema: Json; strict: boolean } {
  let strict = true;
  const each = (value: unknown): unknown =>
    isObject(value)
      ? Object.fromEntries(Object.entries(value).map(([name, s]) => [name, walk(s)]))
      : value;
  const walk = (value: unknown): unknown => {
    if (!isObject(value)) return value;
    const out: Json = {};
    const said: string[] = [];
    for (const [key, given] of Object.entries(value)) {
      if (key === "properties" || key === "$defs") out[key] = each(given);
      else if (key === "items") out[key] = walk(given);
      else if (key === "anyOf" || key === "oneOf")
        out["anyOf"] = Array.isArray(given) ? given.map(walk) : given;
      else if (key === "additionalProperties") out[key] = isObject(given) ? walk(given) : given;
      else if (KNOWN.has(key)) out[key] = given;
      else if (SAID.has(key)) {
        // The bounds of every z.int() say nothing.
        if (Math.abs(Number(given)) !== Number.MAX_SAFE_INTEGER)
          said.push(`${key}: ${String(given)}`);
      } else if (key === "allOf" || key === "prefixItems") {
        out[key] = Array.isArray(given) ? given.map(walk) : given;
        strict = false;
      }
    }
    if (said.length > 0)
      out["description"] = [out["description"], `(${said.join(", ")})`].filter(Boolean).join(" ");
    if (out["type"] === "object") {
      const names = Object.keys(isObject(out["properties"]) ? out["properties"] : {});
      out["additionalProperties"] ??= false;
      const required = Array.isArray(out["required"]) ? out["required"] : [];
      if (out["additionalProperties"] !== false || names.some((name) => !required.includes(name)))
        strict = false;
    } else if (!["type", "anyOf", "enum", "const", "$ref"].some((key) => key in out)) {
      // Anything goes: nothing to hold the model to.
      strict = false;
    }
    return out;
  };
  const made = walk(schema) as Json;
  return { schema: made, strict };
}
