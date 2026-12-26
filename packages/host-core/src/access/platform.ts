/**
 * What a person may do on the platform itself: administer the Organization, its people and its
 * apps. The same catalog and rules as sf-core::access::platform (fixtures/access/parity.json,
 * `platform`): each permission is atomic, a write implies its read, a team is given some of
 * them, and a person holds the union of their teams'. Using an app is not here (see `app.ts`).
 */
import { ADMIN_TEAM, DEVELOPER_TEAM } from "./subject.ts";

/** Every permission, including the ones to come: what the admin team holds. */
export const ALL = "*";

export interface PlatformPermission {
  name: string;
  label: string;
  description: string;
  /** The permissions it gives too. A write gives its read. */
  implies: readonly string[];
}

const p = (
  name: string,
  label: string,
  description: string,
  implies: readonly string[] = [],
): PlatformPermission => ({ name, label, description, implies });

/** The platform catalog, in the order the console shows it. */
export const PLATFORM_PERMISSIONS: readonly PlatformPermission[] = [
  p(
    "apps.read",
    "See apps",
    "Open Administration, Apps: every app, its versions, logs and database schema.",
  ),
  p(
    "apps.write",
    "Build apps",
    "Deploy apps and development versions, and change an app's settings.",
    ["apps.read"],
  ),
  p("apps.publish", "Publish apps", "Make a version the one people use, or roll it back.", [
    "apps.read",
  ]),
  p(
    "apps.approve",
    "Approve what apps ask for",
    "Approve the permissions, data domains, secrets and connectors an app asks for, and revoke them.",
    ["apps.read"],
  ),
  p("apps.data", "Query app data", "Run queries on an app's database.", ["apps.read"]),
  p("apps.secrets", "Set app secrets", "Set and reseal the secrets an app runs with.", [
    "apps.read",
  ]),
  p("apps.delete", "Delete apps", "Delete an app for good: its versions, data and access.", [
    "apps.read",
  ]),
  p("access.read", "See access", "See who may use each app, and with which profile.", [
    "apps.read",
  ]),
  p(
    "access.write",
    "Give access",
    "Change which teams may use an app, and with which profile or levels.",
    ["access.read"],
  ),
  p(
    "members.read",
    "See members",
    "See the members, the pending invitations and who joins by domain.",
  ),
  p(
    "members.write",
    "Manage members",
    "Invite and remove members, set who joins by domain, end a person's sessions.",
    ["members.read"],
  ),
  p(
    "teams.write",
    "Manage teams",
    "Create, rename and delete teams, and change who is in them and what they may do, within what you may do yourself.",
    ["members.read"],
  ),
  p(
    "marketplace.read",
    "See marketplaces",
    "Browse the Organization's marketplaces and their apps.",
  ),
  p(
    "marketplace.write",
    "Manage marketplaces",
    "Add and remove marketplaces, and install their apps.",
    ["marketplace.read", "apps.write"],
  ),
  p("settings.read", "See settings", "See the Organization's settings: general, sign-in, domains."),
  p(
    "settings.write",
    "Change settings",
    "Change the Organization's settings: sign-in and company sign-in, domains, connector clients.",
    ["settings.read"],
  ),
  p("audit.read", "Read the audit log", "Read every change made on the Organization, and by whom."),
  p("usage.read", "See usage", "See the Organization's usage and seats."),
];

const BY_NAME = new Map(PLATFORM_PERMISSIONS.map((permission) => [permission.name, permission]));

/** A team built into every Organization. */
export interface BuiltInTeam {
  id: string;
  name: string;
  description: string;
  permissions: readonly string[];
  /** The admin team always holds every permission, `*`: it cannot be changed. */
  locked: boolean;
}

export const BUILT_IN_TEAMS: readonly BuiltInTeam[] = [
  {
    id: ADMIN_TEAM,
    name: "Admins",
    description: "Administer the Organization: every permission, now and to come.",
    permissions: [ALL],
    locked: true,
  },
  {
    id: DEVELOPER_TEAM,
    name: "Developers",
    description: "Build, deploy and publish the Organization's apps.",
    permissions: ["apps.write", "apps.publish", "apps.data", "access.read", "marketplace.read"],
    locked: false,
  },
];

/**
 * What grants give: each one, what it implies, and so on; `*` gives the whole catalog. A name
 * the catalog does not know gives nothing (a permission that was removed). Sorted by name.
 */
