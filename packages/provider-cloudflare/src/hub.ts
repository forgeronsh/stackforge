/**
 * What the shared bar and the hub read (P2-15), answered by the front door on the address of
 * each app and with that app's own cookie, so that no page reaches another origin. The same
 * paths and answers as the Local Runtime (crates/sf-serve, hub.rs):
 *
 * - `GET /_sf/launcher`: the Organization, the person, the hub's address, and the apps where the
 *   person holds at least one level (the hub aside).
 * - `GET /_sf/icons/<app>`: the mark of an app the person may open, from its bundle.
 * - `GET /_sf/notifications[?before=<id>]`: the person's inbox across the apps they may open,
 *   newest first, 50 a page, with the number of unread ones (`notification.send`).
 *   `POST /_sf/notifications/<id>/read`, `/<id>/unread` and `POST /_sf/notifications/read-all`
 *   mark them, with the same header as below.
 * - `GET /_sf/notifications/settings`: per app, whether the person is notified in the app and by
 *   mail, and until when they paused everything. A `POST` there changes it, with
 *   `{"app", "inApp", "email"}` (what is left out stays) or `{"pausedUntil"}` (seconds, or null).
 *   Paused, the mails are not sent; the inbox still fills, and pages show no count.
 * - `GET /_sf/waiting`: the approvals of the apps they may open that wait for the person, the
 *   nearest deadline first, then the oldest. `POST /_sf/waiting/<app>` with
 *   `{"run", "step", "approved", "comment"}` answers one; the app's own host checks who answers.
 * - On the hub only, the person's account: `GET /_sf/account` (profile and open sessions),
 *   `POST /_sf/account/sessions/<id>/sign-out` and `POST /_sf/account/sign-out-others`. A POST
 *   needs the `x-stackforge-request` header, which a page of another site cannot send without a
 *   preflight the door never grants.
 * - The person's own secrets (the Vault): `GET /_sf/account` lists the person secrets of the apps
 *   they may open, set or not (never a value); `POST /_sf/account/secrets/<app>/<NAME>` with
 *   `{"value": "…"}` sets one, `POST /_sf/account/secrets/<app>/<NAME>/delete` removes it.
 */
import {
  limits,
  operations,
  type HostError,
  type HostReply,
  type OpResult,
} from "@stackforge/contracts/host-api";

import { appOrigin, orgOrigin } from "./address.ts";
import type { AssetReader } from "./assets.ts";
import type { AppHostObject } from "./hosts.ts";
import type { InstalledApp, Launcher, OrgHostObject, ResolvedPerson } from "./org.ts";

const LAUNCHER_PATH = "/_sf/launcher";
const ACCOUNT_PATH = "/_sf/account";
const NOTIFICATIONS_PATH = "/_sf/notifications";
const SETTINGS_PATH = `${NOTIFICATIONS_PATH}/settings`;
const READ_ALL_PATH = `${NOTIFICATIONS_PATH}/read-all`;
const WAITING_PATH = "/_sf/waiting";
const ICONS_PREFIX = "/_sf/icons/";
const SESSIONS_PREFIX = "/_sf/account/sessions/";
const SIGN_OUT_OTHERS_PATH = "/_sf/account/sign-out-others";
const SECRETS_PREFIX = "/_sf/account/secrets/";
/** The largest form a secret comes in: the value's bound (host-api/1) and room around it. */
const SECRET_FORM_BYTES = limits.secret_bytes + 1024;
/** The largest JSON a page sends here: the comment of an answer holds 2000 characters. */
const FORM_BYTES = 16 * 1024;
const REQUEST_HEADER = "x-stackforge-request";
/** The largest icon the door serves. */
const ICON_BYTES = 256 * 1024;

/** Whether the door answers this path itself. */
export const isHubPath = (path: string) =>
  path === LAUNCHER_PATH ||
  path === ACCOUNT_PATH ||
  path === NOTIFICATIONS_PATH ||
  path.startsWith(`${NOTIFICATIONS_PATH}/`) ||
  path === WAITING_PATH ||
  path.startsWith(`${WAITING_PATH}/`) ||
  path.startsWith("/_sf/account/") ||
  path.startsWith(ICONS_PREFIX);

