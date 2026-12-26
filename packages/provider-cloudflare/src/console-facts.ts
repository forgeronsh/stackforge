/**
 * What the server of an Organization reports, as the console's pages read it, and the few words
 * drawn from it: sizes, dates, names, addresses, and what happened lately. No drawing here.
 */
import { REGIONS, type Region } from "./region.ts";
import type { StampName } from "./stamps.tsx";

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
    /** Nothing of it answers, its data stays: who paused it, and what they said. */
    paused?: { by: "forgeron" | "organization"; message: string | null };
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

/** The apps every Organization has: the console names them apart. */
export const HUB_APP = "forgeron.hub";
export const ADMIN_APP = "forgeron.admin";
export const isSystem = (app: string) => app === HUB_APP || app === ADMIN_APP;

/** The Stamp of an app: Forgeron's own have theirs, any other the Marketplace's. */
const APP_STAMPS: Record<string, StampName> = {
  [HUB_APP]: "hub",
  [ADMIN_APP]: "administration",
  "forgeron.tasks": "tasks",
  "forgeron.knowledge": "knowledge",
  "forgeron.people": "people",
  "forgeron.requests": "requests",
  "forgeron.crm": "crm",
  "forgeron.helpdesk": "helpdesk",
};
export const appStamp = (app: string): StampName => APP_STAMPS[app] ?? "marketplace";

/** What an app is called: its slug, but for the two system apps. */
export function appName(app: string, slug: string = app.split(".").pop() ?? app): string {
  if (app === HUB_APP) return "Hub";
  if (app === ADMIN_APP) return "Administration";
  return slug.charAt(0).toUpperCase() + slug.slice(1).replaceAll("-", " ");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n: number) => String(n).padStart(2, "0");

/** `Dec 20` in UTC. */
export function dayOf(time: number | string): string {
  const d = new Date(time);
  return Number.isNaN(d.getTime()) ? "" : `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** `12:31` in UTC. */
function clockOf(time: number | string): string {
  const d = new Date(time);
  return Number.isNaN(d.getTime()) ? "" : `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}

/** `Dec 20, 12:31` in UTC. */
export function stampOf(time: number | string): string {
  const day = dayOf(time);
  return day === "" ? "" : `${day}, ${clockOf(time)}`;
}

/** 0 B, 212 KB, 6.8 MB; a size nobody measured is said in a word. */
export function bytesOf(n: number | null): string {
  if (n === null) return "Not measured";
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

/** `in 13 h`, `9 h ago`, `just now`. */
export function relative(time: number, now: number): string {
  const seconds = Math.round(Math.abs(time - now) / 1000);
  if (seconds < 60) return time > now ? "in a minute" : "just now";
  const span =
    seconds < 3600
      ? `${Math.floor(seconds / 60)} min`
      : seconds < 86_400
        ? `${Math.floor(seconds / 3600)} h`
        : `${Math.floor(seconds / 86_400)} d`;
  return time > now ? `in ${span}` : `${span} ago`;
}

/** 12 s, 1 min 05 s, 340 ms. */
export function duration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)} s`;
  if (seconds < 60) return `${Math.round(seconds)} s`;
  return `${Math.floor(seconds / 60)} min ${two(Math.round(seconds % 60))} s`;
}

export const count = (n: number) => n.toLocaleString("en-US");
export const plural = (n: number, one: string, many = `${one}s`) =>
  `${count(n)} ${n === 1 ? one : many}`;

/** The host of an address: `acme.forgeron.run`. */
export const hostOf = (url: string) => new URL(url).host;

/** Where an app opens: the system apps on the Organization's own address, at a path of it. */
export function appAddress(
  org: Pick<HostingOrg, "signIn">,
  app: HostingOrg["apps"][number],
  paths: readonly string[] = [],
): { text: string; url: string } {
  const path = paths[0];
  if (path === undefined) return { text: hostOf(app.url), url: app.url };
  return { text: `${hostOf(org.signIn)}${path === "/" ? "" : path}`, url: `${org.signIn}${path}` };
}

/** How much the Organization keeps, in bytes, by kind. */
export function storedOf(facts: HostingFactsView) {
  const databases = facts.apps.reduce((total, a) => total + (a.database ?? 0), 0);
  const files = facts.apps.reduce((total, a) => total + (a.files ?? 0), 0);
  return { databases, files, server: facts.server, all: databases + files + facts.server };
}

/** Why a paused app does not answer, for its owner. */
export const pauseLine = (paused: { by: string; message: string | null }): string =>
  paused.message ??
  (paused.by === "forgeron"
    ? "Forgeron stopped this version. It runs again from a safe version."
    : "Paused by this Organization. Its data stays.");

/** One line of what happened lately. */
export interface HostingEvent {
  at: number;
  title: string;
  line?: string;
  stamp: StampName;
}

/** The events of the Organization, newest first: its creation, its installs, its backups. */
export function eventsOf(org: HostingOrg, facts: HostingFactsView): HostingEvent[] {
  const slugOf = new Map(org.apps.map((a) => [a.app, a.slug]));
  const said: Record<string, string> = {
    live: "is live",
    "waiting-approval": "is waiting for approval",
    declined: "was declined",
    rollback: "is live again",
    failed: "did not start",
  };
  // What happens to an app as a whole: no version to name.
  const whole: Record<string, [words: string, line: string]> = {
    removed: ["was removed", "Nothing of it runs. It can be put back until its data is erased."],
    "put-back": ["was put back", "It runs again, with its data."],
    erased: ["was erased", "Its data is gone, and no backup brings it back."],
    retention: [
      "keeps its data another time",
      "The rows whose time is over are erased each night.",
    ],
    hold: ["holds a row", "Nothing erases it meanwhile."],
    "hold-ended": ["no longer holds a row", "It goes when its time is over."],
    agreement: ["may open protected fields", "The app opens them row by row."],
    "agreement-ended": ["no longer opens protected fields", "They stay closed."],
  };
  const events: HostingEvent[] = [];
  for (const h of facts.history) {
    const at = Date.parse(h.at);
    if (Number.isNaN(at)) continue;
    const name = appName(h.app, slugOf.get(h.app));
    const change = whole[h.action];
    if (change !== undefined) {
      const [words, line] = change;
      events.push({ at, title: `${name} ${words}`, line, stamp: appStamp(h.app) });
      continue;
    }
    const words = said[h.action];
    if (words === undefined) continue;
    events.push({
      at,
      title: `${name} ${h.version} ${h.action === "live" && h.first ? "is installed" : words}`,
      stamp: appStamp(h.app),
    });
  }
  for (const b of facts.backups)
    events.push({
      at: b.at,
      title: b.apps === null ? "Backup" : `Backup of ${plural(b.apps.length, "app")}`,
      ...(b.bytes === null ? {} : { line: bytesOf(b.bytes) }),
      stamp: "backups",
    });
  if (org.created !== undefined)
    events.push({
      at: org.created * 1000,
      title: "Organization created",
      line: REGIONS[org.region ?? "eu"].label,
      stamp: "welcome",
    });
  return events.sort((a, b) => b.at - a.at);
}
