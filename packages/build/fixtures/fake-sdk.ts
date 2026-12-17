// A stand-in for @stackforge/sdk in the build worker's tests: the same definition symbol and
// shape (`{ kind, name, module?, options, schemas }`), nothing else.
const DEFINITION = Symbol.for("stackforge.definition");

type Options = Record<string, unknown>;

function define(
  kind: string,
  name: string,
  options: Options,
  schemas: Options,
  extra: Options = {},
) {
  return { ...extra, [DEFINITION]: { kind, name, options, schemas } };
}

function split(options: Options, fields: string[]) {
  const literal: Options = {};
  const schemas: Options = {};
  for (const [key, value] of Object.entries(options)) {
    if (fields.includes(key)) schemas[key] = value;
    else literal[key] = value;
  }
  return { literal, schemas };
}

export const app = (options: Options) => define("app", String(options["id"]), options, {});

export const module = (options: Options) => define("module", String(options["name"]), options, {});

export const entity = (name: string, schema: unknown, methods: Options = {}) =>
  define("entity", name, {}, { schema }, { ...methods, schema });

export const table = (name: string, options: Options) => {
  const { literal, schemas } = split(options, ["row"]);
  return define("table", name, literal, schemas);
};

export const event = (options: Options) => {
  const { literal, schemas } = split(options, ["payload"]);
  return define("event", String(options["name"]), literal, schemas);
};

export const action = (options: Options, run: unknown) => {
  const { literal, schemas } = split(options, ["input", "output"]);
  return define("action", String(options["name"]), literal, schemas, { run });
};

export const query = (options: Options, run: unknown) => {
  const { literal, schemas } = split(options, ["input", "output"]);
  return define("query", String(options["name"]), literal, schemas, { run });
};

export { z } from "zod";

export const bridge = (options: Options) => define("bridge", "bridge", options, {});
