import type { z } from "zod";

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

type Issue = { path: (string | number)[]; message: string };

const CHANNEL_PERMISSION: Record<z.infer<typeof MessageSchema>["channels"][number], string> = {
  "in-app": "notifications.in-app",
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

  for (const [name, view] of Object.entries(manifest.views)) {
    const path = ["views", name];
    module([...path, "module"], view.module);
    level([...path, "access"], view.access);
    ref([...path, "params"], view.params);
  }

  for (const [name, table] of Object.entries(manifest.tables)) {
    module(["tables", name, "module"], table.module);
    ref(["tables", name, "row"], table.row);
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
  if (Object.keys(manifest.mail).length > 0 && !("email.send" in manifest.permissions))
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