/** Where an installed app opens: the Organization's address when cleared for it, else its own. */
function addressOfApp(app: InstalledApp, org: string, domain: string): string {
  if (app.paths.includes("/")) return `${orgOrigin(org, domain)}/`;
  const path = app.paths[0];
  if (path !== undefined) return `${orgOrigin(org, domain)}${path}/`;
  return `${appOrigin(app.slug, org, domain)}/`;
}

const reply = (status: number, body: unknown) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
const notFound = () =>
  reply(404, { ok: false, error: { code: "NOT_FOUND", message: "Not found." } });

const notFromAPage = () =>
  reply(403, {
    ok: false,
    error: { code: "FORBIDDEN", message: "Send this from a page of the Organization." },
  });
/** The id of a notification as an address gives it; one that does not read finds nothing. */
const idOf = (text: string) => (/^[0-9]{1,15}$/.test(text) ? Number(text) : 0);

export interface HubContext {
  org: string;
  domain: string;
  host: DurableObjectStub<OrgHostObject>;
  /** The host of an app of the Organization, by the app's id. */
  appHost: (app: string) => DurableObjectStub<AppHostObject>;
  /** The app whose address the request came to. */
  installed: InstalledApp;
  person: ResolvedPerson;
  /** The Organization's name, where the control plane knows it. */
  name: () => Promise<string | null>;
  assets: AssetReader | undefined;
}

/** The answer of one of `isHubPath`'s paths. */
export async function hubAnswer(request: Request, url: URL, c: HubContext): Promise<Response> {
  const path = url.pathname;
  const read = request.method === "GET" || request.method === "HEAD";
  if (path === LAUNCHER_PATH && read) {
    const launcher = await c.host.launcherOf(c.person.id);
    const hub = launcher.hub === null ? null : addressOfApp(launcher.hub, c.org, c.domain);
    return reply(200, {
      organization: { name: (await c.name()) ?? c.org },
      person: launcher.person,
      current: c.installed.slug,
      hub,
      account: hub === null ? null : `${hub}account`,
      signOut: "/_sf/sign-out",
      mcp: null,
      apps: launcher.apps.map((a) => ({
        id: a.slug,
        name: a.name,
        summary: a.summary,
        url: addressOfApp(a, c.org, c.domain),
        icon: iconOf(a),
      })),
    });
  }
  if (path.startsWith(ICONS_PREFIX) && read) {
    const slug = path.slice(ICONS_PREFIX.length);
    const launcher = await c.host.launcherOf(c.person.id);
    const app = launcher.apps.find((a) => a.slug === slug);
    const file = app?.icon?.startsWith("assets/") ? app.icon.slice("assets/".length) : null;
    if (!app || file === null || app.digest === null || c.assets === undefined) return notFound();
    const bytes = await c.assets.file(app.digest, file);
    if (bytes === null || bytes.byteLength > ICON_BYTES) return notFound();
    const kind = file.toLowerCase().endsWith(".svg")
      ? "image/svg+xml"
      : file.toLowerCase().endsWith(".png")
        ? "image/png"
        : "image/webp";
    return new Response(bytes, {
      headers: {
        "content-type": kind,
        "cache-control": "private, max-age=3600",
        "x-content-type-options": "nosniff",
        // An SVG opened on its own runs nothing.
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      },
    });
  }
  if (path === NOTIFICATIONS_PATH && read) {
    const before = url.searchParams.get("before");
    const inbox = await c.host.inboxOf(c.person.id, before === null ? null : idOf(before));
    return reply(200, {
      unread: inbox.unread,
      pausedUntil: inbox.pausedUntil,
      notifications: inbox.entries.map(({ app, link, ...n }) => ({
        ...n,
        app: app.slug,
        appName: app.name,
        icon: iconOf(app),
        url: addressIn(app, link, c),
      })),
      next: inbox.next,
    });
  }
  if (path === SETTINGS_PATH && read) {
    const { pausedUntil, apps } = await c.host.notificationSettings(c.person.id);
    return reply(200, {
      pausedUntil,
      apps: apps.map(({ app, inApp, email }) => ({
        app: app.slug,
        appName: app.name,
        icon: iconOf(app),
        inApp,
        email,
      })),
    });
  }
  if (path === SETTINGS_PATH) return chooseNotifications(request, c);
  if (path.startsWith(`${NOTIFICATIONS_PATH}/`)) {
    if (request.method !== "POST") return notFound();
    if (!request.headers.has(REQUEST_HEADER)) return notFromAPage();
    const [, one, how] =
      /^\/([0-9]{1,15})\/(read|unread)$/.exec(path.slice(NOTIFICATIONS_PATH.length)) ?? [];
    if (path !== READ_ALL_PATH && one === undefined) return notFound();
    const done =
      how === "unread"
        ? await c.host.markUnread(c.person.id, Number(one))
        : await c.host.markRead(c.person.id, one === undefined ? null : Number(one));
    return done ? reply(200, { ok: true }) : notFound();
  }
  if (path === WAITING_PATH && read) return waiting(c);
  if (path.startsWith(`${WAITING_PATH}/`)) {
    if (request.method !== "POST") return notFound();
    if (!request.headers.has(REQUEST_HEADER)) return notFromAPage();
    return answerWaiting(request, path.slice(WAITING_PATH.length + 1), c);
  }
  // The account answers on the hub's address only.
  const onHub = c.installed.slug === "hub" || c.installed.paths.includes("/");
  if (!onHub) return notFound();
  if (path === ACCOUNT_PATH && read) {
    const launcher = await c.host.launcherOf(c.person.id);
    const sessions = await c.host.sessionsOf(c.person.id);
    return reply(200, {
      person: launcher.person,
      sessions: sessions.map((s) => ({ ...s, current: s.id === c.person.session })),
      secrets: await c.host.personSecretsOf(c.person.id),
    });
  }
  if (request.method !== "POST") return notFound();
  if (!request.headers.has(REQUEST_HEADER)) return notFromAPage();
  if (path.startsWith(SECRETS_PREFIX)) return ownSecret(request, path, c);
  let which: { session: string } | "others" | null = null;
  if (path === SIGN_OUT_OTHERS_PATH) which = "others";
  else if (path.startsWith(SESSIONS_PREFIX) && path.endsWith("/sign-out"))
    which = { session: path.slice(SESSIONS_PREFIX.length, -"/sign-out".length) };
  if (which === null) return notFound();
  const done = await c.host.endOwnSessions(c.person.id, c.person.session, which);
  return done ? reply(200, { ok: true }) : notFound();
}

