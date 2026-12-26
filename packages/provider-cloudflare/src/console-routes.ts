/**
 * The addresses of the console and what each page reads: the account, its Organizations, the
 * hosts of one of them. `account.ts` signs the person in and answers their forms; a form that is
 * refused shows its page again, with what went wrong.
 */
import { ADMIN_TEAM } from "@stackforge/host-core";
import type { DeployEvent } from "@stackforge/contracts/deploy";
import type {
  ErrorGroup,
  MetricsView,
  QuotaView,
  RunDetail,
  RunPage,
} from "@stackforge/contracts/host-api";

import type { AccountView } from "./accounts.ts";
import { NAME, appOrigin, orgOrigin } from "./address.ts";
import type { TelemetryOp } from "./admin.ts";
import { billingPage, organizationsPage, profilePage } from "./console-account.tsx";
import { buildPage, buildsPage } from "./console-builds.tsx";
import {
  developerAppPage,
  developerAppsPage,
  keysPage,
  publisherPage,
  reviewOnePage,
  reviewPage,
  submissionPage,
  submissionsPage,
  type KeysView,
} from "./console-developer.tsx";
import { hostedAppPage, hostingPage, type HostingTab } from "./console-hosting.tsx";
import {
  errorsPage,
  logsPage,
  logsQuery,
  metricsFilter,
  runFilter,
  runPage,
} from "./console-logs.tsx";
import { DAY, type AppMetrics } from "./console-metrics.ts";
import type {
  BuildSummary,
  ConsoleOrganization,
  Here,
  Message,
  OrgHere,
  OrganizationView,
} from "./console-model.ts";
import { adminUrl, appPage, appsPage, overviewPage } from "./console-overview.tsx";
import { aiAccessPage, membersPage, settingsPage } from "./console-settings.tsx";
import { unknownOrganizationPage } from "./console-shell.tsx";
import { metricOf, usagePage, usageSince } from "./console-usage.tsx";
import type { ControlObject } from "./control.ts";
import type { DeployDoor } from "./deploy-api.ts";
import type { OrgHostObject } from "./org.ts";
import type { Rendered } from "./sign-in-page.tsx";

/** What the console reaches. */
export interface ConsoleDoor {
  /** The domain Organizations live under, which may be another than the console's. */
  domain: string;
  /** The control plane, where Organizations are created: absent, `/v1/organizations/*` is 404. */
  control?(): DurableObjectStub<ControlObject>;
  /** An Organization's host, for the console's pages of the Organizations an account owns. */
  orgHost?(org: string): DurableObjectStub<OrgHostObject>;
  /** The deploys (C7): absent, `/v1/orgs/*`, `/v1/blobs/*` and `/v1/deploys/*` are 404. */
  deploys?: DeployDoor;
}

/** A page, an address to go to instead, or nothing there. */
export type Answer = Rendered | { to: string } | null;

/** The Organizations of an account. */
export async function organizationsOf(
  door: ConsoleDoor,
  account: string,
): Promise<ConsoleOrganization[]> {
  const list = (await door.control?.().organizations(account)) ?? [];
  return list.map(({ handle, name, icon, setupHidden, region, created }) => ({
    handle,
    name,
    icon,
    setupHidden,
    region,
    created,
  }));
}

/** What every page draws around itself, for the signed-in account. */
export async function hereOf(door: ConsoleDoor, who: AccountView, nonce: string): Promise<Here> {
  const [organizations, reviewer] = await Promise.all([
    organizationsOf(door, who.id),
    door.control?.().isReviewer(who.id),
  ]);
  const { handle, name, email, devices } = who;
  return {
    account: { handle, name, email, devices, reviewer: reviewer === true },
    organizations,
    nonce,
    now: Date.now(),
  };
}

/** The pages that are gone, and where what they held is now. */
const MOVED: Record<string, string> = {
  "/orgs": "/",
  "/usage": "/",
  "/account/security": "/account",
  "/account/notifications": "/account",
  "/account/activity": "/account",
  "/developer": "/developer/apps",
  "/developer/builds": "/developer/apps",
  "/developer/trust": "/developer/publisher",
  "/developer/permissions": "/developer/apps",
  "/developer/team": "/developer/publisher",
  "/developer/verification": "/developer/publisher",
};
/** The same, inside an Organization. */
const MOVED_IN: Record<string, string> = {
  "/updates": "/apps",
  "/support": "/settings",
  "/settings/hosting": "/hosting",
  "/settings/domains": "/hosting/domains",
  "/settings/data": "/hosting/backups",
};

const ORGANIZATION = /^\/orgs\/([a-z][a-z0-9]{0,38})(\/[A-Za-z0-9/_.%-]*)?$/;

