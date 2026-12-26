/**
 * What the shared bar and the hub read (P2-15), answered by the front door on the address of
 * each app and with that app's own cookie, so that no page reaches another origin. The same
 * paths and answers as the Local Runtime (crates/sf-serve, hub.rs):
 *
 * - `GET /_sf/launcher`: the Organization, the person, the hub's address, and the apps where the
 *   person holds at least one level (the hub aside).
 * - `GET /_sf/icons/<app>`: the mark of an app the person may open, from its bundle.
 * - `POST /_sf/search`: what the person looks for, in every app they may open (search.ts).
 * - `GET /_sf/notifications[?before=<id>]`: the person's inbox across the apps they may open,
 *   newest first, 50 a page, with the number of unread ones (`notification.send`).
 *   `POST /_sf/notifications/<id>/read`, `/<id>/unread` and `POST /_sf/notifications/read-all`
 *   mark them, with the same header as below.
 * - `GET /_sf/notifications/mail`: when the mails that go with the notifications leave, as the
 *   person and the admins chose. `POST /_sf/notifications/mail/<wait|now|never|default>
 *   [?app=<app>[&message=<message>]]` chooses it for them, for an app or one of its messages.
 * - `GET /_sf/notifications/devices`: the browsers that show their pushes, added at the
 *   Organization's address (`GET /_sf/notifications/add-device?return=<path>` leads there and
 *   back). `POST /_sf/notifications/devices/<id>/<delete|hide|show>` removes one, or hides what
 *   the pushes say on it. `GET /_sf/notifications/push` and `POST
 *   /_sf/notifications/push/<on|off|default>[?app=…[&message=…]]` are for the pushes what `mail`
 *   is for the mails.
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
 * - The accounts they connected (`connectors`, `delegated`): `connections` of the same answer, and
 *   `POST /_sf/account/connections/<app>/<name>/delete` takes one back.
 * - The person's own phone, where the urgent messages reach them: `POST /_sf/account/phone` with
 *   `{"phone": "+33…"}` sends a code there, `/_sf/account/phone/prove` with `{"code": "…"}` keeps
 *   the number, `/_sf/account/phone/delete` forgets it.
 */
import {
  limits,
  operations,
  type HostError,
  type HostReply,
  type OpResult,
} from "@stackforge/contracts/host-api";
import { MAIL_CHOICES, PUSH_PATH } from "@stackforge/host-core";

import { appOrigin, orgOrigin } from "./address.ts";
import type { AssetReader } from "./assets.ts";
import type { AppHostObject } from "./hosts.ts";
import { NO_STORE, redirect, safeReturn } from "./http.ts";
import type { PhoneRefusal } from "./org.ts";
import type { InstalledApp, Launcher, OrgHostObject, ResolvedPerson } from "./org.ts";
import { SEARCH_PATH, searchApps, type AskApp } from "./search.ts";

const LAUNCHER_PATH = "/_sf/launcher";
const ACCOUNT_PATH = "/_sf/account";
const NOTIFICATIONS_PATH = "/_sf/notifications";
const READ_ALL_PATH = `${NOTIFICATIONS_PATH}/read-all`;
const MAIL_PATH = `${NOTIFICATIONS_PATH}/mail`;
const PUSH_CHOICE_PATH = `${NOTIFICATIONS_PATH}/push`;
const DEVICES_PATH = `${NOTIFICATIONS_PATH}/devices`;
const ADD_DEVICE_PATH = `${NOTIFICATIONS_PATH}/add-device`;
const DEVICE = /^\/(dev_[0-9a-f]{32})\/(delete|hide|show)$/;
const WAITING_PATH = "/_sf/waiting";
const ICONS_PREFIX = "/_sf/icons/";
const SESSIONS_PREFIX = "/_sf/account/sessions/";
const SIGN_OUT_OTHERS_PATH = "/_sf/account/sign-out-others";
const PHONE_PATH = "/_sf/account/phone";
const PHONE = /^\+[1-9][0-9]{6,14}$/;
const SECRETS_PREFIX = "/_sf/account/secrets/";
/** The largest form a secret comes in: the value's bound (host-api/1) and room around it. */
const SECRET_FORM_BYTES = limits.secret_bytes + 1024;
/** The name of a message, as its notifications carry it (`tag`). */
export const MESSAGE_NAME = /^[a-z][a-z0-9_.-]{0,63}$/;
/** The largest answer to an approval: its comment holds 2000 characters. */
const ANSWER_FORM_BYTES = 16 * 1024;
const REQUEST_HEADER = "x-stackforge-request";
/** The largest icon the door serves. */
const ICON_BYTES = 256 * 1024;