type OpenApp = Launcher["apps"][number];
const iconOf = (app: OpenApp) => (app.icon === null ? null : `${ICONS_PREFIX}${app.slug}`);
/** The address of a path of an app; its first page without one. */
const addressIn = (app: OpenApp, link: string | null, c: HubContext) =>
  `${addressOfApp(app, c.org, c.domain)}${(link ?? "/").slice(1)}`;
const secondsOf = (time: string) => Math.floor(Date.parse(time) / 1000);

/** What each app says for this person. One that does not answer is left out: the others show. */
async function waiting(c: HubContext): Promise<Response> {
  const { apps } = await c.host.launcherOf(c.person.id);
  const lists = await Promise.all(
    apps
      .filter((app) => app.works)
      .map(async (app) => {
        try {
          const said = (await c
            .appHost(app.app)
            .approvalsFor(actorOf(c), "approval.list", {})) as HostReply;
          const { approvals } = said.ok
            ? (said.result as OpResult<"approval.list">)
            : { approvals: [] };
          return approvals.map((approval) => ({ app, approval }));
        } catch (error) {
          console.error(
            JSON.stringify({ event: "waiting.list", app: app.app, error: String(error) }),
          );
          return [];
        }
      }),
  );
  const found = lists.flat();
  const askers = found.flatMap(({ approval }) => approval.asked_by ?? []);
  const names: Record<string, string | null> =
    askers.length === 0 ? {} : await c.host.namesOf([...new Set(askers)]);
  return reply(200, {
    waiting: found
      .map(({ app, approval: { answers, asked_at, asked_by, until, link, name, ...asked } }) => ({
        app: app.slug,
        appName: app.name,
        icon: iconOf(app),
        ...asked,
        workflow: name,
        url: addressIn(app, link, c),
        by: asked_by === null ? null : { id: asked_by, name: names[asked_by] ?? null },
        at: secondsOf(asked_at),
        until: until === null ? null : secondsOf(until),
        approved: answers.filter((a) => a.approved).length,
      }))
      .toSorted((a, b) => (a.until ?? Infinity) - (b.until ?? Infinity) || a.at - b.at),
  });
}

/** The JSON a page sends; null when it does not read, or is too long to be one of these. */
async function formOf(request: Request): Promise<unknown> {
  const text = await request.text();
  try {
    return text.length <= FORM_BYTES ? (JSON.parse(text) as unknown) : null;
  } catch {
    return null;
  }
}

