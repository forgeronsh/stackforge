import { DefinitionKind, type Diagnostic } from "@stackforge/contracts/worker";

/**
 * How the worker sees what the SDK declares, without importing the SDK: every SDK call returns
 * an object carrying this symbol. `Symbol.for`, because the app is bundled and two copies of the
 * SDK may meet in one process.
 */
export const DEFINITION = Symbol.for("stackforge.definition");

/** What `definitionOf(x)` of the SDK returns. Schemas are the Zod objects, not yet converted. */
export interface SdkDefinition {
  kind: string;
  name: string;
  module?: string;
  options: Record<string, unknown>;
  schemas: Record<string, unknown>;
}

/** A definition found in a loaded file, with the file and export it came from. */
export interface FoundDefinition extends SdkDefinition {
  /** Project-relative path of the file that exports it. */
  file: string;
  exportName: string;
  /** The exported object itself: `output: Deal` passes the entity, not its schema. */
  value: unknown;
  /** The module it belongs to: the folder modules/<m>/, or "app" for app.ts and bridges/. */
  module: string;
}

export function definitionOf(value: unknown): SdkDefinition | undefined {
  if ((typeof value !== "object" && typeof value !== "function") || value === null) return;
  const def = (value as Record<symbol, unknown>)[DEFINITION];
  if (typeof def !== "object" || def === null) return;
  const { kind, name } = def as Partial<SdkDefinition>;
  if (typeof kind !== "string" || typeof name !== "string") return;
  const record = def as Partial<SdkDefinition>;
  return {
    kind,
    name,
    ...(typeof record.module === "string" ? { module: record.module } : {}),
    options: isRecord(record.options) ? record.options : {},
    schemas: isRecord(record.schemas) ? record.schemas : {},
  };
}

/** The module of a file, by the rule the Static Analyser applies too. */
function moduleOfPath(path: string): string {
  const match = /^modules\/([^/]+)\//.exec(path);
  return match?.[1] ?? "app";
}

/** Every definition exported by the loaded files, in file then export order. */
export function collectDefinitions(
  files: ReadonlyArray<{ path: string; exports: Record<string, unknown> }>,
): FoundDefinition[] {
  const found: FoundDefinition[] = [];
  for (const file of files) {
    for (const exportName of Object.keys(file.exports).sort()) {
      const def = definitionOf(file.exports[exportName]);
      if (!def) continue;
      found.push({
        ...def,
        file: file.path,
        exportName,
        value: file.exports[exportName],
        module: moduleOfPath(file.path),
      });
    }
  }
  return found;
}

/** The kinds that worker/1 compares with the Static Analyser; the others stay internal. */
const COMPARED = new Set<string>(DefinitionKind.options);
export const isCompared = (kind: string): kind is DefinitionKind =>
  COMPARED.has(kind as DefinitionKind);
type DefinitionKind = (typeof DefinitionKind.options)[number];

/** Kinds whose single schema has a name of its own in the manifest (`Deal`, `Amount`). */
const NAMED = new Set(["entity", "value_object"]);

export interface SchemaEntry {
  /** The id in `manifest.schemas`. */
  id: string;
  /** The Zod object. */
  schema: unknown;
  /** Which direction of the schema the manifest describes. */
  io: "input" | "output";
}

/**
 * The ids of every schema, by the convention agreed with the Static Analyser: an entity or a
 * value object keeps its name; any other schema is `<definition>.<field>` (`deals.move.input`,
 * `deals.row`, `deal.moved.payload`), unless it is the very object an entity or value object
 * names, in which case it points at that name.
 */
export function schemaEntries(definitions: readonly FoundDefinition[]): {
  entries: SchemaEntry[];
  refs: Map<string, Record<string, string>>;
} {
  const named = new Map<unknown, string>();
  const entries = new Map<string, SchemaEntry>();
  for (const def of definitions) {
    if (!NAMED.has(def.kind)) continue;
    const schema = def.schemas["schema"];
    if (schema === undefined) continue;
    named.set(schema, def.name);
    named.set(def.value, def.name);
    entries.set(def.name, { id: def.name, schema, io: "output" });
  }
  const refs = new Map<string, Record<string, string>>();
  for (const def of definitions) {
    if (NAMED.has(def.kind)) continue;
    const own: Record<string, string> = {};
    for (const field of Object.keys(def.schemas).sort()) {
      const schema = def.schemas[field];
      if (schema === undefined) continue;
      const id = named.get(schema) ?? `${def.name}.${field}`;
      own[field] = id;
      if (!entries.has(id)) entries.set(id, { id, schema, io: ioOf(field) });
    }
    refs.set(keyOf(def), own);
  }
  return { entries: [...entries.values()], refs };
}

const ioOf = (field: string): "input" | "output" =>
  field === "output" || field === "row" ? "output" : "input";

export const keyOf = (def: { kind: string; module: string; name: string }): string =>
  `${def.kind}:${def.module}:${def.name}`;

/** Something with Zod 4's `toJSONSchema`, taken from the app's own copy of zod. */
export type ToJsonSchema = (schema: never, options: Record<string, unknown>) => unknown;

/** Converts every schema; one that cannot be written as JSON Schema becomes SF3006. */
export function convertSchemas(
  entries: readonly SchemaEntry[],
  toJsonSchema: ToJsonSchema,
): { schemas: Record<string, Record<string, unknown>>; diagnostics: Diagnostic[] } {
  const schemas: Record<string, Record<string, unknown>> = {};
  const diagnostics: Diagnostic[] = [];
  for (const entry of [...entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const refused = new Set<string>();
    try {
      const json = toJsonSchema(entry.schema as never, {
        target: "draft-2020-12",
        io: entry.io,
        unrepresentable: "any",
        override: (ctx: { zodSchema: unknown; jsonSchema: Record<string, unknown> }) => {
          const type = zodType(ctx.zodSchema);
          // A date travels as an ISO 8601 string in JSON, in every interface of the app.
          if (type === "date")
            Object.assign(ctx.jsonSchema, { type: "string", format: "date-time" });
          else if (type !== undefined && UNREPRESENTABLE.has(type)) refused.add(type);
        },
      });
      if (!isRecord(json)) throw new Error("the result is not an object");
      if (refused.size > 0) throw new Error(`${[...refused].sort().join(", ")} has no JSON form`);
      schemas[entry.id] = json;
    } catch (error) {
      diagnostics.push({
        code: "SF3006",
        severity: "error",
        message: `The schema \`${entry.id}\` cannot be written as JSON Schema: ${messageOf(error)}`,
      });
    }
  }
  return { schemas, diagnostics };
}

/** Zod 4 types with no JSON Schema form; `date` is written as a date-time string instead. */
const UNREPRESENTABLE = new Set([
  "bigint",
  "symbol",
  "function",
  "map",
  "set",
  "undefined",
  "void",
  "nan",
  "custom",
]);

function zodType(schema: unknown): string | undefined {
  const def = (schema as { _zod?: { def?: { type?: unknown } } } | null)?._zod?.def;
  return typeof def?.type === "string" ? def.type : undefined;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