/** The page at `url`, for a signed-in account with a proven address. */
export async function consoleRoute(
  door: ConsoleDoor,
  who: AccountView,
  url: URL,
  nonce: string,
): Promise<Answer> {
  const path = url.pathname;
  const moved = MOVED[path];
  if (moved !== undefined) return { to: moved };
  const here = await hereOf(door, who, nonce);
  switch (path) {
    case "/":
      return organizationsPage(here, door.domain);
    case "/billing":
      return billingPage(here);
    case "/account":
      return profilePage(here);
    default:
      break;
  }
  if (path.startsWith("/developer/")) return developerRoute(door, here, who.id, path, url.origin);
  const match = ORGANIZATION.exec(path);
  const [, handle, section = ""] = match ?? [];
  if (handle === undefined) return null;
  const within = MOVED_IN[section];
  if (within !== undefined) return { to: `/orgs/${handle}${within}` };
  return organizationRoute(door, here, handle, section, url.searchParams);
}

// ---- one Organization ----

const HOSTING: Record<string, HostingTab> = {
  "/hosting": "overview",
  "/hosting/apps": "apps",
  "/hosting/domains": "domains",
  "/hosting/backups": "backups",
};
const APP = /^\/apps\/([a-z][a-z0-9]{0,38})$/;
const HOSTED_APP = /^\/hosting\/apps\/([a-z][a-z0-9]{0,38})$/;
const BUILD = /^\/builds\/(dep_[0-9A-HJKMNP-TV-Z]{26})$/;
const RUN = /^\/logs\/([a-z][a-z0-9]{0,38})\/([A-Za-z0-9_.%-]{1,200})$/;

/** A page of one Organization of the account, with what a form of it answered. */
export async function organizationRoute(
  door: ConsoleDoor,
  around: Here,
  handle: string,
  section: string,
  params: URLSearchParams = new URLSearchParams(),
  message?: Message,
): Promise<Answer> {
  const org = await organizationView(door, around, handle);
  if (org === null || door.orgHost === undefined) return unknownOrganizationPage(around);
  const here: OrgHere = { ...around, org };
  const host = door.orgHost(handle);
  const { now } = here;
  const day = () => measured(host, org, { step: "hour", since: new Date(now - DAY).toISOString() });
  const { apps } = org;

  const hosting = HOSTING[section];
  if (hosting !== undefined) {
    const control = hosting === "domains" ? door.control?.() : undefined;
    const [facts, last, domains, takesDomains] = await Promise.all([
      host.hosting(),
      hosting === "overview" || hosting === "apps" ? day() : [],
      control?.domains(handle) ?? [],
      control?.takesDomains() ?? false,
    ]);
    return hostingPage(here, hosting, { facts, day: last, domains, takesDomains }, message);
  }
  switch (section) {
    case "": {
      const [facts, builds, last] = await Promise.all([
        host.hosting(),
        buildsOf(door, handle, 12),
        day(),
      ]);
      return overviewPage(here, { facts, builds, day: last }, message);
    }
    case "/apps":
      return appsPage(here);
    case "/builds":
      return buildsPage(here, await buildsOf(door, handle, 30));
    case "/logs": {
      const query = logsQuery(params);
      const filter = runFilter(query, now);
      const asked = apps.filter((a) => query.app === undefined || a.slug === query.app);
      const [found, all] = await Promise.all([
        Promise.all(
          asked.map(async ({ app, slug }) => {
            const page = await telemetry<RunPage>(host, app, "admin.logs.search", filter);
            return { app, slug, runs: page?.runs ?? [], more: page?.more ?? false };
          }),
        ),
        measured(host, org, metricsFilter(query, now)),
      ]);
      return logsPage(here, query, { found, measured: all });
    }
    case "/logs/errors": {
      const found = apps.map(async ({ app, slug }) => {
        const list = await telemetry<{ errors: ErrorGroup[] }>(host, app, "admin.errors.list", {});
        return { app, slug, errors: list?.errors ?? [] };
      });
      return errorsPage(here, await Promise.all(found));
    }
    case "/usage": {
      const [facts, month, quotas] = await Promise.all([
        host.hosting(),
        measured(host, org, { step: "hour", since: usageSince(now) }),
        Promise.all(
          apps.map(async ({ app, slug }) => ({ app, slug, quotas: await quotasOf(host, app) })),
        ),
      ]);
      return usagePage(here, metricOf(params.get("metric")), { facts, month, quotas });
    }
    case "/settings":
      return settingsPage(here, await host.blockedAddresses("", 50), message);
    case "/settings/members": {
      const invited = params.get("invited");
      return membersPage(
        here,
        message ??
          (invited === null
            ? undefined
            : { done: `${invited} is invited: the link is in their mail.` }),
      );
    }
    case "/settings/mcp":
      return aiAccessPage(here);
    case "/audit": {
      const admin = adminUrl(org);
      return { to: admin === undefined ? `/orgs/${handle}/settings` : `${admin}audit` };
    }
    default:
      break;
  }
  const slug = APP.exec(section)?.[1];
  if (slug !== undefined) return appPage(here, slug, await host.appFacts(slug));
  const hosted = HOSTED_APP.exec(section)?.[1];
  if (hosted !== undefined) {
    const [facts, last, quotas] = await Promise.all([
      host.appFacts(hosted),
      measured(
        host,
        { apps: apps.filter((a) => a.slug === hosted) },
        { step: "hour", since: new Date(now - DAY).toISOString() },
      ),
      quotasOf(host, hosted),
    ]);
    return hostedAppPage(here, hosted, { facts, day: last[0], quotas, item: params.get("item") });
  }
  const build = BUILD.exec(section)?.[1];
  if (build !== undefined) return buildPage(here, await buildOf(door, handle, build));
  const [, ranIn, run] = RUN.exec(section) ?? [];
  if (ranIn !== undefined && run !== undefined) {
    const found = await telemetry<{ detail: RunDetail | null }>(host, ranIn, "admin.logs.run", {
      run: decodeURIComponent(run),
    });
    return runPage(here, ranIn, found?.detail ?? null);
  }
  return null;
}

