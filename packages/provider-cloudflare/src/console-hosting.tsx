/**
 * The Hosting page of an Organization: one page with four tabs (Overview, Apps, Domains,
 * Backups), and the technical detail of one app. Every tab is a link to its own path, and a box of
 * the map is a link to `?item=<id>`, so nothing here needs a script.
 *
 * It shows only what exists: where the server is, the apps and their versions, what is stored,
 * the nightly backups. What does not exist yet (an own domain, the USA and Asia, a full export,
 * rolling back, restoring a backup) carries a "Soon" badge, and what nothing counts yet (requests,
 * response times, compute) is left out rather than shown as a number.
 */
import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  ArrowUpRight01Icon,
  Database01Icon,
  File01Icon,
  Folder01Icon,
  Globe02Icon,
  Key01Icon,
  LockIcon,
  ServerStack01Icon,
  Shield01Icon,
  type IconDefinition,
} from "@forgeron/icons";
import { Alert } from "@stackforge/ui/alert";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@stackforge/ui/card";
import { Input } from "@stackforge/ui/form";
import { Icon } from "@stackforge/ui/icon";
import { Status } from "@stackforge/ui/status";
import { Timeline, TimelineItem, type TimelineState } from "@stackforge/ui/timeline";
import { AppMark } from "@stackforge/ui/blocks/workspace";
import type { ReactNode } from "react";
import { BACKUP_DAYS, nextBackupAt } from "./backup.ts";
import { Empty, Grid, LinkKey, Mono } from "./console-ui.tsx";
import { Flag, REGIONS, REGION_IDS, type Region } from "./region.tsx";

/** The tabs of the page, in order. */
const HOSTING_TABS = ["overview", "apps", "domains", "backups"] as const;
export type HostingTab = (typeof HOSTING_TABS)[number];

/** The parts of an Organization this page reads (structurally the console's `OrganizationView`). */
export interface HostingOrg {
  handle: string;
  name: string;
  region?: Region;
  /** Where its members sign in: `https://<handle>.<domain>`. */
  signIn: string;
  /** When it was created, in seconds. */
  created?: number;
  apps: {
    app: string;
    slug: string;
    url: string;
    version: string | null;
    live: boolean;
    pending: boolean;
  }[];
  members: { disabled: boolean }[];
}

/** What the Org Host reports (structurally `HostingFacts` of org.ts). */
export interface HostingFactsView {
  server: number;
  apps: {
    app: string;
    slug: string;
    database: number | null;
    files: number | null;
    paths: string[];
  }[];
  backups: {
    key: string;
    at: number;
    bytes: number | null;
    apps: string[] | null;
    files: number | null;
  }[];
  history: { app: string; at: string; action: string; version: string; first: boolean }[];
}

/** The outline of an app's manifest (structurally host-core's `ManifestOutline`). */
interface OutlineView {
  interfaces: Record<"web" | "api" | "mcp" | "cli", boolean>;
  pages: { name: string; title: string; path: string; access: string }[];
  actions: {
    name: string;
    effect: "read" | "write";
    confirm: boolean;
    access: string;
    interfaces: string[];
  }[];
  views: { name: string; kind: string; title: string }[];
  handlers: { name: string; event: string; mode: string; from?: string }[];
  emits: string[];
  schedules: string[];
  secrets: string[];
  personSecrets: string[];
}

/** One app as the Org Host reports it (structurally `AppFacts` of org.ts). */
export interface AppFactsView {
  app: string;
  slug: string;
  paths: string[];
  live: {
    version: string;
    name: string;
    receivedAt: string;
    liveSince: string | null;
    sealedBy: string[];
    trust: string | null;
    permissions: Record<string, { level?: string; why?: string; targets?: string[] }>;
    bridges: { provides: string[]; consumes: string[] };
    resources: { kind: string; name: string }[];
    crons: { name: string; cron: string; timezone: string }[];
    realtime: { name: string; presence: boolean }[];
    files: { maxBytes: number; types: string[] } | null;
    profiles: string[];
    outline: OutlineView | null;
  } | null;
  pending: string | null;
  versions: { version: string; at: string; live: boolean }[];
  sizes: { database: number; host: number; files: number } | null;
}

/** What the Hosting routes load for the page: the facts, and the app and box asked for. */
export interface HostingData {
  facts: HostingFactsView;
  /** `/hosting/apps/<slug>`: the app asked for, `facts: null` when the Organization has none. */
  app?: { slug: string; facts: AppFactsView | null };
  /** `?item=`: the box of the map to open. */
  item?: string;
}

const HUB_APP = "forgeron.hub";
const ADMIN_APP = "forgeron.admin";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `Dec 20, 12:31` in UTC. */
export function stampOf(time: number | string): string {
  const d = new Date(time);
  if (Number.isNaN(d.getTime())) return "";
  const two = (n: number) => String(n).padStart(2, "0");
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}

