/**
 * The model that is not one: an answer made up from the call, the same each time, to try an app
 * without a key. `crates/sf-ai/src/simulated.rs` gives the same; `fixtures/ai` keeps both in step.
 */
import type { AiGenerateArgs } from "@stackforge/contracts/host-api";

/** The text a simulated model answers. */
export function simulated(args: AiGenerateArgs): string {
  if (args.output !== undefined)
    return JSON.stringify(sample(args.output.schema, args.output.schema, 0));
  const asked = args.messages.findLast((m) => m.role === "user");
  const question = (asked?.content ?? [])
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join(" ");
  return `Simulated answer to: ${[...question].slice(0, 200).join("")}`;
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};

const FORMATS: Record<string, string> = {
  "date-time": "2026-01-01T00:00:00Z",
  date: "2026-01-01",
  time: "00:00:00Z",
  email: "person@example.com",
  uri: "https://example.com",
  uuid: "00000000-0000-4000-8000-000000000000",
};

/** A value the schema accepts, as far as its types, choices and required fields go. */
function sample(schema: unknown, root: Json, depth: number): unknown {
  const s = object(schema);
  if (depth > 12) return null;
  if (typeof s.$ref === "string") {
    const target = s.$ref
      .replace(/^#\/?/, "")
      .split("/")
      .reduce<unknown>((at, key) => (key === "" ? at : object(at)[key]), root);
    return sample(target, root, depth + 1);
  }
  if ("const" in s) return s.const;
  if ("default" in s) return s.default;
  if (Array.isArray(s.enum)) return s.enum[0] ?? null;
  const choices = s.anyOf ?? s.oneOf;
  if (Array.isArray(choices)) return sample(choices[0], root, depth + 1);
  const type = Array.isArray(s.type) ? s.type[0] : s.type;
  switch (type) {
    case "object":
      return Object.fromEntries(
        Object.entries(object(s.properties))
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, value]) => [key, sample(value, root, depth + 1)]),
      );
    case "array":
      return [sample(s.items, root, depth + 1)];
    case "string":
      return FORMATS[String(s.format)] ?? "text";
    case "integer":
    case "number":
      return typeof s.minimum === "number" ? s.minimum : 1;
    case "boolean":
      return true;
    default:
      return null;
  }
}
