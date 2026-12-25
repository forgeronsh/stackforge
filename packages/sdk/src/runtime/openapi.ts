import { z } from "zod";

import type { Interface } from "../app.ts";
import { definitionOf, type DefinitionInfo } from "../definition.ts";
import { ERROR_CODES } from "../errors.ts";
import type { OperationDefinition } from "../operations.ts";
import type { Registry } from "./registry.ts";
import { jsonSchemaOf } from "./schema.ts";

/*
 * The HTTP API of an app as an OpenAPI document, at GET /api/openapi.json: a client in any
 * language is generated from it. It is drawn from the declarations the engine runs, so it cannot
 * say something else than the app does, and it is the same on every host.
 *
 * Version 3.1, and every call as a POST, reads included: generators refuse 3.2, or drop its
 * `query` method without a word, and few of them write a JSON object in a query string.
 */

export const OPENAPI_PATH = "/api/openapi.json";

type Json = Record<string, unknown>;
type Io = "input" | "output";

export interface OpenApiDocument {
  openapi: "3.1.1";
  info: Json;
  servers: Json[];
  security: Json[];
  tags: { name: string }[];
  paths: Record<string, { post: Json }>;
  /** The events the app sends to the addresses an owner gives (`webhook: true`). */
  webhooks?: Record<string, { post: Json }>;
  components: { schemas: Record<string, Json>; responses: Json; securitySchemes: Json };
}

const DEFAULT_INTERFACES: readonly Interface[] = ["web", "api", "cli"];

/** What an answer other than 200 means, by status. */
const REFUSALS: Record<number, string> = {
  400: "The input is not what the call takes: `error.issues` says where.",
  401: "No key, or a key that opens nothing here.",
  403: "The caller has no right to do this.",
  404: "Nothing by this name or this id.",
  409: "What is asked conflicts with what the app holds.",
  429: "Too many calls: `Retry-After` says when to come back.",
  500: "The app failed.",
};

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `deals.moveStage` → `DealsMoveStage`: a name every language takes for a type. */
const pascal = (name: string): string =>
  name
    .split(/[^A-Za-z0-9]+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");

const refTo = (kind: "schemas" | "responses", name: string) => ({
  $ref: `#/components/${kind}/${name}`,
});

/** `value` with each `$ref` it holds passed through `to`. */
function withRefs(value: unknown, to: (ref: string) => string): unknown {
  if (Array.isArray(value)) return value.map((item) => withRefs(item, to));
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === "$ref" && typeof item === "string" ? to(item) : withRefs(item, to),
    ]),
  );
}

/**
 * An answer without `additionalProperties: false`: the app may answer one more field tomorrow, and
 * a client made today must take it.
 */
function open(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(open);
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, item]) => key !== "additionalProperties" || item !== false)
      .map(([key, item]) => [key, open(item)]),
  );
}

function refsIn(value: unknown): Set<string> {
  const found = new Set<string>();
  withRefs(value, (ref) => {
    found.add(ref);
    return ref;
  });
  return found;
}

/** The schemas of the document: one per input and output, one per entity or value object. */
class Components {
  readonly schemas: Record<string, Json> = {};
  /** The name given to each entity and value object, so that two of one name stay apart. */
  readonly #ids = new Map<unknown, string>();
  readonly #taken = new Set<string>();
  /** The entities as answers show them, to know when an input takes another shape. */
  readonly #answered = new Map<string, unknown>();

