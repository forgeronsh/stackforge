// What the pages of the hub share and that draws nothing: its addresses, the apps' colours.
import type { LauncherApp } from "@stackforge/sdk/pages";
import type { AppTone } from "@stackforge/ui/blocks/app-tiles";

const PAGES = /^\/(apps|notifications|account(\/(sessions|claude|keys))?)?$/;

/**
 * The hub's page an address leads to; null when it leads elsewhere. The Organization's address is
 * shared: `/admin` there is another app, which the browser opens itself.
 */
export function pageOfHub(href: string, origin: string): string | null {
  const url = new URL(href, origin);
  return url.origin === origin && PAGES.test(url.pathname) ? url.pathname + url.search : null;
}

const TONES: Record<string, AppTone> = {
  tasks: "orange",
  requests: "orange",
  knowledge: "green",
  notes: "green",
  helpdesk: "blue",
  people: "blue",
  crm: "pink",
};

/** The colour of an app's grain; an app of the Organization's own has a grey one. */
export const toneOf = (id: string): AppTone => TONES[id] ?? "grey";

/** The Marketplace: a page of Administration, open to everyone; members ask for an app there. */
export function marketplaceOf(apps: ReadonlyArray<LauncherApp>): string | null {
  const admin = apps.find((app) => app.id === "admin");
  return admin ? `${admin.url.replace(/\/$/, "")}/marketplace` : null;
}

/** The apps whose name or line holds the text. */
export function findApps<T extends { name: string; summary?: string | null }>(
  apps: ReadonlyArray<T>,
  text: string,
): T[] {
  const wanted = text.trim().toLowerCase();
  return apps.filter((app) => `${app.name} ${app.summary ?? ""}`.toLowerCase().includes(wanted));
}