type OrgHost = DurableObjectStub<OrgHostObject>;

/**
 * What an app's host kept of its runs. An app whose host does not answer leaves its place empty:
 * a page about ten apps still shows the nine others.
 */
async function telemetry<T>(
  host: OrgHost,
  app: string,
  op: TelemetryOp,
  args: Record<string, unknown>,
): Promise<T | null> {
  try {
    return (await host.readTelemetry(app, op, args)) as T | null;
  } catch (error) {
    console.error(`console: ${op} of ${app} did not answer`, error);
    return null;
  }
}

const measured = (
  host: OrgHost,
  org: Pick<OrganizationView, "apps">,
  filter: Record<string, unknown>,
): Promise<AppMetrics[]> =>
  Promise.all(
    org.apps.map(async ({ app, slug }) => ({
      app,
      slug,
      metrics: await telemetry<MetricsView>(host, app, "admin.metrics.get", filter),
    })),
  );

async function quotasOf(host: OrgHost, app: string): Promise<QuotaView[]> {
  try {
    const found = await host.appQuotas(app);
    return found !== null && "quotas" in found ? found.quotas : [];
  } catch (error) {
    console.error(`console: the quotas of ${app} did not answer`, error);
    return [];
  }
}

/** The latest deploys of an Organization, newest first. */
async function buildsOf(door: ConsoleDoor, handle: string, limit: number): Promise<BuildSummary[]> {
  if (door.orgHost === undefined || door.deploys === undefined) return [];
  const deploys = door.deploys;
  const recorded = await door.orgHost(handle).deploys(limit);
  const found = await Promise.all(
    recorded.map(async (r): Promise<BuildSummary | null> => {
      try {
        const d = await deploys.deploy(r.id).view();
        if (d.organization !== handle) return null;
        return {
          id: d.id,
          app: d.app,
          state: d.state,
          ...(d.version === undefined ? {} : { version: d.version }),
          createdAt: d.createdAt,
          updatedAt: d.updatedAt,
          ...(d.error === undefined ? {} : { error: `${d.error.code} ${d.error.message}` }),
          by: d.requestedBy.identity,
        };
      } catch {
        return null;
      }
    }),
  );
  return found.filter((b): b is BuildSummary => b !== null);
}

/** One deploy of an Organization with its events, moved forward first; `null` if not its own. */
async function buildOf(door: ConsoleDoor, handle: string, id: string) {
  if (door.orgHost === undefined || door.deploys === undefined) return null;
  const recorded = await door.orgHost(handle).deploys(100);
  if (!recorded.some((r) => r.id === id)) return null;
  const stub = door.deploys.deploy(id);
  try {
    const deploy = await stub.advance();
    if (deploy.organization !== handle) return null;
    const events: DeployEvent[] = [];
    for (let page = 0; page < 5; page += 1) {
      const next = await stub.events(events.at(-1)?.seq ?? 0, 1000);
      events.push(...next);
      if (next.length < 1000) break;
    }
    return { deploy, events };
  } catch {
    return null;
  }
}