  /** What `.meta()` says of a schema, with the name of an entity as the id of its component. */
  readonly #metadata = {
    get: (schema: z.ZodType) => {
      const meta = z.globalRegistry.get(schema);
      const id = this.#idOf(schema);
      return id === undefined ? meta : { ...meta, id };
    },
  } as unknown as typeof z.globalRegistry;

  #idOf(schema: z.ZodType): string | undefined {
    const known = this.#ids.get(schema);
    if (known !== undefined) return known;
    const { typeName } = schema as { typeName?: unknown };
    const name = typeof typeName === "string" ? typeName : z.globalRegistry.get(schema)?.id;
    if (typeof name !== "string") return undefined;
    const base = pascal(name) || "Schema";
    let id = base;
    for (let n = 2; this.#taken.has(id); n += 1) id = `${base}${n}`;
    this.#taken.add(id);
    this.#ids.set(schema, id);
    return id;
  }

  /** Adds `schema` under `name` and returns the reference to it. */
  add(name: string, schema: z.ZodType, io: Io): Json {
    const json = jsonSchemaOf(schema, io, this.#metadata);
    const { $schema: _, $defs = {}, ...body } = (io === "output" ? open(json) : json) as Json;
    const defs = $defs as Json;
    const nameOf = (key: string): string => {
      // A schema that holds itself has no name of its own.
      if (key.startsWith("__")) return `${name}${pascal(key)}`;
      return io === "output" || this.#sameAsAnswered(key, defs) ? key : `${key}Input`;
    };
    const to = (ref: string): string =>
      refTo(
        "schemas",
        ref === "#" ? name : nameOf(decodeURIComponent(ref.slice("#/$defs/".length))),
      ).$ref;
    for (const [key, def] of Object.entries(defs)) {
      if (io === "output") this.#answered.set(key, def);
      this.#put(nameOf(key), withRefs(def, to) as Json);
    }
    const own = withRefs(body, to) as Json;
    if (Object.keys(own).length === 1 && typeof own["$ref"] === "string") return own;
    this.#put(name, own);
    return refTo("schemas", name);
  }

  /** A title of its own for each: some generators name a type after it, and drop two of a name. */
  #put(name: string, schema: Json): void {
    this.schemas[name] = { ...schema, title: name };
  }

  /** True when an input takes the entity as answers show it, down to what it holds. */
  #sameAsAnswered(key: string, defs: Json, seen = new Set<string>()): boolean {
    if (seen.has(key)) return true;
    seen.add(key);
    const answered = this.#answered.get(key);
    if (answered === undefined) return true;
    if (JSON.stringify(answered) !== JSON.stringify(defs[key])) return false;
    return [...refsIn(defs[key])].every((ref) =>
      this.#sameAsAnswered(ref.slice("#/$defs/".length), defs, seen),
    );
  }
}

const jsonBody = (schema: Json) => ({ content: { "application/json": { schema } } });

/** The answer of a call: `{ ok, result }`, where an action that returns nothing has no `result`. */
function answerOf(result: Json | undefined, always: boolean): Json {
  return {
    type: "object",
    properties: { ok: { type: "boolean", const: true }, ...(result ? { result } : {}) },
    required: always ? ["ok", "result"] : ["ok"],
  };
}

/** True when `undefined` is a good answer: JSON has no word for it, so `result` is then absent. */
function mayBeNothing(output: z.ZodType): boolean {
  try {
    const parsed = output.safeParse(undefined);
    return parsed.success && parsed.data === undefined;
  } catch {
    // A check that waits for something: it had a value to check.
    return false;
  }
}

const ERROR: Json = {
  title: "Error",
  type: "object",
  properties: {
    ok: { type: "boolean", const: false },
    error: {
      type: "object",
      properties: {
        code: {
          type: "string",
          description: `What went wrong, for a program: ${Object.keys(ERROR_CODES).join(", ")}.`,
        },
        message: { type: "string", description: "What went wrong, for a person." },
        issues: {
          type: "array",
          description: "Where the input is wrong.",
          items: {
            type: "object",
            properties: {
              path: { type: "array", items: { type: ["string", "integer"] } },
              message: { type: "string" },
            },
            required: ["path", "message"],
          },
        },
        permission: { type: "string", description: "The permission the app misses." },
        retryAfter: { type: "number", description: "Seconds before the call can succeed." },
        data: { type: "object", description: "What the app adds." },
      },
      required: ["code", "message"],
    },
  },
  required: ["ok", "error"],
};

/** The headers of Standard Webhooks, which a library checks for who receives them. */
const SIGNED = {
  "webhook-id": "The same at each try: what was already received is left alone.",
  "webhook-timestamp": "When it was signed, in seconds.",
  "webhook-signature": "`v1,` and the signature in base64; two while a secret is replaced.",
};

/** What the app sends for an event, as `webhookRequest` of the host writes it. */
const sentOf = ({ name, options }: DefinitionInfo, payload: Json): Json => ({
  operationId: `on${pascal(name)}`,
  summary: typeof options["description"] === "string" ? options["description"] : name,
  // Signed with the secret of the address, not with a key of the API.
  security: [],
  parameters: Object.entries(SIGNED).map(([header, description]) => ({
    name: header,
    in: "header",
    required: true,
    description,
    schema: { type: "string" },
  })),
  requestBody: {
    required: true,
    ...jsonBody({
      type: "object",
      properties: {
        type: { type: "string", const: name },
        timestamp: { type: "string", format: "date-time" },
        data: payload,
      },
      required: ["type", "timestamp", "data"],
    }),
  },
  responses: {
    "2XX": { description: "Received. Any other answer is tried again, for about a day." },
    410: { description: "Nobody listens here any more: nothing is sent again." },
  },
});

/** On every action: a program that got no answer calls again without doing it twice. */
const IDEMPOTENCY_KEY: Json = {
  name: "Idempotency-Key",
  in: "header",
  required: false,
  description:
    "A key of your own for this call, such as a UUID. Sent again within a day with the same key and input, it gives the first answer and does nothing twice.",
  schema: { type: "string", minLength: 1, maxLength: 255 },
};

