import {
  MANIFEST_FORMAT,
  ManifestShapeSchema,
  bridgeEventHash,
  bridgeName,
  bridgeOperationHash,
  providedHash,
  manifestIssues,
  guestTargets,
  openTargets,
  type Manifest,
} from "@stackforge/contracts/manifest";
import type { Diagnostic } from "@stackforge/contracts/worker";

import { isRecord, keyOf, type FoundDefinition } from "./definitions.ts";

/**
 * Writes manifest.json (C2, manifest 4). D4 hybrid: the Static Analyser reads the structure
 * without running the app and hands it over in `skeleton.manifest`; the worker adds the one
 * executed part, `schemas`. When the skeleton has no manifest (an older analyser, a test), the
 * structure is rebuilt from the options the definitions ran with: the same literals.
 */
export interface ManifestInput {
  /** `skeleton.manifest`: manifest 4 without `schemas`, defaults resolved. */
  staticPart: Record<string, unknown> | undefined;
  definitions: readonly FoundDefinition[];
  schemas: Record<string, Record<string, unknown>>;
  /** Schema ids of each definition by field, from `schemaEntries`. */
  refs: Map<string, Record<string, string>>;
  /** The project's package.json version, when the app does not say. */
  version: string;
}

export async function buildManifest(
  input: ManifestInput,
): Promise<{ manifest: Manifest | null; diagnostics: Diagnostic[] }> {
  const diagnostics: Diagnostic[] = [];
  const base = input.staticPart
    ? structuredClone(input.staticPart)
    : await fromDefinitions(input, diagnostics);
  await fillBridgeHashes(base, input.schemas);
  await fillConsumes(base, input, diagnostics);
  const app = isRecord(base["app"]) ? base["app"] : {};
  if (typeof app["version"] !== "string") app["version"] = input.version;
  const candidate = { ...base, app, schemas: input.schemas };

  const shape = ManifestShapeSchema.safeParse(candidate);
  if (!shape.success) {
    for (const issue of shape.error.issues.slice(0, 20)) {
      diagnostics.push({
        code: "SF2001",
        severity: "error",
        message: `manifest.json, at \`${issue.path.join(".") || "(root)"}\`: ${issue.message}`,
      });
    }
    return { manifest: null, diagnostics };
  }
  const issues = manifestIssues(shape.data);
  for (const issue of issues) {
    const unknownSchema = issue.message.startsWith("Schema ");
    diagnostics.push({
      code: unknownSchema ? "SF3004" : "SF2002",
      severity: "error",
      message: `manifest.json, at \`${issue.path.join(".")}\`: ${issue.message}`,
    });
  }
  return { manifest: issues.length === 0 ? shape.data : null, diagnostics };
}

/** Who may come in, said only when it is not the members alone. */
const openness = ({ audience, asApp }: Record<string, unknown>) => ({
  audience: audience === "members" ? undefined : audience,
  asApp,
});

