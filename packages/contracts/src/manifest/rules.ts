import type { z } from "zod";

import { canonicalJson } from "../canonical.ts";
import { permissionLevel, permissionNeedsTargets } from "./permissions.ts";
import { compareRoutePaths, routePathsMeet } from "./route-path.ts";
import {
  BUILT_IN_ACCESS_LEVELS,
  type Manifest,
  type MessageSchema,
  RESERVED_PAGE_PATHS,
} from "./schema.ts";

// Rules across fields of a manifest, which JSON Schema cannot say. The TypeScript side applies
// them (build, runtime, Forgeron Cloud); a manifest that passes the JSON Schema but breaks one of
// these is still refused.

/**
 * What a manifest opens to anyone, as the targets of `public.expose`: the names of its actions
 * and routes, the paths of its pages (and `embed:<path>` for those another site may show), and what a visitor's code reaches in a table (`posts:add`,
 * `posts.title`, `posts?<filter>`). The admin approves this list, and a version that opens
 * something else asks again, as any permission that changes.
 */
export function openTargets(manifest: Openable): string[] {
  const targets = [
    ...openTo("public", manifest),
    ...Object.entries(manifest.tables).flatMap(([name, { outside }]) => [
      ...(outside?.public?.insert === true ? [`${name}:add`] : []),
      ...(outside?.public?.read === undefined
        ? []
        : [`${name}?${canonicalJson(outside.public.read)}`]),
      ...(outside?.public?.columns ?? []).map((column) => `${name}.${column}`),
    ]),
  ];
  return [...new Set(targets)].sort();
}

/**
 * What it opens to the guests of the app, as the targets of `guests.sign-in`: as above, and the
 * tables where they have rows of their own (`orders:own`).
 */
export function guestTargets(manifest: Openable): string[] {
  const owned = Object.entries(manifest.tables).flatMap(([name, { outside }]) =>
    outside?.guests === undefined ? [] : [`${name}:own`],
  );
  return [...new Set([...openTo("guests", manifest), ...owned])].sort();
}

type Openable = Pick<Manifest, "actions" | "routes" | "pages" | "tables">;

function openTo(audience: "public" | "guests", manifest: Openable): string[] {
  const { actions, routes = {}, pages } = manifest;
  const open = (all: Record<string, { audience?: string | undefined }>) =>
    Object.entries(all).flatMap(([name, it]) => (it.audience === audience ? [name] : []));
  const paths = open(pages).flatMap((name) => {
    const { path, embed } = pages[name]!;
    return embed === true ? [path, `embed:${path}`] : [path];
  });
  return [...open(actions), ...open(routes), ...paths];
}

type Issue = { path: (string | number)[]; message: string };

const CHANNEL_PERMISSION: Record<z.infer<typeof MessageSchema>["channels"][number], string> = {
  "in-app": "notifications.in-app",
  push: "notifications.push",
  email: "email.send",
  sms: "sms.send",
  chat: "chat.send",
};

