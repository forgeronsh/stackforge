import type { GuestLink } from "@stackforge/host-core";

import { MAIN_INSTANCE, instanceOf } from "./address.ts";

/** Who a request is for, as an app reads it. */
/** What the directory says of a person. */
export interface PersonAbout {
  name: string;
  teams: string[];
  locale: string | null;
  timeZone: string | null;
}

/**
 * The `x-stackforge-actor` of a person, as the self-hosted server writes it: who `ctx.person` is.
 * A header holds ASCII only, so a name keeps its accents as JSON escapes.
 */
export function actorHeader(p: {
  id: string;
  levels: string[];
  assurance: unknown;
  about?: PersonAbout;
}): string {
  return JSON.stringify({
    kind: "user",
    id: p.id,
    name: p.about?.name ?? p.id,
    teams: p.about?.teams ?? [],
    locale: p.about?.locale ?? null,
    time_zone: p.about?.timeZone ?? null,
    levels: p.levels,
    assurance: p.assurance,
  }).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * The `x-stackforge-actor` of a machine. It has no `id`, on purpose: an app built before machines
 * reads any actor with an `id` as a person, and refuses one without.
 */
export const machineHeader = (m: { id: string; name: string; levels: string[] }): string =>
  JSON.stringify({ kind: "machine", machine: m.id, name: m.name, levels: m.levels });

/** Somebody who is no member: a guest, or a visitor nobody signed in, with the link they hold. */
export interface Outsider {
  kind: "anyone" | "guest";
  id: string;
  link?: GuestLink;
}

/** The `x-stackforge-actor` of an outsider. */
export const outsiderHeader = ({ kind, id, link }: Outsider): string =>
  JSON.stringify({ kind, id, levels: [], link }).replace(
    /[^\x20-\x7e]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

/** Which instance the app runs in, for `ctx.instance`: said beside the main one only. */
export const instanceHeader = (address: string): Record<string, string> => {
  const name = instanceOf(address);
  return name === MAIN_INSTANCE ? {} : { "x-stackforge-instance": name };
};