/** 0 B, 212 KB, 6.8 MB. */
export function bytesOf(n: number | null): string {
  if (n === null) return "—";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value >= 100 || Number.isInteger(value) ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

/** `in 13 h`, `9 h ago`. */
export function relative(time: number, now: number): string {
  const seconds = Math.round(Math.abs(time - now) / 1000);
  const span =
    seconds < 60
      ? "less than a minute"
      : seconds < 3600
        ? `${Math.round(seconds / 60)} min`
        : seconds < 86_400
          ? `${Math.round(seconds / 3600)} h`
          : `${Math.round(seconds / 86_400)} d`;
  return time >= now ? `in ${span}` : `${span} ago`;
}

/** What an app is called on this page. */
function appName(app: string, slug: string): string {
  if (app === HUB_APP) return "Hub";
  if (app === ADMIN_APP) return "Administration";
  return slug.charAt(0).toUpperCase() + slug.slice(1);
}

const isSystem = (app: string) => app === HUB_APP || app === ADMIN_APP;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The badge of what does not exist yet. */
const SoonBadge = () => (
  <Badge tone="neutral" variant="outline">
    Soon
  </Badge>
);

const NoLimit = () => (
  <Badge tone="neutral" variant="outline">
    No limit yet
  </Badge>
);

function Row({ k, v }: { k: ReactNode; v: ReactNode }) {
  return (
    <div className="fc-row">
      <span className="fg-faint">{k}</span>
      <span>{v}</span>
    </div>
  );
}

function Arrow() {
  return (
    <span className="fc-arrow" aria-hidden="true">
      <Icon icon={ArrowRight01Icon} size={14} variant="mono" />
    </span>
  );
}

/** A box of the map that is not a link. */
function Node({
  icon,
  title,
  sub,
  rows = [],
  soon,
}: {
  icon: IconDefinition;
  title: ReactNode;
  sub?: ReactNode;
  rows?: [ReactNode, ReactNode][];
  soon?: boolean;
}) {
  return (
    <div className={soon ? "fg-slab fc-node fc-node-soon" : "fg-slab fc-node"}>
      <div className="fc-node-h">
        <Icon icon={icon} size={14} variant="mono" />
        <b>{title}</b>
        {soon ? <SoonBadge /> : null}
      </div>
      {sub === undefined ? null : <span className="fg-faint fc-node-sub">{sub}</span>}
      {rows.length === 0 ? null : (
        <div className="fc-node-rows">
          {rows.map(([k, v], i) => (
            <Row key={i} k={k} v={v} />
          ))}
        </div>
      )}
    </div>
  );
}

/** The host of the Organization's address: `acme.forgeron.run`. */
const hostOf = (url: string) => new URL(url).host;

/** Everything under the page's title: the region, the address, when it was made. */
function Header({ org, now }: { org: HostingOrg; now: number }) {
  const region = org.region ?? "eu";
  return (
    <div className="fg-b-col">
      <h2 className="fg-b-h2">Hosting</h2>
      <span className="fc-meta">
        <Status tone="success" label="Running" />
        <span className="fg-faint">·</span>
        <Flag region={region} scale={1} />
        <span>{REGIONS[region].label}</span>
        <span className="fg-faint">·</span>
        <Mono>{hostOf(org.signIn)}</Mono>
        {org.created === undefined ? null : (
          <>
            <span className="fg-faint">·</span>
            <span>
              Created {stampOf(org.created * 1000)}, {relative(org.created * 1000, now)}
            </span>
          </>
        )}
      </span>
    </div>
  );
}

const TAB_LABELS: Record<HostingTab, string> = {
  overview: "Overview",
  apps: "Apps",
  domains: "Domains",
  backups: "Backups",
};

/** The tabs: links to their own paths. */
function Tabs({ base, tab }: { base: string; tab: HostingTab }) {
  return (
    <nav className="fg-tablist" aria-label="Hosting">
      {HOSTING_TABS.map((t) => (
        <a
          key={t}
          className="fg-tab"
          href={t === "overview" ? base : `${base}/${t}`}
          {...(t === tab ? { "aria-current": "page" as const } : {})}
        >
          {TAB_LABELS[t]}
        </a>
      ))}
    </nav>
  );
}

/** The path of the page of an app's technical detail. */
const hostingAppPath = (handle: string, slug: string) => `/orgs/${handle}/hosting/apps/${slug}`;

/** Where an app opens: Hub and Administration on the Organization's own address (`system.address`). */
function appAddress(
  org: HostingOrg,
  app: HostingOrg["apps"][number],
  paths: readonly string[] = [],
): { host: string; path: string; url: string } {
  const path = paths[0];
  if (path !== undefined) {
    const own = new URL(org.signIn);
    return { host: own.host, path, url: `${org.signIn}${path === "/" ? "/" : path}` };
  }
  const url = new URL(app.url);
  return { host: url.host, path: "/", url: app.url };
}

// ---- the page ----

export function HostingPage({
  org,
  data,
  tab,
  now,
}: {
  org: HostingOrg;
  data: HostingData;
  tab: HostingTab;
  now: number;
}): ReactNode {
  const base = `/orgs/${org.handle}/hosting`;
  if (data.app !== undefined) return <AppDetailPage org={org} facts={data.app.facts} data={data} />;
  return (
    <div className="fc-page">
      <Header org={org} now={now} />
      <Tabs base={base} tab={tab} />
      {tab === "overview" ? (
        <Overview org={org} data={data} now={now} />
      ) : tab === "apps" ? (
        <Apps org={org} data={data} />
      ) : tab === "domains" ? (
        <Domains org={org} data={data} />
      ) : (
        <Backups org={org} data={data} now={now} />
      )}
    </div>
  );
}

// ---- Overview ----

/** How much the Organization keeps, in bytes, by kind. */
export function storedOf(facts: HostingFactsView) {
  const databases = facts.apps.reduce((total, a) => total + (a.database ?? 0), 0);
  const files = facts.apps.reduce((total, a) => total + (a.files ?? 0), 0);
  const backups = facts.backups.reduce((total, b) => total + (b.bytes ?? 0), 0);
  return { databases, files, backups, server: facts.server, all: databases + files + facts.server };
}

function RegionMap({ org, data, now }: { org: HostingOrg; data: HostingData; now: number }) {
  const region = org.region ?? "eu";
  const info = REGIONS[region];
  const facts = data.facts;
  const stored = storedOf(facts);
  const last = facts.backups[0];
  const next = nextBackupAt(org.handle, now);
  const others = REGION_IDS.filter((id) => id !== region);
  const hub = org.apps.find((a) => a.app === HUB_APP);
  const names = org.apps.map((a) => appName(a.app, a.slug));
  const pathOf = (slug: string) => facts.apps.find((a) => a.slug === slug)?.paths[0];
  return (
    <div className="fc-map">
      <div className="fc-map-h">
        <Flag region={region} />
        <b>{info.label}</b>
        <span className="fg-faint">
          {info.about}{" "}
          {info.jurisdiction === undefined
            ? "A preference, not a guarantee."
            : "Kept inside it: stored and run there."}
        </span>
        <span className="fg-grow" />
        <span className="fc-other fg-faint">
          {others.map((id) => (
            <span key={id} className="fc-inline">
              <Flag region={id} scale={1} /> {REGIONS[id].label}
            </span>
          ))}
          <SoonBadge />
        </span>
      </div>
      <div className="fc-map-g">
        <div className="fc-col">
          <span className="fc-col-t fg-faint">Addresses</span>
          <Node
            icon={Globe02Icon}
            title={<span className="fg-mono">{hostOf(org.signIn)}</span>}
            sub={hub === undefined ? "Sign-in" : "Sign-in and Hub"}
            rows={[["Certificate", <Status key="c" tone="success" label="Covered" />]]}
          />
          <Node
            icon={Globe02Icon}
            title="App addresses"
            sub="Each app opens at one"
            rows={
              org.apps.length === 0
                ? [["Apps", "None yet"]]
                : org.apps.map((a) => [
                    appName(a.app, a.slug),
                    <span key={a.slug} className="fg-mono">
                      {pathOf(a.slug) ?? `${a.slug}-…`}
                    </span>,
                  ])
            }
          />
          <Node icon={Globe02Icon} title="Your own domain" sub="A CNAME, checked for you" soon />
        </div>
        <Arrow />
        <div className="fc-col">
          <span className="fc-col-t fg-faint">Organization server</span>
          <Node
            icon={ServerStack01Icon}
            title="Organization server"
            sub="One for this Organization, its apps beside it"
            rows={[
              ["Apps", names.length === 0 ? "None yet" : names.join(", ")],
              ["Hosts", plural(org.apps.length + 1, "host")],
              ["People", plural(org.members.filter((m) => !m.disabled).length, "member")],
              ["Stored", bytesOf(stored.all)],
              ["Running since", org.created === undefined ? "—" : stampOf(org.created * 1000)],
            ]}
          />
        </div>
        <Arrow />
        <div className="fc-col">
          <span className="fc-col-t fg-faint">Backups</span>
          <Node
            icon={Shield01Icon}
            title="Nightly backup"
            sub="The server and every app, sealed"
            rows={[
              [
                "Last",
                last === undefined ? "None yet" : `${stampOf(last.at)} · ${bytesOf(last.bytes)}`,
              ],
              ["Next", `${stampOf(next)} · ${relative(next, now)}`],
              ["Kept", `${BACKUP_DAYS} days`],
              ["Key", "Its own"],
            ]}
          />
        </div>
      </div>
    </div>
  );
}

function ResourceRow({
  icon,
  title,
  line,
  value,
}: {
  icon: IconDefinition;
  title: string;
  line: string;
  value: string;
}) {
  return (
    <div className="fc-res-row">
      <Icon icon={icon} size={14} variant="mono" />
      <span className="fg-b-col">
        <b>{title}</b>
        <span className="fg-faint">{line}</span>
      </span>
      <span className="fg-mono">{value}</span>
      <NoLimit />
    </div>
  );
}

/** One line of Recent events. */
export interface HostingEvent {
  at: number;
  title: string;
  line: string;
  state: TimelineState;
}

/** The events of the Organization, newest first: its creation, its installs, its backups. */
export function eventsOf(org: HostingOrg, facts: HostingFactsView): HostingEvent[] {
  const slugOf = new Map(org.apps.map((a) => [a.app, a.slug]));
  const name = (app: string) => appName(app, slugOf.get(app) ?? app.split(".").pop() ?? app);
  const events: HostingEvent[] = [];
  for (const h of facts.history) {
    const at = Date.parse(h.at);
    if (Number.isNaN(at)) continue;
    const who = name(h.app);
    if (h.action === "live")
      events.push({
        at,
        title: h.first ? `${who} ${h.version} installed` : `${who} updated to ${h.version}`,
        line: isSystem(h.app) ? "System app, kept current by Forgeron" : "A new version went live",
        state: "done",
      });
    else if (h.action === "waiting-approval")
      events.push({
        at,
        title: `${who} ${h.version} waits for approval`,
        line: "It asks for more access than the version that runs",
        state: "current",
      });
    else if (h.action === "declined")
      events.push({
        at,
        title: `${who} ${h.version} declined`,
        line: "An admin declined it",
        state: "declined",
      });
    else if (h.action === "rollback")
      events.push({
        at,
        title: `${who} rolled back to ${h.version}`,
        line: "The previous version runs again",
        state: "done",
      });
    else if (h.action === "failed")
      events.push({
        at,
        title: `${who} ${h.version} did not start`,
        line: "The version that ran before keeps running",
        state: "declined",
      });
    else if (h.action === "removed")
      events.push({
        at,
        title: `${who} removed`,
        line: "Nothing of it runs, and it can be put back until its data is erased",
        state: "declined",
      });
    else if (h.action === "put-back")
      events.push({
        at,
        title: `${who} put back`,
        line: "It runs again, with its data",
        state: "done",
      });
    else if (h.action === "retention")
      events.push({
        at,
        title: `${who} keeps its data another time`,
        line: "The rows whose time is over are erased each night",
        state: "done",
      });
    else if (h.action === "hold" || h.action === "hold-ended")
      events.push({
        at,
        title: `${who} ${h.action === "hold" ? "holds a row" : "no longer holds a row"}`,
        line: h.action === "hold" ? "Nothing erases it meanwhile" : "It goes when its time is over",
        state: "done",
      });
    else if (h.action === "agreement" || h.action === "agreement-ended")
      events.push({
        at,
        title: `${who} ${h.action === "agreement" ? "agrees to" : "ends"} the use of protected fields`,
        line: h.action === "agreement" ? "The app opens them row by row" : "They stay closed",
        state: "done",
      });
    else if (h.action === "erased")
      events.push({
        at,
        title: `${who} erased`,
        line: "Its data is gone, and no backup brings it back",
        state: "done",
      });
  }
  for (const b of facts.backups)
    events.push({
      at: b.at,
      title: "Nightly backup",
      line: [
        bytesOf(b.bytes),
        b.apps === null ? null : plural(b.apps.length, "app"),
        b.files === null || b.files === 0 ? null : plural(b.files, "file"),
      ]
        .filter((x) => x !== null && x !== "—")
        .join(" · "),
      state: "done",
    });
  if (org.created !== undefined)
    events.push({
      at: org.created * 1000,
      title: `Organization created in ${REGIONS[org.region ?? "eu"].label}`,
      line: "Its server and its first apps were made",
      state: "done",
    });
  return events.sort((a, b) => b.at - a.at);
}

function Overview({ org, data, now }: { org: HostingOrg; data: HostingData; now: number }) {
  const facts = data.facts;
  const region = org.region ?? "eu";
  const info = REGIONS[region];
  const stored = storedOf(facts);
  const live = org.apps.filter((a) => a.live).length;
  const last = facts.backups[0];
  const events = eventsOf(org, facts).slice(0, 8);
  return (
    <div className="fc-stack">
      <RegionMap org={org} data={data} now={now} />
      <div className="fg-frame">
        <div className="fc-facts">
          {(
            [
              [
                "Region",
                <span key="r" className="fc-inline">
                  <Flag region={region} scale={1} /> {info.label}
                </span>,
              ],
              [
                "Guarantee",
                info.jurisdiction === undefined
                  ? "A preference, not a guarantee"
                  : "Kept inside it: stored and run there",
              ],
              ["Server", "One for this Organization"],
              [
                "Apps",
                org.apps.length === 0
                  ? "None installed"
                  : `${org.apps.length} installed, ${live === org.apps.length ? "all" : live} live`,
              ],
              [
                "Last backup",
                last === undefined ? "None yet" : `${stampOf(last.at)} · ${bytesOf(last.bytes)}`,
              ],
              ["Plan", "Preview, no limit yet"],
            ] as [string, ReactNode][]
          ).map(([k, v]) => (
            <div key={k} className="fc-fact">
              <span>{k}</span>
              <span>{v}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="fc-two">
        <Card>
          <CardHeader>
            <CardTitle>Resources</CardTitle>
            <CardDescription>
              What this Organization keeps. Limits come with the plans.
            </CardDescription>
          </CardHeader>
          <CardContent className="fc-res">
            <ResourceRow
              icon={Database01Icon}
              title="Databases"
              line="One per app, with the server's own"
              value={bytesOf(stored.databases + stored.server)}
            />
            <ResourceRow
              icon={Folder01Icon}
              title="Files"
              line={stored.files === 0 ? "No app keeps files yet" : "Kept by the apps"}
              value={bytesOf(stored.files)}
            />
            <ResourceRow
              icon={Shield01Icon}
              title="Backups"
              line={`${plural(facts.backups.length, "night")} kept, up to ${BACKUP_DAYS}`}
              value={bytesOf(stored.backups)}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Recent events</CardTitle>
            <CardDescription>Installs, updates and backups.</CardDescription>
          </CardHeader>
          <CardContent>
            <Timeline compact>
              {events.map((e, i) => (
                <TimelineItem
                  key={i}
                  state={e.state}
                  title={e.title}
                  meta={<span className="fg-faint">{stampOf(e.at)}</span>}
                >
                  {e.line === "" ? null : <span className="fg-faint">{e.line}</span>}
                </TimelineItem>
              ))}
            </Timeline>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

// ---- Apps ----

function Apps({ org, data }: { org: HostingOrg; data: HostingData }) {
  const facts = data.facts;
  const updated = new Map<string, number>();
  for (const h of facts.history) {
    const at = Date.parse(h.at);
    if (h.action === "live" && !Number.isNaN(at) && (updated.get(h.app) ?? 0) < at)
      updated.set(h.app, at);
  }
  return (
    <div className="fc-stack">
      <p className="fg-muted">
        Each app runs on its own host, next to the Organization server, with its own database and
        files. Versions change in Updates. Open an app to see what reaches it and what it uses.
      </p>
      {org.apps.length === 0 ? (
        <Empty
          stamp="marketplace"
          title="No app yet"
          text="An app installed from the Marketplace, or deployed with stackforge deploy, runs here."
        />
      ) : (
        <Grid
          head={["App", "Version", "State", "Database", "Files", "Updated", "Address"]}
          rows={org.apps.map((a) => {
            const f = facts.apps.find((x) => x.app === a.app);
            const address = appAddress(org, a, f?.paths ?? []);
            return [
              <span key="n" className="fc-inline">
                <AppMark
                  app={{ name: appName(a.app, a.slug) }}
                  size={20}
                  system={isSystem(a.app)}
                />
                <a href={hostingAppPath(org.handle, a.slug)}>
                  <b>{appName(a.app, a.slug)}</b>
                </a>
                {isSystem(a.app) ? <Badge tone="neutral">System</Badge> : null}
              </span>,
              <Mono key="v">{a.version ?? "—"}</Mono>,
              a.live ? (
                <Status key="s" tone="success" label="Live" />
              ) : a.pending ? (
                <Status key="s" tone="warning" label="Waiting for approval" />
              ) : (
                <Status key="s" tone="neutral" label="Waiting for a version" />
              ),
              <Mono key="d">{bytesOf(f?.database ?? null)}</Mono>,
              <Mono key="f">{bytesOf(f?.files ?? null)}</Mono>,
              updated.has(a.app) ? stampOf(updated.get(a.app) ?? 0) : "—",
              <span key="a" className="fg-mono fg-faint">
                {address.host}
                {address.path === "/" ? "" : address.path}
              </span>,
            ];
          })}
        />
      )}
    </div>
  );
}

// ---- Domains ----

function Domains({ org, data }: { org: HostingOrg; data: HostingData }) {
  const domain = hostOf(org.signIn).slice(org.handle.length + 1);
  return (
    <div className="fc-stack">
      <Card>
        <CardHeader>
          <CardTitle>Organization address</CardTitle>
          <CardDescription>Where members sign in. Every app signs in through it.</CardDescription>
        </CardHeader>
        <CardContent className="fc-stack-s">
          <Mono>{org.signIn}</Mono>
          <span className="fc-meta">
            <Status tone="success" label="Active" />
            <span className="fg-faint">·</span>
            <Icon icon={LockIcon} size={12} variant="mono" />
            <span>Certificate covered by {domain}, renewed for you</span>
          </span>
        </CardContent>
      </Card>
      {org.apps.length === 0 ? null : (
        <Grid
          head={["App", "Address", "State", "Certificate"]}
          rows={org.apps.map((a) => {
            const address = appAddress(org, a, data.facts.apps.find((x) => x.app === a.app)?.paths);
            return [
              <span key="n" className="fc-inline">
                <AppMark
                  app={{ name: appName(a.app, a.slug) }}
                  size={20}
                  system={isSystem(a.app)}
                />
                <b>{appName(a.app, a.slug)}</b>
              </span>,
              <Mono key="a">
                {address.host}
                {address.path === "/" ? "" : address.path}
              </Mono>,
              a.live ? (
                <Status key="s" tone="success" label="Active" />
              ) : (
                <Status key="s" tone="neutral" label="Waiting for a version" />
              ),
              <span key="c" className="fg-faint">
                Covered
              </span>,
            ];
          })}
        />
      )}
      <Card className="fc-soon-card">
        <CardHeader>
          <span className="fc-inline">
            <CardTitle>Your own domain</CardTitle>
            <SoonBadge />
          </span>
          <CardDescription>
            Point a domain you own at this Organization: members sign in at your address, apps live
            under it.
          </CardDescription>
        </CardHeader>
        <CardContent className="fc-stack-s">
          <div className="fg-b-row">
            <Input
              className="fg-grow"
              placeholder="apps.yourcompany.com"
              aria-label="Your own domain"
              disabled
              mono
            />
            <Button size="sm" variant="secondary" disabled>
              Add domain
            </Button>
          </div>
          <span className="fg-faint">
            One CNAME record, checked every minute. The certificate is issued for you.
          </span>
        </CardContent>
      </Card>
    </div>
  );
}

// ---- Backups ----

function Backups({ org, data, now }: { org: HostingOrg; data: HostingData; now: number }) {
  const region = org.region ?? "eu";
  const next = nextBackupAt(org.handle, now);
  const backups = data.facts.backups;
  return (
    <div className="fc-stack">
      <div className="fc-two fc-two-b">
        {backups.length === 0 ? (
          <Empty
            stamp="backups"
            title="No backup yet"
            text={`The first one is taken tonight, between 01:00 and 04:00 UTC (${stampOf(next)}).`}
          />
        ) : (
          <Grid
            head={["Taken (UTC)", "Size", "Holds", ""]}
            rows={backups.map((b) => [
              <b key="t">{stampOf(b.at)}</b>,
              <Mono key="s">{bytesOf(b.bytes)}</Mono>,
              <span key="h" className="fg-faint">
                {b.apps === null
                  ? "—"
                  : [
                      plural(b.apps.length, "app"),
                      b.files === null || b.files === 0 ? null : plural(b.files, "file"),
                    ]
                      .filter((x) => x !== null)
                      .join(" · ")}
              </span>,
              <span key="r" className="fc-inline fc-end">
                <Button size="sm" variant="ghost" disabled>
                  Restore
                </Button>
                <SoonBadge />
              </span>,
            ])}
          />
        )}
        <div className="fc-stack-s">
          <Card>
            <CardHeader>
              <CardTitle>Every night</CardTitle>
              <CardDescription>Taken while nobody works, kept {BACKUP_DAYS} days.</CardDescription>
            </CardHeader>
            <CardContent className="fc-node-rows">
              <Row k="Runs" v="Each night, 01:00 to 04:00 UTC" />
              <Row k="Next" v={`${stampOf(next)} · ${relative(next, now)}`} />
              <Row k="Keeps" v={`${BACKUP_DAYS} days, then deleted`} />
              <Row k="Holds" v="People, teams, apps, their data and files" />
              <Row k="Sealed" v="With a key of this Organization only" />
              <Row
                k="Where"
                v={
                  <span className="fc-inline">
                    <Flag region={region} scale={1} /> {REGIONS[region].label}
                  </span>
                }
              />
            </CardContent>
          </Card>
          <Card className="fc-soon-card">
            <CardHeader>
              <span className="fc-inline">
                <CardTitle>Full export</CardTitle>
                <SoonBadge />
              </span>
              <CardDescription>Everything, in open formats, whenever you want it.</CardDescription>
            </CardHeader>
            <CardContent>
              <Button size="sm" variant="secondary" disabled>
                Download an export
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
      <Alert tone="neutral" title="Restoring puts the whole Organization back as it was.">
        <SoonBadge /> People, teams, apps and their data will return to that night; what changed
        since is lost. It will ask for your passkey, and be written in the audit log. Until then a
        restore is made by Forgeron support.
      </Alert>
    </div>
  );
}

// ---- the technical detail of one app ----

interface Item {
  id: string;
  icon: IconDefinition;
  title: string;
  sub: string;
  /** The rows shown in the box and, with `more`, in the card below the map. */
  rows: [string, ReactNode][];
  more?: [string, ReactNode][];
}

const WAY: Record<string, string> = { web: "web", api: "api", mcp: "ai", cli: "cli" };

/** The boxes of the map, read from what the installed version declares. */
function itemsOf(
  facts: AppFactsView,
  address: { host: string; path: string; url: string },
): { entries: Item[]; resources: Item[]; unused: string[] } {
  const live = facts.live;
  const entries: Item[] = [];
  const resources: Item[] = [];
  const unused: string[] = [];
  if (live === null) return { entries, resources, unused };
  const outline = live.outline;
  const has = (kind: string) => live.resources.some((r) => r.kind === kind);
  const addr = `${address.host}${address.path === "/" ? "" : address.path}`;

  entries.push({
    id: "pages",
    icon: Globe02Icon,
    title: "Pages",
    sub: addr,
    rows:
      outline === null
        ? [["Address", <Mono key="a">{addr}</Mono>]]
        : [
            ["Pages", String(outline.pages.length)],
            ["Who", "Members with access"],
          ],
    more: [
      ["Address", <Mono key="u">{address.url}</Mono>],
      ["Certificate", "Covered, renewed for you"],
      ...(outline?.pages ?? []).map((p): [string, ReactNode] => [
        p.title,
        <span key={p.name} className="fg-mono">
          {p.path} · {p.access}
        </span>,
      ]),
    ],
  });
  if (outline === null) {
    // Versions received before the console kept an outline: said, not guessed.
  } else {
    if (outline.actions.length > 0) {
      const ways = [...new Set(outline.actions.flatMap((a) => a.interfaces))].map(
        (w) => WAY[w] ?? w,
      );
      const writes = outline.actions.filter((a) => a.effect === "write");
      entries.push({
        id: "actions",
        icon: File01Icon,
        title: "Actions",
        sub: ways.length === 0 ? "No interface" : ways.join(", "),
        rows: [
          ["Actions", String(outline.actions.length)],
          ["Through", ways.length === 0 ? "—" : ways.join(" · ")],
        ],
        more: [
          ["Read", String(outline.actions.length - writes.length)],
          [
            "Write",
            `${writes.length}${writes.filter((a) => a.confirm).length === 0 ? "" : `, ${writes.filter((a) => a.confirm).length} ask to confirm`}`,
          ],
          ["Rights", "Those of the person, checked by the Organization server"],
          ...outline.actions.map((a): [string, ReactNode] => [
            a.name,
            <span key={a.name} className="fg-faint">
              {a.effect} · {a.interfaces.map((w) => WAY[w] ?? w).join(" ")}
            </span>,
          ]),
        ],
      });
    } else unused.push("Actions");
    if (outline.views.length > 0)
      entries.push({
        id: "views",
        icon: File01Icon,
        title: "AI views",
        sub: "Cards and panels in chat",
        rows: outline.views.slice(0, 3).map((v): [string, ReactNode] => [v.title, v.kind]),
        more: outline.views.slice(3).map((v): [string, ReactNode] => [v.title, v.kind]),
      });
    else unused.push("AI views");
  }
  if (live.crons.length > 0)
    entries.push({
      id: "jobs",
      icon: File01Icon,
      title: "Scheduled jobs",
      sub: "Run by the app's host",
      rows: [["Jobs", String(live.crons.length)]],
      more: live.crons.map((c): [string, ReactNode] => [
        c.name,
        <span key={c.name} className="fg-mono">
          {c.cron} · {c.timezone}
        </span>,
      ]),
    });
  else unused.push("Scheduled jobs");
  const handlers = outline?.handlers ?? [];
  const offered = live.bridges.provides;
  if (handlers.length > 0 || offered.length > 0 || live.bridges.consumes.length > 0)
    entries.push({
      id: "events",
      icon: File01Icon,
      title: "From other apps",
      sub: "Events and bridges",
      rows: [
        ["Event handlers", handlers.length === 0 ? "None" : String(handlers.length)],
        ["Bridges offered", offered.length === 0 ? "None" : String(offered.length)],
      ],
      more: [
        ...handlers.map((h): [string, ReactNode] => [
          h.event,
          <span key={h.name} className="fg-faint">
            {h.from === undefined ? "" : `from ${h.from} · `}
            {h.mode}
          </span>,
        ]),
        ...offered.map((b): [string, ReactNode] => ["Offers", <Mono key={b}>{b}</Mono>]),
        ...live.bridges.consumes.map((b): [string, ReactNode] => [
          "Uses",
          <Mono key={b}>{b}</Mono>,
        ]),
      ],
    });
  else unused.push("Bridges to other apps");

  if (has("database"))
    resources.push({
      id: "db",
      icon: Database01Icon,
      title: "Database",
      sub: "Its own, on its host",
      rows: [
        ["Size", bytesOf(facts.sizes === null ? null : facts.sizes.database + facts.sizes.host)],
      ],
      more: [
        ["In backups", "Every night"],
        ["Limit", "No limit yet"],
      ],
    });
  else unused.push("Database");
  if (has("blob"))
    resources.push({
      id: "files",
      icon: Folder01Icon,
      title: "Files",
      sub: "Kept apart from its database",
      rows: [["Stored", bytesOf(facts.sizes === null ? null : facts.sizes.files)]],
      more: [
        ...(live.files === null
          ? []
          : ([
              ["Largest file", bytesOf(live.files.maxBytes)],
              ["Types", <Mono key="t">{live.files.types.join(", ")}</Mono>],
            ] as [string, ReactNode][])),
        ["In backups", "Every night"],
        ["Limit", "No limit yet"],
      ],
    });
  else unused.push("Files");
  if (has("kv"))
    resources.push({
      id: "kv",
      icon: Database01Icon,
      title: "Cache",
      sub: "Its own, on its host",
      rows: [["Kept", "With its data"]],
    });
  else unused.push("Cache");
  if (has("queue"))
    resources.push({
      id: "queue",
      icon: Database01Icon,
      title: "Queue",
      sub: "Work done after a request",
      rows: [["Kept", "With its data"]],
    });
  else unused.push("Queue");
  if (live.realtime.length > 0)
    resources.push({
      id: "realtime",
      icon: Globe02Icon,
      title: "Realtime",
      sub: "Live pages and presence",
      rows: [["Channels", String(live.realtime.length)]],
      more: live.realtime.map((c): [string, ReactNode] => [
        c.name,
        c.presence ? "With presence" : "No presence",
      ]),
    });
  else unused.push("Realtime");
  const secrets = outline?.secrets ?? [];
  const personal = outline?.personSecrets ?? [];
  if (secrets.length + personal.length > 0)
    resources.push({
      id: "secrets",
      icon: Key01Icon,
      title: "Secrets",
      sub: "Names only: a value is never shown",
      rows: [
        ["Of the Organization", String(secrets.length)],
        ["Of each person", String(personal.length)],
      ],
      more: [
        ...secrets.map((n): [string, ReactNode] => [n, "Set by an admin"]),
        ...personal.map((n): [string, ReactNode] => [n, "Given by each person"]),
      ],
    });
  else if (outline !== null) unused.push("Secrets");
  if ((outline?.schedules ?? []).length > 0)
    resources.push({
      id: "timers",
      icon: File01Icon,
      title: "Timers",
      sub: "Set by the app itself",
      rows: [["Timers", String((outline?.schedules ?? []).length)]],
      more: (outline?.schedules ?? []).map((n): [string, ReactNode] => [n, "Named timer"]),
    });
  const permissions = Object.entries(live.permissions);
  resources.push({
    id: "perms",
    icon: Shield01Icon,
    title: "Permissions",
    sub: "Granted by an admin, at install",
    rows: [
      ["Granted", String(permissions.length)],
      [
        "Sensitive",
        String(
          permissions.filter(([, p]) => p.level === "sensitive" || p.level === "system").length,
        ),
      ],
    ],
    more: permissions.map(([id, p]): [string, ReactNode] => [
      id,
      <span key={id} className="fg-faint">
        {p.level ?? ""}
        {p.why === undefined ? "" : ` · ${p.why}`}
        {p.targets === undefined ? "" : ` · ${p.targets.join(", ")}`}
      </span>,
    ]),
  });
  return { entries, resources, unused };
}

/** A box of the map: a link to `?item=<id>`, lit when it is the one open. */
function Box({ item, href, on }: { item: Item; href: string; on: boolean }) {
  return (
    <a
      className={`fg-slab fc-node fc-click${on ? " fc-on" : ""}`}
      href={`${href}?item=${item.id}#pick`}
      {...(on ? { "aria-current": "true" as const } : {})}
    >
      <div className="fc-node-h">
        <Icon icon={item.icon} size={14} variant="mono" />
        <b>{item.title}</b>
      </div>
      <span className="fg-faint fc-node-sub">{item.sub}</span>
      {item.rows.length === 0 ? null : (
        <div className="fc-node-rows">
          {item.rows.map(([k, v]) => (
            <Row key={k} k={k} v={v} />
          ))}
        </div>
      )}
    </a>
  );
}

function AppDetailPage({
  org,
  facts,
  data,
}: {
  org: HostingOrg;
  facts: AppFactsView | null;
  data: HostingData;
}) {
  const base = `/orgs/${org.handle}`;
  const found = facts === null ? undefined : org.apps.find((a) => a.app === facts.app);
  if (facts === null || found === undefined)
    return (
      <div className="fc-page">
        <Empty
          stamp="page-not-found"
          title="No such app"
          text="This Organization has no app at this address."
          action={<LinkKey href={`${base}/hosting/apps`}>All apps</LinkKey>}
        />
      </div>
    );
  const here = hostingAppPath(org.handle, facts.slug);
  const address = appAddress(org, found, facts.paths);
  const name = facts.live?.name ?? appName(found.app, found.slug);
  const system = isSystem(found.app);
  const region = org.region ?? "eu";
  const { entries, resources, unused } = itemsOf(facts, address);
  const all = [...entries, ...resources];
  const chosen = data.item === undefined ? undefined : all.find((i) => i.id === data.item);
  const live = facts.live;
  const state = found.live ? (
    <Status tone="success" label="Live" />
  ) : found.pending ? (
    <Status tone="warning" label="Waiting for approval" />
  ) : (
    <Status tone="neutral" label="Waiting for a version" />
  );
  const mark = <AppMark app={{ name }} size={18} system={system} />;
  return (
    <div className="fc-page">
      <div>
        <Button href={`${base}/hosting/apps`} size="sm" variant="ghost">
          <Icon icon={ArrowLeft01Icon} size={12} variant="mono" />
          Apps
        </Button>
      </div>
      <div className="fc-head">
        <AppMark app={{ name }} size={36} system={system} />
        <div className="fg-b-col fg-grow">
          <h2 className="fg-b-h2">
            {name}{" "}
            {found.version === null ? null : (
              <span className="fg-mono fg-faint fc-ver">{found.version}</span>
            )}
          </h2>
          <span className="fc-meta">
            {state}
            <span className="fg-faint">·</span>
            <Flag region={region} scale={1} />
            <span>{REGIONS[region].label}</span>
            <span className="fg-faint">·</span>
            <Mono>
              {address.host}
              {address.path === "/" ? "" : address.path}
            </Mono>
          </span>
        </div>
        <Button href={`${base}/logs`} size="sm" variant="ghost">
          Logs
        </Button>
        <Button href={address.url} size="sm" variant="secondary">
          Open
          <Icon icon={ArrowUpRight01Icon} size={12} variant="mono" />
        </Button>
      </div>

      {live === null ? (
        <Empty
          stamp="builds"
          title="No version yet"
          text="This app is installed but has no version running. Its map shows here once one is live."
        />
      ) : (
        <div className="fc-map">
          <div className="fc-map-h">
            <b>How it runs</b>
            <span className="fg-faint">What reaches it, the app, what it uses. Open a box.</span>
          </div>
          <div className="fc-map-g">
            <div className="fc-col">
              <span className="fc-col-t fg-faint">Entry points</span>
              {entries.map((i) => (
                <Box key={i.id} item={i} href={here} on={data.item === i.id} />
              ))}
              {live.outline === null ? (
                <div className="fc-unused fg-faint">
                  Its pages and actions are listed from its next version: this one was received
                  before they were recorded.
                </div>
              ) : null}
            </div>
            <Arrow />
            <div className="fc-col">
              <span className="fc-col-t fg-faint">The app</span>
              <a
                className={`fg-slab fc-node fc-click${chosen === undefined ? " fc-on" : ""}`}
                href={`${here}#pick`}
              >
                <div className="fc-node-h">
                  {mark}
                  <b>{name}</b>
                  <span className="fg-mono fg-faint">{live.version}</span>
                  <span className="fg-grow" />
                  {state}
                </div>
                <span className="fg-faint fc-node-sub">
                  Its own host, next to the Organization server
                </span>
                <div className="fc-node-rows">
                  <Row k="Trust" v={live.trust === null ? "—" : live.trust} />
                  <Row
                    k="Region"
                    v={
                      <span className="fc-inline">
                        <Flag region={region} scale={1} /> {REGIONS[region].label}
                      </span>
                    }
                  />
                  <Row k="Access" v={live.profiles.length === 0 ? "—" : live.profiles.join(", ")} />
                </div>
              </a>
            </div>
            <Arrow />
            <div className="fc-col">
              <span className="fc-col-t fg-faint">Resources</span>
              {resources.map((i) => (
                <Box key={i.id} item={i} href={here} on={data.item === i.id} />
              ))}
              {unused.length === 0 ? null : (
                <div className="fc-unused fg-faint">
                  <b>Not used:</b> {unused.join(", ")}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <Card className="fc-pick" id="pick">
        {chosen !== undefined ? (
          <>
            <CardHeader>
              <span className="fc-inline">
                <Icon icon={chosen.icon} size={14} variant="mono" />
                <CardTitle>{chosen.title}</CardTitle>
              </span>
              <CardDescription>{chosen.sub}</CardDescription>
            </CardHeader>
            <CardContent className="fc-node-rows">
              {[...chosen.rows, ...(chosen.more ?? [])].map(([k, v], i) => (
                <Row key={`${k}${i}`} k={k} v={v} />
              ))}
            </CardContent>
          </>
        ) : (
          <>
            <CardHeader>
              <CardTitle>
                {name} {live?.version ?? ""}
              </CardTitle>
              <CardDescription>
                The running version. What it does and who may use it are on its page in Apps.
              </CardDescription>
            </CardHeader>
            <CardContent className="fc-node-rows">
              <Row k="Sealed by" v={live === null ? "—" : live.sealedBy.join(", ") || "—"} />
              <Row k="Received" v={live === null ? "—" : stampOf(live.receivedAt)} />
              <Row
                k="This version since"
                v={live === null || live.liveSince === null ? "—" : stampOf(live.liveSince)}
              />
              <Row k="Host" v="Its own, next to the Organization server" />
              <Row k="In backups" v="Every night, with its data" />
              {facts.pending === null ? null : (
                <Row k="Waiting" v={`${facts.pending}, for an admin`} />
              )}
            </CardContent>
          </>
        )}
      </Card>

      <div className="fc-two">
        <Card>
          <CardHeader>
            <CardTitle>Versions</CardTitle>
            <CardDescription>Updates are approved in Updates.</CardDescription>
          </CardHeader>
          <CardContent>
            {facts.versions.length === 0 ? (
              <span className="fg-faint">No version yet.</span>
            ) : (
              facts.versions.map((v) => (
                <div key={`${v.version}${v.at}`} className="fc-ver-row">
                  <Mono>{v.version}</Mono>
                  <span className="fg-faint">{stampOf(v.at)}</span>
                  {v.live ? (
                    <Badge tone="success" dot>
                      Current
                    </Badge>
                  ) : (
                    <span className="fc-inline">
                      Roll back <SoonBadge />
                    </span>
                  )}
                </div>
              ))
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Last 24 hours</CardTitle>
            <CardDescription>
              Requests, errors and response times are not counted yet. What the app wrote is in
              Logs.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <LinkKey href={`${base}/logs`}>Open in Logs</LinkKey>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