/** The structure of the manifest, from the options of the executed definitions. */
async function fromDefinitions(
  input: ManifestInput,
  diagnostics: Diagnostic[],
): Promise<Record<string, unknown>> {
  const defs = input.definitions;
  const appDef = defs.find((d) => d.kind === "app");
  const o = appDef?.options ?? {};
  const interfaces = strings(o["interfaces"], ["web", "api"]);
  const refsOf = (def: FoundDefinition) => input.refs.get(keyOf(def)) ?? {};
  const named = <T>(kind: string, make: (def: FoundDefinition) => T, key = shortName) =>
    Object.fromEntries(defs.filter((d) => d.kind === kind).map((d) => [key(d), make(d)]));

  /** A section that is only in the manifest of an app that has some: `settings`, `flags`. */
  const declared = (
    section: string,
    make: (def: FoundDefinition) => Record<string, unknown>,
  ): Record<string, unknown> => {
    const all = named(
      section.slice(0, -1),
      (d) => optional(make(d)),
      (d) => d.name,
    );
    return Object.keys(all).length > 0 ? { [section]: all } : {};
  };

  const modules: Record<string, unknown> = {};
  for (const name of strings(o["modules"], [])) modules[name] = {};
  for (const def of defs.filter((d) => d.kind === "module")) {
    modules[def.name] = optional({ description: text(def.options["description"]) });
  }

  const actions: Record<string, unknown> = {};
  const emitted = new Set<string>();
  for (const def of defs.filter((d) => d.kind === "action" || d.kind === "query")) {
    const refs = refsOf(def);
    const emits = strings(def.options["emits"], []);
    for (const event of emits) emitted.add(event);
    actions[def.name] = optional({
      module: def.module,
      description: text(def.options["description"]) ?? def.name,
      effect: def.kind === "query" ? "read" : "write",
      access: text(def.options["access"]) ?? (def.kind === "query" ? "read" : "write"),
      ...openness(def.options),
      input: refs["input"],
      output: refs["output"],
      confirm: def.options["confirm"] === true,
      interfaces: strings(def.options["interfaces"], interfaces),
      cliArgs: strings(def.options["cliArgs"], []),
      rateLimit: isRecord(def.options["rateLimit"]) ? def.options["rateLimit"] : undefined,
      emits,
    });
  }

  const eventEmits: Record<string, unknown> = {};
  for (const def of defs.filter((d) => d.kind === "event")) {
    eventEmits[def.name] = optional({
      payload: refsOf(def)["payload"],
      description: text(def.options["description"]),
      webhook: def.options["webhook"] === true ? true : undefined,
    });
  }
  for (const event of [...emitted].sort()) {
    if (event in eventEmits) continue;
    const id = `${event}.payload`;
    input.schemas[id] ??= { $schema: "https://json-schema.org/draft/2020-12/schema" };
    eventEmits[event] = { payload: id };
    diagnostics.push({
      code: "SF3007",
      severity: "warning",
      message: `The event \`${event}\` is emitted but has no \`event()\` declaration: its payload is written as any value.`,
    });
  }

  const bridges = { provides: {} as Record<string, unknown>, consumes: {} };
  for (const def of defs.filter((d) => d.kind === "bridge")) {
    const major = typeof def.options["major"] === "number" ? def.options["major"] : 1;
    const provides = isRecord(def.options["provides"]) ? def.options["provides"] : {};
    for (const [name, op] of Object.entries(provides)) {
      if (!isRecord(op)) continue;
      bridges.provides[bridgeName(name)] = optional({
        action: text(op["action"]),
        event: text(op["event"]),
        version: text(op["version"]) ?? `${major}.0.0`,
        description: text(op["description"]),
        unattended: op["unattended"] === true ? true : undefined,
      });
    }
  }

  const tables = named("table", (d) =>
    optional({
      module: d.module,
      description: text(d.options["description"]),
      row: refsOf(d)["row"],
      outside: d.options["outside"],
    }),
  );
  const schedules = named(
    "schedule",
    (d) => optional({ why: text(d.options["description"]) }),
    (d) => d.name,
  );
  const workflows = named(
    "workflow",
    (d) => optional({ why: text(d.options["description"]) }),
    (d) => d.name,
  );

  const computes = named(
    "compute",
    ({ options }) =>
      optional({
        description: text(options["description"]),
        tools: options["tools"],
        script: `worker/${String(options["script"])}`,
        size: text(options["size"]) ?? "small",
        timeoutSeconds: secondsOf(options["timeout"] ?? "10m"),
        outputs: strings(options["outputs"], []),
      }),
    (d) => d.name,
  );

  // An importer or an exporter is an action, and the workflow behind it.
  const transfers = defs.filter(
    (d) => d.kind === "action" && text(d.options["work"]) !== undefined,
  );
  for (const { options } of transfers)
    workflows[String(options["work"])] = optional({ why: text(options["description"]) });
  // A shared text is an action, and the channel its changes are told on.
  const channels = Object.fromEntries(
    defs
      .filter((d) => d.kind === "action" && text(d.options["sharedText"]) !== undefined)
      .map(({ name, options: { access, sharedText } }) => [
        String(sharedText),
        { access, send: access, presence: true, authorize: name },
      ]),
  );
  const ownResources = isRecord(o["resources"]) ? o["resources"] : {};

  const pages = named("page", (d) =>
    optional({
      module: d.module,
      title: text(d.options["title"]) ?? d.name,
      path: text(d.options["path"]) ?? "/",
      access: text(d.options["access"]) ?? "read",
      ...openness(d.options),
      embed: d.options["embed"] === true ? true : undefined,
      params: refsOf(d)["params"],
    }),
  );
  const routes = named(
    "route",
    (d) =>
      optional({
        module: d.module,
        description: text(d.options["description"]) ?? d.name,
        method: d.options["method"],
        path: d.options["path"],
        access: text(d.options["access"]) ?? "read",
        ...openness(d.options),
        input: refsOf(d)["input"],
        rateLimit: d.options["rateLimit"],
      }),
    (d) => d.name,
  );
  const permissions = isRecord(o["permissions"]) ? { ...o["permissions"] } : {};
  // The app says why, the build lists what: the admin reads both.
  for (const [name, targetsOf] of [
    ["public.expose", openTargets],
    ["guests.sign-in", guestTargets],
  ] as const) {
    const asked = permissions[name];
    if (isRecord(asked))
      permissions[name] = {
        ...asked,
        targets: targetsOf({ actions, routes, pages, tables } as never),
      };
  }

  return {
    format: MANIFEST_FORMAT,
    app: optional({
      id: o["id"],
      version: text(o["version"]),
      name: text(o["name"]) ?? String(o["id"] ?? "app"),
      summary: text(o["summary"]),
      description: text(o["description"]),
      icon: text(o["icon"]),
    }),
    interfaces: {
      web: interfaces.includes("web"),
      api: interfaces.includes("api"),
      mcp: interfaces.includes("mcp"),
      cli: interfaces.includes("cli"),
    },
    modules,
    access: accessOf(o["access"]),
    actions,
    pages,
    ...(Object.keys(routes).length > 0 ? { routes } : {}),
    views: named("view", (d) =>
      optional({
        module: d.module,
        kind: d.options["kind"] === "panel" ? "panel" : "card",
        title: text(d.options["title"]) ?? d.name,
        description: text(d.options["description"]) ?? d.name,
        access: text(d.options["access"]) ?? "read",
        params: refsOf(d)["params"],
      }),
    ),
    tables,
    jobs: named(
      "job",
      (d) =>
        optional({
          module: d.module,
          cron: d.options["cron"],
          timezone: text(d.options["timezone"]) ?? "UTC",
          description: text(d.options["description"]),
        }),
      (d) => d.name,
    ),
    webhooks: named(
      "webhook",
      (d) =>
        optional({
          module: d.module,
          description: text(d.options["description"]),
          provider: d.options["provider"],
          secret: d.options["secret"],
          events: d.options["events"],
          signature: d.options["signature"],
        }),
      (d) => d.name,
    ),
    mail: named(
      "mail",
      (d) =>
        optional({
          module: d.module,
          description: text(d.options["description"]),
          on: d.options["on"],
          status: d.options["status"],
          tag: d.options["tag"],
          address: d.options["address"],
          from: d.options["from"],
          domains: d.options["domains"],
          unverified: d.options["unverified"],
          auto_replies: d.options["autoReplies"],
          max_bytes: d.options["maxBytes"],
        }),
      (d) => d.name,
    ),
    events: {
      emits: eventEmits,
      handlers: named(
        "handler",
        (d) =>
          optional({
            module: d.module,
            event: d.options["event"],
            mode: d.options["mode"] === "sync" ? "sync" : "queue",
          }),
        (d) => d.name,
      ),
    },
    messages: named(
      "message",
      (d) =>
        optional({
          description: text(d.options["description"]),
          channels: strings(d.options["channels"], ["in-app"]),
          payload: refsOf(d)["payload"],
        }),
      (d) => d.name,
    ),
    resources: {
      ...(Object.keys(tables).length > 0 ? { database: {} } : {}),
      schedules,
      ...(Object.keys(workflows).length > 0 ? { workflows } : {}),
      // What a shared text does once saved waits in the queue.
      ...(Object.keys(channels).length > 0 ? { queue: {} } : {}),
      ...(Object.keys(computes).length > 0 ? { computes } : {}),
      ...(transfers.length > 0 ? { blob: withTransfers(ownResources["blob"]) } : {}),
      secrets: recordOf(o["secrets"]),
      personSecrets: isRecord(o["personSecrets"]) ? o["personSecrets"] : {},
      realtime: { ...(isRecord(o["realtime"]) ? o["realtime"] : {}), ...channels },
    },
    permissions,
    connectors: isRecord(o["connectors"]) ? o["connectors"] : {},
    ...declared("settings", (d) => ({
      module: d.module,
      label: d.options["label"],
      description: text(d.options["description"]),
      scope: text(d.options["scope"]) ?? "instance",
      schema: refsOf(d)["schema"],
      required: d.options["required"] === true,
      was: text(d.options["was"]),
    })),
    ...declared("flags", (d) => ({
      module: d.module,
      description: d.options["description"],
      default: d.options["default"] === true,
      until: text(d.options["until"]),
      was: text(d.options["was"]),
    })),
    ...(isRecord(o["guests"]) ? { guests: o["guests"] } : {}),
    data: Array.isArray(o["data"]) ? o["data"] : [],
    bridges,
  };
}

