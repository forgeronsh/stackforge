// A JSON Schema (the subset Zod writes: draft 2020-12) as a short TypeScript type, for the
// signatures `catalog.describe` shows the model. Not a full converter: what a model needs to call
// an operation right, in as few tokens as possible.

type Schema = Record<string, unknown>;

const MAX_DEPTH = 6;

const isSchema = (v: unknown): v is Schema =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A property name as TypeScript writes it: bare when it can be, quoted otherwise. */
const key = (name: string): string =>
  /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);

/** The schema as a TypeScript type; `unknown` for what it cannot say. */
export function schemaToTs(schema: unknown, depth = 0): string {
  if (!isSchema(schema)) return schema === true ? "unknown" : "never";
  if (depth > MAX_DEPTH) return "unknown";
  if (Array.isArray(schema["enum"])) return union(schema["enum"].map((v) => JSON.stringify(v)));
  if ("const" in schema) return JSON.stringify(schema["const"]);
  for (const k of ["anyOf", "oneOf"]) {
    const list = schema[k];
    if (Array.isArray(list)) return union(list.map((s) => schemaToTs(s, depth + 1)));
  }
  if (Array.isArray(schema["allOf"])) {
    const parts = schema["allOf"].map((s) => schemaToTs(s, depth + 1));
    return parts.length === 1 ? (parts[0] ?? "unknown") : parts.join(" & ");
  }
  const types = Array.isArray(schema["type"]) ? (schema["type"] as unknown[]) : [schema["type"]];
  const nullable = types.includes("null");
  const rest = types.filter((t) => t !== "null" && t !== undefined);
  let out: string;
  if (rest.length > 1) out = union(rest.map((t) => schemaToTs({ ...schema, type: t }, depth)));
  else out = single(schema, rest[0], depth);
  return nullable ? union([out, "null"]) : out;
}

function single(schema: Schema, type: unknown, depth: number): string {
  if (type === "object" || (type === undefined && isSchema(schema["properties"]))) {
    const props = isSchema(schema["properties"]) ? schema["properties"] : {};
    const required = new Set(
      Array.isArray(schema["required"]) ? (schema["required"] as string[]) : [],
    );
    const fields = Object.entries(props).map(
      ([name, s]) => `${key(name)}${required.has(name) ? "" : "?"}: ${schemaToTs(s, depth + 1)}`,
    );
    const extra = schema["additionalProperties"];
    if (isSchema(extra)) fields.push(`[key: string]: ${schemaToTs(extra, depth + 1)}`);
    if (fields.length > 0) return `{ ${fields.join("; ")} }`;
    // `properties: {}` is an empty object; no properties at all says nothing of its keys.
    return isSchema(schema["properties"]) ? "{}" : "Record<string, unknown>";
  }
  if (type === "array") {
    const item = schemaToTs(schema["items"] ?? true, depth + 1);
    return /[ |&]/.test(item) && !item.startsWith("{") ? `(${item})[]` : `${item}[]`;
  }
  if (type === "integer" || type === "number") return "number";
  if (type === "string") return "string";
  if (type === "boolean") return "boolean";
  return "unknown";
}

function union(parts: string[]): string {
  const seen = [...new Set(parts)];
  return seen.length === 0 ? "never" : seen.join(" | ");
}