/** Whether the door answers this path itself. */
export const isHubPath = (path: string) =>
  path === LAUNCHER_PATH ||
  path === SEARCH_PATH ||
  path === ACCOUNT_PATH ||
  path === NOTIFICATIONS_PATH ||
  path.startsWith(`${NOTIFICATIONS_PATH}/`) ||
  path === WAITING_PATH ||
  path.startsWith(`${WAITING_PATH}/`) ||
  path.startsWith("/_sf/account/") ||
  path.startsWith(ICONS_PREFIX);

/** Where an installed app opens: the Organization's address when cleared for it, else its own. */
export function addressOfApp(app: InstalledApp, org: string, domain: string): string {
  if (app.paths.includes("/")) return `${orgOrigin(org, domain)}/`;
  const path = app.paths[0];
  if (path !== undefined) return `${orgOrigin(org, domain)}${path}/`;
  return app.domain === undefined
    ? `${appOrigin(app.slug, org, domain)}/`
    : `https://${app.domain}/`;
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
  /** Runs a request in another app of the Organization, as the person. */
  ask: AskApp;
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
  if (path === SEARCH_PATH) {
    if (request.method !== "POST")
      return reply(405, {
        ok: false,
        error: { code: "BAD_REQUEST", message: "Search with a POST." },
      });
    if (!request.headers.has(REQUEST_HEADER)) return notFromAPage();
    return searchApps(
      request,
      await c.host.searchTargets(c.person.id, c.person.session, c.person.assurance),
      (app) => addressOfApp(app, c.org, c.domain),
      c.ask,
    );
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
      notifications: inbox.entries.map(({ app, link, ...n }) => ({
        ...n,
        app: app.slug,
        appName: app.name,
        icon: iconOf(app),
        // An app gives a path of its own; only the host names another address.
        url: link?.startsWith("https://") ? link : addressIn(app, link, c),
      })),
      next: inbox.next,
    });
  }
  if (path === MAIL_PATH && read) return reply(200, await c.host.mailChoices(c.person.id));
  if (path === PUSH_CHOICE_PATH && read) return reply(200, await c.host.pushChoices(c.person.id));
  if (path === DEVICES_PATH && read)
    return reply(200, { devices: await c.host.devicesOf(c.person.id) });
  if (path === ADD_DEVICE_PATH && read) {
    const to = new URL(`${orgOrigin(c.org, c.domain)}${PUSH_PATH}`);
    to.searchParams.set("app", c.installed.slug);
    to.searchParams.set("return", safeReturn(url.searchParams.get("return")));
    return redirect(to.toString(), NO_STORE);
  }
  if (path.startsWith(`${NOTIFICATIONS_PATH}/`)) {
    if (request.method !== "POST") return notFound();
    if (!request.headers.has(REQUEST_HEADER)) return notFromAPage();
    const [, kind = "", word = ""] =
      /^\/(mail|push)\/([a-z]+)$/.exec(path.slice(NOTIFICATIONS_PATH.length)) ?? [];
    if (kind !== "") {
      const [app, message] = [url.searchParams.get("app"), url.searchParams.get("message")];
      if (message !== null && !MESSAGE_NAME.test(message)) return notFound();
      const mail = MAIL_CHOICES.find((choice) => choice === word) ?? null;
      const push = word === "on" || word === "off" ? word : null;
      if (word !== "default" && (kind === "mail" ? mail : push) === null) return notFound();
      const chosen =
        kind === "mail"
          ? await c.host.chooseMail(c.person.id, { app, message, mail })
          : await c.host.choosePush(c.person.id, { app, message, push });
      return chosen ? reply(200, { ok: true }) : notFound();
    }
    if (path.startsWith(`${DEVICES_PATH}/`)) {
      const [, id = "", change] = DEVICE.exec(path.slice(DEVICES_PATH.length)) ?? [];
      if (change === undefined) return notFound();
      const changed = await c.host.changeDevice(
        c.person.id,
        id,
        change as "delete" | "hide" | "show",
      );
      return changed ? reply(200, { ok: true }) : notFound();
    }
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
      connections: await c.host.accountsOf(c.person.id),
      phone: await c.host.phoneShown(c.person.id),
    });
  }
  if (request.method !== "POST") return notFound();
  if (!request.headers.has(REQUEST_HEADER)) return notFromAPage();
  if (path.startsWith(SECRETS_PREFIX)) return ownSecret(request, path, c);
  const own = /^\/_sf\/account\/connections\/([^/]+)\/([^/]+)\/delete$/.exec(path);
  if (own?.[1] !== undefined && own[2] !== undefined)
    return (await c.host.disconnectOwn(c.person.id, own[1], own[2]))
      ? reply(200, { ok: true })
      : notFound();
  if (path === PHONE_PATH || path.startsWith(`${PHONE_PATH}/`)) return ownPhone(request, path, c);
  let which: { session: string } | "others" | null = null;
  if (path === SIGN_OUT_OTHERS_PATH) which = "others";
  else if (path.startsWith(SESSIONS_PREFIX) && path.endsWith("/sign-out"))
    which = { session: path.slice(SESSIONS_PREFIX.length, -"/sign-out".length) };
  if (which === null) return notFound();
  const done = await c.host.endOwnSessions(c.person.id, c.person.session, which);
  return done ? reply(200, { ok: true }) : notFound();
}