/** The operations of the API, sorted by name so that two documents of one app are equal. */
function apiOperations(registry: Registry): OperationDefinition[] {
  const offered = registry.app.interfaces ?? DEFAULT_INTERFACES;
  return [...registry.operations.values()]
    .filter((d) => (d.options.interfaces ?? offered).includes("api"))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function draw(registry: Registry): OpenApiDocument {
  const operations = apiOperations(registry);
  const components = new Components();
  // Answers first: an entity keeps its name there, and an input that differs takes another.
  const results = new Map(
    operations.map(({ name, options: { output } }) => [
      name,
      output && {
        schema: components.add(`${pascal(name)}Result`, output, "output"),
        always: !mayBeNothing(output),
      },
    ]),
  );
  const paths: OpenApiDocument["paths"] = {};
  for (const { name, options, effect } of operations) {
    const input = components.add(`${pascal(name)}Input`, options.input, "input");
    const result = results.get(name);
    const typeName = pascal(name);
    paths[`/api/${name}`] = {
      post: {
        operationId: typeName.charAt(0).toLowerCase() + typeName.slice(1),
        summary: options.description,
        tags: [name.split(".", 1)[0]],
        "x-stackforge-access": options.access,
        ...(effect === "write" ? { parameters: [IDEMPOTENCY_KEY] } : {}),
        requestBody: { required: true, ...jsonBody(input) },
        responses: {
          200: {
            description: "Done.",
            ...jsonBody(answerOf(result?.schema, result?.always ?? false)),
          },
          ...Object.fromEntries(
            Object.keys(REFUSALS).map((status) => [status, refTo("responses", `Error${status}`)]),
          ),
        },
      },
    };
  }
  const webhooks: NonNullable<OpenApiDocument["webhooks"]> = {};
  for (const [name, event] of [...registry.events].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!event.webhook) continue;
    const payload = components.add(`${pascal(name)}Event`, event.payload, "output");
    webhooks[name] = { post: sentOf(definitionOf(event)!, payload) };
  }
  const { app } = registry;
  return {
    openapi: "3.1.1",
    info: {
      title: app.name,
      // The code does not know the version it is installed as.
      version: "0.0.0",
      ...((app.description ?? app.summary) ? { description: app.description ?? app.summary } : {}),
    },
    servers: [{ url: "/" }],
    security: [{ machineKey: [] }],
    tags: [...new Set(operations.map((d) => d.name.split(".", 1)[0]!))].map((name) => ({ name })),
    paths,
    ...(Object.keys(webhooks).length === 0 ? {} : { webhooks }),
    components: {
      schemas: { ...components.schemas, Error: ERROR },
      responses: Object.fromEntries(
        Object.entries(REFUSALS).map(([status, description]) => [
          `Error${status}`,
          {
            description,
            ...(status === "429"
              ? { headers: { "Retry-After": { schema: { type: "integer" } } } }
              : {}),
            ...jsonBody(refTo("schemas", "Error")),
          },
        ]),
      ),
      securitySchemes: {
        machineKey: {
          type: "http",
          scheme: "bearer",
          description: "The key of a machine: `stackforge machines create <name> <app>=<levels>`.",
        },
      },
    },
  };
}

const drawn = new WeakMap<Registry, OpenApiDocument>();

/**
 * The document for a caller who has `levels`: the calls they may make, and the schemas these use.
 * Names do not depend on the caller, so that two keys of one app give clients that agree.
 */
export function openApiFor(registry: Registry, levels: readonly string[]): OpenApiDocument {
  let whole = drawn.get(registry);
  if (whole === undefined) {
    whole = draw(registry);
    drawn.set(registry, whole);
  }
  const allowed = apiOperations(registry).filter(
    ({ options }) => options.audience === "public" || levels.includes(options.access),
  );
  const modules = new Set(allowed.map((d) => d.name.split(".", 1)[0]));
  const paths = Object.fromEntries(
    allowed.map(({ name }) => [`/api/${name}`, whole.paths[`/api/${name}`]!]),
  );
  const { schemas } = whole.components;
  const prefix = refTo("schemas", "").$ref;
  const used = new Set<string>(["Error"]);
  const follow = (value: unknown): void => {
    for (const ref of refsIn(value)) {
      const name = ref.slice(prefix.length);
      if (!ref.startsWith(prefix) || used.has(name)) continue;
      used.add(name);
      follow(schemas[name]);
    }
  };
  follow(paths);
  follow(whole.webhooks);
  return {
    ...whole,
    tags: whole.tags.filter(({ name }) => modules.has(name)),
    paths,
    components: {
      ...whole.components,
      schemas: Object.fromEntries(Object.entries(schemas).filter(([name]) => used.has(name))),
    },
  };
}