/** The seconds of `30s`, `30m`, `2h`, or of a number of milliseconds. */
function secondsOf(duration: unknown): number {
  if (typeof duration === "number") return Math.ceil(duration / 1000);
  const [, count, unit] = /^([\d.]+)([smh])$/.exec(String(duration)) ?? [];
  return Math.ceil(Number(count) * { s: 1, m: 60, h: 3600 }[unit as "s" | "m" | "h"]);
}

/** Imports and exports go through the files of the app, which then takes their types. */
function withTransfers(blob: unknown): Record<string, unknown> {
  const own = isRecord(blob) ? blob : { maxSize: "100MB" };
  const types = ["text/csv", "application/json", "application/x-ndjson"];
  return { ...own, types: [...new Set([...strings(own["types"], []), ...types])] };
}

/** `access` as app.ts writes it (`levels: { approve: "label" }`, profiles with `levels`). */
function accessOf(value: unknown): Record<string, unknown> {
  const access = isRecord(value) ? value : {};
  const levels: Record<string, unknown> = {};
  for (const [name, level] of Object.entries(isRecord(access["levels"]) ? access["levels"] : {})) {
    levels[name] =
      typeof level === "string"
        ? { label: level }
        : optional({
            label: text(isRecord(level) ? level["label"] : undefined) ?? name,
            description: text(isRecord(level) ? level["description"] : undefined),
          });
  }
  const profiles: Record<string, unknown> = {};
  const given = isRecord(access["profiles"]) ? access["profiles"] : {};
  for (const [name, profile] of Object.entries(given)) {
    const p = isRecord(profile) ? profile : {};
    profiles[name] = {
      label: text(p["label"]) ?? name.charAt(0).toUpperCase() + name.slice(1),
      grants: strings(p["grants"] ?? p["levels"], ["read"]),
      default: p["default"] === true,
    };
  }
  return { levels, profiles };
}