type NotificationChoice =
  | { pausedUntil: number | null }
  | { app: string; inApp?: boolean | undefined; email?: boolean | undefined };

function choiceOf(body: unknown): NotificationChoice | null {
  if (typeof body !== "object" || body === null) return null;
  const { pausedUntil, app, inApp, email } = body as Record<string, unknown>;
  if (app === undefined)
    return pausedUntil === null || (Number.isSafeInteger(pausedUntil) && Number(pausedUntil) >= 0)
      ? { pausedUntil: pausedUntil as number | null }
      : null;
  const said = (value: unknown): value is boolean | undefined =>
    value === undefined || typeof value === "boolean";
  return typeof app === "string" && said(inApp) && said(email) ? { app, inApp, email } : null;
}

/** Changes what the person is notified of. */
async function chooseNotifications(request: Request, c: HubContext): Promise<Response> {
  if (request.method !== "POST") return notFound();
  if (!request.headers.has(REQUEST_HEADER)) return notFromAPage();
  const choice = choiceOf(await formOf(request));
  if (choice === null)
    return reply(400, {
      ok: false,
      error: {
        code: "BAD_REQUEST",
        message: 'Send {"app": "...", "inApp": true, "email": false} or {"pausedUntil": null}.',
      },
    });
  if ("pausedUntil" in choice) {
    await c.host.pauseNotifications(c.person.id, choice.pausedUntil);
    return reply(200, { ok: true });
  }
  const { app: slug, inApp, email } = choice;
  const app = (await c.host.launcherOf(c.person.id)).apps.find((a) => a.slug === slug);
  if (app === undefined) return notFound();
  await c.host.chooseNotifications(c.person.id, app.app, { inApp, email });
  return reply(200, { ok: true });
}

/** The person's answer to an approval of one of their apps. */
async function answerWaiting(request: Request, slug: string, c: HubContext): Promise<Response> {
  const args = operations["approval.answer"].args.safeParse(await formOf(request));
  if (!args.success)
    return reply(400, {
      ok: false,
      error: {
        code: "BAD_REQUEST",
        message: 'Send {"run": "...", "step": "...", "approved": true}, with a "comment" or not.',
      },
    });
  const app = (await c.host.launcherOf(c.person.id)).apps.find((a) => a.slug === slug);
  if (app === undefined) return notFound();
  const said = (await c
    .appHost(app.app)
    .approvalsFor(actorOf(c), "approval.answer", args.data)) as HostReply;
  if (said.ok) return reply(200, { ok: true, ...(said.result as OpResult<"approval.answer">) });
  const [status, code] = ANSWER_REFUSED[said.error.kind] ?? [503, "UNAVAILABLE"];
  return reply(status, { ok: false, error: { code, message: said.error.message } });
}

const ANSWER_REFUSED: Partial<Record<HostError["kind"], [number, string]>> = {
  permission_denied: [403, "FORBIDDEN"],
  precondition_failed: [409, "PRECONDITION_FAILED"],
};

const actorOf = ({ person }: HubContext) => ({
  kind: "user" as const,
  person: person.id,
  session: person.session,
  access: person.levels,
  assurance: person.assurance,
});

/** Sets or removes one of the person's own secrets, for an app they may open that declares it. */
async function ownSecret(request: Request, path: string, c: HubContext): Promise<Response> {
  const rest = path.slice(SECRETS_PREFIX.length);
  const remove = rest.endsWith("/delete");
  const [slug, name, ...more] = (remove ? rest.slice(0, -"/delete".length) : rest).split("/");
  if (slug === undefined || name === undefined || more.length > 0) return notFound();
  let value: string | null = null;
  if (!remove) {
    const text = await request.text();
    let body: unknown = null;
    try {
      body = text.length <= SECRET_FORM_BYTES ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    const given = (body as { value?: unknown } | null)?.value;
    if (typeof given !== "string" || given.length === 0 || given.length > limits.secret_bytes)
      return reply(400, {
        ok: false,
        error: {
          code: "BAD_REQUEST",
          message: 'Send the value as {"value": "..."}, at most 16 KB.',
        },
      });
    value = given;
  }
  const done = await c.host.setOwnSecret(c.person.id, slug, decodeURIComponent(name), value);
  return done ? reply(200, { ok: true }) : notFound();
}