/** An Organization of the account as its pages show it; `null` when not one of its own. */
async function organizationView(
  door: ConsoleDoor,
  here: Here,
  handle: string,
): Promise<OrganizationView | null> {
  const { domain } = door;
  const found = here.organizations.find((o) => o.handle === handle);
  if (found === undefined || door.orgHost === undefined || !NAME.test(handle)) return null;
  const org = door.orgHost(handle);
  const [apps, people, invitations, methods, links, classic, connections, log, defaultApp] =
    await Promise.all([
      org.apps(),
      org.people(),
      org.pendingInvitations(),
      org.signInMethods(),
      org.accountLinks(),
      org.mcpClassic(),
      org.mcpConnections(),
      org.mcpLog(30),
      org.defaultApp(),
    ]);
  const nameOf = (id: string) => {
    const p = people.find((q) => q.id === id);
    return p === undefined ? id : (p.name ?? p.email ?? id);
  };
  const me = here.account.email?.toLowerCase();
  return {
    ...found,
    signIn: orgOrigin(handle, domain),
    joined: me !== undefined && people.some((p) => p.email === me),
    forgeron: methods.forgeron,
    defaultApp,
    mcp: {
      classic,
      connections: connections.map((c) => ({
        id: c.id,
        who: nameOf(c.person),
        client: c.clientName,
        created: c.created,
        used: c.used,
      })),
      log: log.map((l) => ({ at: l.at, who: nameOf(l.person), op: l.op, detail: l.detail })),
    },
    apps: apps.map((a) => ({
      app: a.app,
      slug: a.slug,
      url: `${appOrigin(a.slug, handle, domain)}/`,
      version: a.version,
      live: a.digest !== null,
      pending: a.pending,
      ...(a.paused === undefined ? {} : { paused: { by: a.paused.by, message: a.paused.message } }),
    })),
    members: people
      .filter((p) => p.kind === "member")
      .map((p) => ({
        id: p.id,
        name: p.name ?? "",
        email: p.email,
        admin: p.teams.includes(ADMIN_TEAM),
        disabled: p.disabled,
        linked: p.id in links,
      })),
    invitations: invitations.map((i) => ({
      id: i.id,
      email: i.email,
      admin: i.teams.includes(ADMIN_TEAM),
      expires: i.expires,
    })),
  };
}

// ---- the Developer Program ----

export const SUBMISSION = /^sub_[0-9A-HJKMNP-TV-Z]{26}$/;
export const APP_ID = /^[a-z][a-z0-9-]{0,38}\.[a-z][a-z0-9-]{0,62}$/;

/** A page of the Developer Program for `account`, with what a form of it answered. */
export async function developerRoute(
  door: ConsoleDoor,
  here: Here,
  account: string,
  path: string,
  origin: string,
  message?: Message,
  made?: KeysView["made"],
): Promise<Answer> {
  const control = door.control?.();
  // The terminals signed in are the account's own: they show with no control plane at all.
  if (path === "/developer/keys") {
    const keys = (await control?.serviceKeys(account)) ?? [];
    return keysPage(here, { keys, ...(made === undefined ? {} : { made }) }, message);
  }
  if (control === undefined) return null;
  switch (path) {
    case "/developer/apps":
      return developerAppsPage(here, await control.profileOf(account), message);
    case "/developer/submissions":
      return submissionsPage(here, await control.submissionsOf(account), message);
    case "/developer/publisher": {
      const [{ developer }, partner] = await Promise.all([
        control.profileOf(account),
        control.partnerOf(account),
      ]);
      return publisherPage(here, { developer, partner }, message);
    }
    default:
      break;
  }
  const [, area, id = ""] =
    /^\/developer\/(apps|submissions|review)(?:\/([^/]+))?$/.exec(path) ?? [];
  if (area === "apps") {
    const app = APP_ID.test(id) ? await control.profileApp(account, id) : null;
    if (app === null) return developerAppPage(here, null);
    const waiting = (await control.submissionsOf(account)).find(
      (s) => s.app === id && s.target === "marketplace" && s.state === "in-review",
    );
    return developerAppPage(here, { app, waiting, origin }, message);
  }
  if (area === "submissions")
    return submissionPage(here, SUBMISSION.test(id) ? await control.submission(account, id) : null);
  // The review is for Forgeron's reviewers: nothing there for anyone else.
  if (area !== "review" || here.account.reviewer !== true) return null;
  if (id !== "")
    return reviewOnePage(
      here,
      SUBMISSION.test(id) ? await control.submission(null, id) : null,
      message,
    );
  const [queue, partners] = await Promise.all([control.reviewQueue(), control.partnerQueue()]);
  return reviewPage(here, { ...queue, partners }, message);
}