/** Every rule, as a list of issues; empty when the manifest holds together. */
export function manifestIssues(manifest: Manifest): Issue[] {
  const issues: Issue[] = [];
  const add = (path: (string | number)[], message: string): void => {
    issues.push({ path, message });
  };

  const schemaIds = new Set(Object.keys(manifest.schemas));
  const ref = (path: (string | number)[], id: string | undefined): void => {
    if (id !== undefined && !schemaIds.has(id)) add(path, `Schema "${id}" is not in schemas.`);
  };

  const levels = new Set<string>([
    ...BUILT_IN_ACCESS_LEVELS,
    ...Object.keys(manifest.access.levels),
  ]);
  const level = (path: (string | number)[], name: string | undefined): void => {
    if (name !== undefined && !levels.has(name)) {
      add(path, `Access level "${name}" is neither built in nor declared in access.levels.`);
    }
  };

  const modules = new Set(Object.keys(manifest.modules));
  const module = (path: (string | number)[], name: string): void => {
    if (!modules.has(name)) add(path, `Module "${name}" is not declared in modules.`);
  };

  for (const name of Object.keys(manifest.access.levels)) {
    if ((BUILT_IN_ACCESS_LEVELS as readonly string[]).includes(name)) {
      add(["access", "levels", name], `"${name}" is a built-in level and cannot be redeclared.`);
    }
  }
  const defaults = Object.entries(manifest.access.profiles).filter(([, p]) => p.default);
  if (defaults.length > 1) {
    add(
      ["access", "profiles"],
      `Only one profile may be the default: ${defaults.map(([n]) => n).join(", ")}.`,
    );
  }
  for (const [name, profile] of Object.entries(manifest.access.profiles)) {
    profile.grants.forEach((grant, i) => level(["access", "profiles", name, "grants", i], grant));
  }

  const enabled = new Set(
    Object.entries(manifest.interfaces)
      .filter(([, on]) => on)
      .map(([k]) => k),
  );
  const emitted = new Set(Object.keys(manifest.events.emits));
  const seen = new Map<string, string>();
  for (const [name, action] of Object.entries(manifest.actions)) {
    const path = ["actions", name];
    const first = seen.get(name.toLowerCase());
    if (first !== undefined)
      add(path, `Action "${name}" duplicates "${first}": names are compared without case.`);
    else seen.set(name.toLowerCase(), name);
    if (!name.startsWith(`${action.module}.`)) {
      add([...path, "module"], `Action "${name}" must start with its module "${action.module}.".`);
    }
    module([...path, "module"], action.module);
    level([...path, "access"], action.access);
    ref([...path, "input"], action.input);
    ref([...path, "output"], action.output);
    action.interfaces.forEach((i, n) => {
      if (!enabled.has(i))
        add([...path, "interfaces", n], `Interface "${i}" is turned off in interfaces.`);
    });
    action.emits.forEach((e, n) => {
      if (!emitted.has(e)) add([...path, "emits", n], `Event "${e}" is not in events.emits.`);
    });
  }
  if (manifest.interfaces.mcp && !("mcp.expose" in manifest.permissions)) {
    add(["interfaces", "mcp"], `Offering MCP needs the permission "mcp.expose".`);
  }

  const reserved = (path: string) =>
    RESERVED_PAGE_PATHS.some((r) => path === r || path.startsWith(`${r}/`));
  const paths = new Map<string, string>();
  for (const [name, page] of Object.entries(manifest.pages)) {
    const path = ["pages", name];
    module([...path, "module"], page.module);
    level([...path, "access"], page.access);
    ref([...path, "params"], page.params);
    if (reserved(page.path)) {
      add([...path, "path"], `Page "${name}" uses the reserved path "${page.path}".`);
    }
    const first = paths.get(page.path);
    if (first !== undefined)
      add([...path, "path"], `Page "${name}" uses "${page.path}", already used by "${first}".`);
    else paths.set(page.path, name);
  }

  const routes = Object.entries(manifest.routes ?? {});
  for (const [i, [name, route]] of routes.entries()) {
    const path = ["routes", name];
    if (!name.startsWith(`${route.module}.`))
      add([...path, "module"], `Route "${name}" must start with its module "${route.module}.".`);
    module([...path, "module"], route.module);
    level([...path, "access"], route.access);
    ref([...path, "input"], route.input);
    if (name in manifest.actions)
      add(path, `"${name}" is already the name of an action or a query.`);
    if (reserved(route.path))
      add([...path, "path"], `Route "${name}" uses the reserved path "${route.path}".`);
    for (const [other, { method, path: taken }] of routes.slice(0, i)) {
      const same = compareRoutePaths(taken, route.path) === 0 && routePathsMeet(taken, route.path);
      if (method === route.method && same)
        add([...path, "path"], `Route "${name}" and route "${other}" answer the same addresses.`);
    }
    if (route.method !== "GET") continue;
    // `/deals/export` may stand beside the page `/deals/:id`; the other way hides the page.
    for (const [page, { path: taken }] of Object.entries(manifest.pages))
      if (routePathsMeet(taken, route.path) && compareRoutePaths(route.path, taken) >= 0)
        add(
          [...path, "path"],
          `Route "${name}" ("${route.path}") hides the page "${page}" ("${taken}"): change one of the paths.`,
        );
  }

  const open = [
    ...Object.entries(manifest.actions).map(([name, a]) => ["actions", name, a] as const),
    ...routes.map(([name, r]) => ["routes", name, r] as const),
    ...Object.entries(manifest.pages).map(([name, p]) => ["pages", name, p] as const),
  ];
  for (const [permission, targetsOf] of [
    ["public.expose", openTargets],
    ["guests.sign-in", guestTargets],
  ] as const) {
    const asked = manifest.permissions[permission];
    if (asked === undefined) continue;
    const targets = targetsOf(manifest);
    if (canonicalJson(asked.targets ?? []) !== canonicalJson(targets))
      add(
        ["permissions", permission, "targets"],
        `"${permission}" lists what the app opens, no more and no less: ${targets.join(", ")}.`,
      );
  }
  if ((manifest.guests === undefined) !== !("guests.sign-in" in manifest.permissions))
    add(["guests"], `"guests" goes with the permission "guests.sign-in", never one alone.`);
  for (const [kind, name, it] of open) {
    const path = [kind, name];
    if (it.audience === undefined) {
      if ("asApp" in it && it.asApp !== undefined)
        add([...path, "asApp"], `"${name}" is for members: "asApp" goes with an "audience".`);
      if ("embed" in it && it.embed !== undefined)
        add([...path, "embed"], `"${name}" is for members: "embed" goes with an "audience".`);
      continue;
    }
    const [whom, permission] =
      it.audience === "public" ? ["anyone", "public.expose"] : ["guests", "guests.sign-in"];
    if (!(permission in manifest.permissions))
      add(
        [...path, "audience"],
        `Opening "${name}" to ${whom} needs the permission "${permission}".`,
      );
    if (
      it.audience === "public" &&
      kind !== "pages" &&
      !("rateLimit" in it && it.rateLimit !== undefined)
    )
      add([...path, "rateLimit"], `"${name}" is open to anyone: give it a "rateLimit".`);
  }

  for (const [name, view] of Object.entries(manifest.views)) {
    const path = ["views", name];
    module([...path, "module"], view.module);
    level([...path, "access"], view.access);
    ref([...path, "params"], view.params);
  }

  for (const [name, table] of Object.entries(manifest.tables)) {
    if (table.outside?.guests !== undefined && manifest.guests === undefined)
      add(["tables", name, "outside"], `"${name}" has rows of guests, and the app has none.`);
    module(["tables", name, "module"], table.module);
    ref(["tables", name, "row"], table.row);
    const open = table.outside?.public;
    if (open !== undefined && (open.read === undefined) !== (open.columns === undefined))
      add(
        ["tables", name, "outside"],
        `"read" and "columns" go together: which rows, which fields.`,
      );
  }
  for (const [name, job] of Object.entries(manifest.jobs))
    module(["jobs", name, "module"], job.module);
  const background =
    Object.keys(manifest.jobs).length +
    Object.keys(manifest.resources.schedules).length +
    Object.keys(manifest.resources.workflows ?? {}).length;
  if (background > 0 && !("jobs.background" in manifest.permissions)) {
    add(["jobs"], `Jobs, schedules and workflows need the permission "jobs.background".`);
  }
  if (manifest.resources.computes !== undefined && !("compute.run" in manifest.permissions))
    add(["resources", "computes"], `Computes need the permission "compute.run".`);

  for (const [name, webhook] of Object.entries(manifest.webhooks)) {
    const path = ["webhooks", name];
    module([...path, "module"], webhook.module);
    if (!(webhook.secret in manifest.resources.secrets))
      add([...path, "secret"], `The secret "${webhook.secret}" is not one the app declares.`);
    if ((webhook.provider === "hmac") !== (webhook.signature !== undefined))
      add([...path, "signature"], `"signature" goes with the provider "hmac", and it alone.`);
  }
  if (Object.keys(manifest.webhooks).length > 0 && !("webhooks.receive" in manifest.permissions))
    add(["webhooks"], `Webhooks need the permission "webhooks.receive".`);

  for (const [name, mail] of Object.entries(manifest.mail))
    module(["mail", name, "module"], mail.module);
  const received = new Set<string>();
  for (const [name, mail] of Object.entries(manifest.mail)) {
    if (mail.on === "status") continue;
    if (received.has(mail.address))
      add(["mail", name, "address"], `Two triggers receive the mails of "${mail.address}".`);
    received.add(mail.address);
  }
  if (received.size > 0 && !("email.receive" in manifest.permissions))
    add(["mail"], `To receive mails, an app needs the permission "email.receive".`);
  if (received.size < Object.keys(manifest.mail).length && !("email.send" in manifest.permissions))
    add(["mail"], `To follow its mails, an app needs the permission "email.send".`);

  for (const [name, event] of Object.entries(manifest.events.emits)) {
    ref(["events", "emits", name, "payload"], event.payload);
  }
  for (const [name, handler] of Object.entries(manifest.events.handlers)) {
    const path = ["events", "handlers", name];
    module([...path, "module"], handler.module);
    if (!emitted.has(handler.event))
      add([...path, "event"], `Event "${handler.event}" is not in events.emits.`);
  }

  for (const [name, message] of Object.entries(manifest.messages)) {
    ref(["messages", name, "payload"], message.payload);
    if (message.channels.includes("push") && !message.channels.includes("in-app"))
      add(["messages", name, "channels"], "The push channel needs the in-app channel beside it.");
    message.channels.forEach((channel, i) => {
      const needed = CHANNEL_PERMISSION[channel];
      if (!(needed in manifest.permissions)) {
        add(
          ["messages", name, "channels", i],
          `The ${channel} channel needs the permission "${needed}".`,
        );
      }
    });
  }

  // One name, one thing: an admin, the command line and the store name both by it alone.
  const [settings, flags] = [manifest.settings ?? {}, manifest.flags ?? {}];
  const now = new Set([...Object.keys(settings), ...Object.keys(flags)]);
  const before = new Set<string>();
  for (const [kind, declared] of [
    ["settings", settings],
    ["flags", flags],
  ] as const)
    for (const [name, { module: owner, was }] of Object.entries(declared)) {
      module([kind, name, "module"], owner);
      if (was === undefined) continue;
      if (now.has(was) || before.has(was))
        add([kind, name, "was"], `"${was}" is still the name of another setting or flag.`);
      before.add(was);
    }
  for (const [name, { schema }] of Object.entries(settings)) {
    ref(["settings", name, "schema"], schema);
    if (name in flags) add(["flags", name], `"${name}" is both a setting and a flag.`);
  }

  for (const [name, channel] of Object.entries(manifest.resources.realtime)) {
    const path = ["resources", "realtime", name];
    level([...path, "access"], channel.access);
    level([...path, "send"], channel.send);
    if (channel.authorize !== undefined && !(channel.authorize in manifest.actions)) {
      add([...path, "authorize"], `Action "${channel.authorize}" is not an action of the app.`);
    }
  }

  for (const [id, request] of Object.entries(manifest.permissions)) {
    const path = ["permissions", id];
    const expected = permissionLevel(id);
    if (expected === undefined) {
      add(path, `Unknown permission "${id}".`);
      continue;
    }
    if (request.level !== expected) {
      add([...path, "level"], `"${id}" is ${expected}, not ${request.level}.`);
    }
    if (expected !== "standard" && request.why === undefined) {
      add([...path, "why"], `"${id}" is ${expected}: say why, the admin reads it.`);
    }
    const wantsTargets = permissionNeedsTargets(id);
    if (wantsTargets && (request.targets === undefined || request.targets.length === 0)) {
      add([...path, "targets"], `"${id}" needs targets: the hosts or paths it reaches.`);
    }
    if (!wantsTargets && request.targets !== undefined) {
      add([...path, "targets"], `"${id}" takes no targets.`);
    }
  }
  if (Object.keys(manifest.connectors).length > 0 && !("connectors.use" in manifest.permissions)) {
    add(["connectors"], `Connectors need the permission "connectors.use".`);
  }

  for (const [name, connector] of Object.entries(manifest.connectors)) {
    const database = connector.type === "postgres" || connector.type === "mysql";
    if (connector.write !== undefined && !database)
      add(["connectors", name, "write"], `Only a database takes "write".`);
    if (connector.type !== "http" && !database) {
      // Some OAuth 2.0 services give the same rights to every client, and have no scopes.
      if (connector.type !== "oauth2" && connector.scopes.length === 0)
        add(["connectors", name, "scopes"], `"${connector.type}" needs scopes.`);
      continue;
    }
    if (connector.scopes.length > 0)
      add(
        ["connectors", name, "scopes"],
        `A connector of type "${connector.type}" takes no scopes.`,
      );
    if (connector.mode !== "application")
      add(
        ["connectors", name, "mode"],
        `A connector of type "${connector.type}" is set once, by an admin.`,
      );
  }

  const dataSeen = new Set<string>();
  manifest.data.forEach((entry, i) => {
    const key = `${entry.domain}:${entry.mode}`;
    if (dataSeen.has(key))
      add(["data", i], `"${entry.domain}" is asked twice in ${entry.mode} mode.`);
    dataSeen.add(key);
  });

  for (const [name, op] of Object.entries(manifest.bridges.provides)) {
    const path = ["bridges", "provides", name];
    if ((op.action === undefined) === (op.event === undefined))
      add(path, `A bridge publishes an action or an event: one of the two.`);
    if (op.action !== undefined && !(op.action in manifest.actions))
      add([...path, "action"], `Action "${op.action}" is not an action of the app.`);
    if (op.event !== undefined && !emitted.has(op.event))
      add([...path, "event"], `Event "${op.event}" is not in events.emits.`);
    if (op.event !== undefined && op.unattended)
      add([...path, "unattended"], `An event is not called: only an action is unattended.`);
  }
  if (
    Object.keys(manifest.bridges.consumes).length > 0 &&
    !("bridges.consume" in manifest.permissions)
  ) {
    add(["bridges", "consumes"], `Consuming a bridge needs the permission "bridges.consume".`);
  }
  for (const [name, consumed] of Object.entries(manifest.bridges.consumes)) {
    const path = ["bridges", "consumes", name];
    if (consumed.app === manifest.app.id)
      add([...path, "app"], `An app does not consume its own bridge.`);
    if (!consumed.unattended) continue;
    if (consumed.event)
      add([...path, "unattended"], `An event is not called: only an operation is unattended.`);
    if (!("bridges.unattended" in manifest.permissions))
      add(
        [...path, "unattended"],
        `Calling another app with nobody behind it needs the permission "bridges.unattended".`,
      );
  }
  for (const [name, handler] of Object.entries(manifest.bridges.handlers ?? {})) {
    const path = ["bridges", "handlers", name];
    module([...path, "module"], handler.module);
    if (manifest.bridges.consumes[handler.on]?.event !== true)
      add([...path, "on"], `"${handler.on}" is not an event of bridges.consumes.`);
  }

  return issues;
}

/** The rules as a Zod refinement, for `ManifestSchema`. */
export function checkManifest(manifest: Manifest, ctx: z.RefinementCtx): void {
  for (const issue of manifestIssues(manifest)) {
    ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
  }
}