/**
 * A page key, as the Static Analyser writes it: the name with dots as dashes (`deals.board`
 * becomes `deals-board`), since manifest keys are `^[a-z][a-z0-9-]*$`.
 */
const shortName = (def: FoundDefinition): string => bridgeName(def.name);

/** The hash of what the app publishes, from the executed schemas: the Static Analyser has none. */
async function fillBridgeHashes(
  manifest: Record<string, unknown>,
  schemas: Record<string, Record<string, unknown>>,
): Promise<void> {
  const bridges = isRecord(manifest["bridges"]) ? manifest["bridges"] : undefined;
  const provides = isRecord(bridges?.["provides"]) ? bridges["provides"] : {};
  const recordAt = (value: unknown) => (isRecord(value) ? value : {}) as never;
  const { actions, events } = manifest;
  const emits = recordAt(isRecord(events) ? events["emits"] : undefined);
  const own = { actions: recordAt(actions), events: { emits }, schemas };
  for (const op of Object.values(provides)) {
    if (!isRecord(op) || typeof op["hash"] === "string") continue;
    const hash = await providedHash(own, op as Parameters<typeof providedHash>[1]);
    if (hash !== undefined) op["hash"] = hash;
  }
}

/**
 * The operations and the events the app consumes, from its `consume()` declarations, and the
 * triggers of those events: the hash comes from the app's own copy of the contract, computed as the provider's build computes its own. The Static
 * Analyser leaves them out (it cannot know the hash); the executed definitions are the source.
 */