const PHONE_REFUSED: Record<PhoneRefusal, string> = {
  not_connected: "Your organization sends no text messages.",
  country_closed: "Your organization does not send text messages to this country.",
  too_many: "Too many codes were sent. Try again in an hour.",
  not_sent: "The code could not be sent to this number.",
  wrong_code: "This code is not the right one, or is too old.",
};

/** Gives, proves or removes the person's own number. */
async function ownPhone(request: Request, path: string, c: HubContext): Promise<Response> {
  const refused = (code: string, message: string) =>
    reply(400, { ok: false, error: { code, message } });
  if (path === `${PHONE_PATH}/delete`) {
    await c.host.forgetPhone(c.person.id);
    return reply(200, { ok: true });
  }
  const { phone, code } = (await shortForm(request, 256)) as { phone?: unknown; code?: unknown };
  let refusal: PhoneRefusal | null;
  if (path === PHONE_PATH) {
    if (typeof phone !== "string" || !PHONE.test(phone))
      return refused("BAD_REQUEST", "Give the number with its country, such as +33612345678.");
    refusal = await c.host.givePhone(c.person.id, phone);
  } else if (path === `${PHONE_PATH}/prove`) {
    if (typeof code !== "string") return refused("BAD_REQUEST", "Give the code you received.");
    refusal = await c.host.provePhone(c.person.id, code);
  } else return notFound();
  return refusal === null
    ? reply(200, { ok: true })
    : refused(refusal.toUpperCase(), PHONE_REFUSED[refusal]);
}

/** The JSON object of a small form; empty when it is none, or too long. */
async function shortForm(request: Request, most: number): Promise<object> {
  const text = await request.text();
  try {
    const body: unknown = text.length <= most ? JSON.parse(text) : null;
    return body !== null && typeof body === "object" ? body : {};
  } catch {
    return {};
  }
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
      .map(
        ({
          app,
          approval: { answers, asked_at, asked_by, until, link, name, sign, sign_at, ...asked },
        }) => ({
          app: app.slug,
          appName: app.name,
          icon: iconOf(app),
          ...asked,
          workflow: name,
          url: addressIn(app, link, c),
          // A yes that is signed is given there; the list takes a no.
          signAt: sign === true ? (sign_at ?? null) : null,
          by: asked_by === null ? null : { id: asked_by, name: names[asked_by] ?? null },
          at: secondsOf(asked_at),
          until: until === null ? null : secondsOf(until),
          approved: answers.filter((a) => a.approved).length,
        }),
      )
      .toSorted((a, b) => (a.until ?? Infinity) - (b.until ?? Infinity) || a.at - b.at),
  });
}

/** The person's answer to an approval of one of their apps. */
async function answerWaiting(request: Request, slug: string, c: HubContext): Promise<Response> {
  const text = await request.text();
  let body: unknown = null;
  try {
    body = text.length <= ANSWER_FORM_BYTES ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  const args = operations["approval.answer"].args.safeParse(body);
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
    const { value: given } = (await shortForm(request, SECRET_FORM_BYTES)) as { value?: unknown };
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