export function expandPlatform(granted: Iterable<string>): string[] {
  const held = new Set<string>();
  const pending = [...granted];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (next === ALL) {
      for (const permission of PLATFORM_PERMISSIONS) held.add(permission.name);
      continue;
    }
    const permission = BY_NAME.get(next);
    if (permission && !held.has(permission.name)) {
      held.add(permission.name);
      pending.push(...permission.implies);
    }
  }
  return [...held].sort();
}

const ordered = (keep: (name: string) => boolean): string[] =>
  PLATFORM_PERMISSIONS.map((permission) => permission.name).filter(keep);

/**
 * The rule against escalation: a person may give (or take away from) a team only permissions
 * they hold themselves. What they lack, in catalog order; empty when they may.
 */
export function missingToGrant(held: Iterable<string>, wanted: Iterable<string>): string[] {
  const own = new Set(expandPlatform(held));
  const asked = new Set(expandPlatform(wanted));
  return ordered((name) => asked.has(name) && !own.has(name));
}

/** The fewest grants that give the same, in catalog order; the whole catalog is `*`. */
export function minimalPlatform(granted: Iterable<string>): string[] {
  const list = [...granted];
  if (list.includes(ALL)) return [ALL];
  const held = new Set(expandPlatform(list));
  const implied = new Set<string>();
  for (const name of held)
    for (const other of expandPlatform(BY_NAME.get(name)?.implies ?? [])) implied.add(other);
  return ordered((name) => held.has(name) && !implied.has(name));
}

/** A person's platform permissions, in catalog order, from what their teams are given. */
export function platformPermissionsOf(granted: Iterable<string>): string[] {
  const held = new Set(expandPlatform(granted));
  return ordered((name) => held.has(name));
}

const ADMIN_OPS: Record<string, string> = {
  "admin.members.list": "members.read",
  "admin.teams.list": "members.read",
  "admin.members.invite": "members.write",
  "admin.members.set_disabled": "members.write",
  "admin.members.cancel_invitation": "members.write",
  "admin.members.renew_invitation": "members.write",
  "admin.members.sign_out": "members.write",
  "admin.sign_in.get": "settings.read",
  "admin.sign_in.set": "settings.write",
  "admin.assistants.list": "members.read",
  "admin.assistants.disconnect": "members.write",
  "admin.teams.put": "teams.write",
  "admin.teams.delete": "teams.write",
  "admin.teams.set_member": "teams.write",
  "admin.apps.list": "access.read",
  "admin.apps.set_access": "access.write",
  "admin.apps.versions": "apps.read",
  "admin.trust.get": "apps.read",
  "admin.trust.set": "apps.approve",
  "admin.trust.check": "apps.read",
  "admin.apps.approve": "apps.approve",
  "admin.apps.decline": "apps.approve",
  "admin.apps.rollback": "apps.publish",
  "admin.marketplace.list": "marketplace.read",
  "admin.marketplace.request": "marketplace.read",
  "admin.marketplace.install": "marketplace.write",
  "admin.marketplace.dismiss": "marketplace.write",
  "admin.audit.search": "audit.read",
  "admin.logs.search": "apps.read",
  "admin.logs.run": "apps.read",
  "admin.metrics.get": "apps.read",
  "admin.errors.list": "apps.read",
  "admin.ai.get": "settings.read",
  "admin.ai.set": "settings.write",
  "admin.ai.usage": "usage.read",
  "admin.quotas.get": "apps.read",
  "admin.quotas.set": "apps.write",
  "admin.embeds.get": "apps.read",
  "admin.embeds.set": "apps.write",
  "admin.mail.blocked": "apps.read",
  "admin.mail.unblock": "apps.write",
  "admin.secrets.list": "apps.read",
  "admin.secrets.set": "apps.secrets",
  "admin.secrets.delete": "apps.secrets",
  "admin.settings.list": "apps.read",
  "admin.settings.set": "apps.write",
  "admin.settings.delete": "apps.write",
  "admin.settings.order": "apps.write",
  "admin.connectors.list": "apps.read",
  "admin.connectors.set": "apps.secrets",
  "admin.connectors.connect": "apps.secrets",
  "admin.connectors.delete": "apps.secrets",
  "admin.oauth.list": "apps.read",
  "admin.oauth.set": "apps.secrets",
  "admin.oauth.delete": "apps.secrets",
  "admin.agents.list": "apps.read",
  "admin.agents.create": "apps.secrets",
  "admin.agents.delete": "apps.secrets",
};

/**
 * The platform permission the admin of a ticket must hold for an Administration op (P2-14): the
 * app's system permission lets it ask, the person's own rights decide. As sf-core.
 */
export function adminOpPermission(op: string): string | undefined {
  return ADMIN_OPS[op];
}