async function fillConsumes(
  manifest: Record<string, unknown>,
  input: ManifestInput,
  diagnostics: Diagnostic[],
): Promise<void> {
  const bridges = isRecord(manifest["bridges"]) ? manifest["bridges"] : {};
  const consumes: Record<string, unknown> = isRecord(bridges["consumes"])
    ? { ...bridges["consumes"] }
    : {};
  const seen = new Set<string>();
  for (const def of input.definitions.filter((d) => d.kind === "consume")) {
    const name = bridgeName(def.name);
    const refs = input.refs.get(keyOf(def)) ?? {};
    const app = text(def.options["app"]);
    const event = text(def.options["event"]);
    const operation = event ?? text(def.options["operation"]);
    const major = def.options["major"];
    if (app === undefined || operation === undefined || typeof major !== "number") {
      diagnostics.push({
        code: "SF2002",
        severity: "error",
        message: `consume() \`${def.name}\` needs app, major, and an operation or an event.`,
      });
      continue;
    }
    if (def.module !== "app") {
      diagnostics.push({
        code: "SF1003",
        severity: "error",
        message: `consume() \`${def.name}\` belongs in bridges/.`,
      });
    }
    if (seen.has(name)) {
      diagnostics.push({
        code: "SF1028",
        severity: "error",
        message: `consume() \`${name}\` is declared twice.`,
      });
    }
    seen.add(name);
    const schema = (field: string) => input.schemas[refs[field] ?? ""];
    consumes[name] = optional({
      app,
      operation: bridgeName(operation),
      major,
      hash:
        event === undefined
          ? await bridgeOperationHash(schema("input"), schema("output"), major)
          : await bridgeEventHash(schema("payload"), major),
      event: event === undefined ? undefined : true,
      unattended: def.options["unattended"] === true ? true : undefined,
    });
  }
  const handlers = Object.fromEntries(
    input.definitions
      .filter((d) => d.kind === "bridge_handler")
      .map((d) => [
        d.name,
        optional({
          module: d.module,
          description: text(d.options["description"]),
          on: bridgeName(text(d.options["on"]) ?? ""),
        }),
      ]),
  );
  manifest["bridges"] = {
    provides: {},
    ...bridges,
    consumes,
    ...(Object.keys(handlers).length > 0 ? { handlers } : {}),
  };
}

function recordOf(value: unknown): Record<string, unknown> {
  if (Array.isArray(value)) return Object.fromEntries(value.map((name) => [String(name), {}]));
  return isRecord(value) ? value : {};
}

function strings(value: unknown, fallback: string[]): string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string") ? value : fallback;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Drops the keys whose value is undefined: the manifest is read strictly. */
function optional(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([, v]) => v !== undefined));
}
