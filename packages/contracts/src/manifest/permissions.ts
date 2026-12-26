// The permissions an app can ask for, and the level of each. The level belongs to the contract,
// never to the app: an app repeats it in its manifest so that a sealed manifest reads on its own,
// and the build refuses a manifest whose level does not match this catalog.
//
// Three levels, from the Trust model:
// - standard: sealed at once, a grey line for the admin;
// - sensitive: sealed at once with a justification, shown in clear and approved at install;
// - system: Clearance, granted by Forgeron Cloud to one app identifier after review.
//
// Own resources (database, kv, blob, queue, secrets) are not permissions: declaring them in
// `resources` is the request, and they are standard.

export const PERMISSION_LEVELS = ["standard", "sensitive", "system"] as const;
export type PermissionLevel = (typeof PERMISSION_LEVELS)[number];

interface PermissionInfo {
  level: PermissionLevel;
  /** What the admin reads, in plain words. */
  summary: string;
  /** True when the permission names what it reaches in `targets` (hosts, channels). */
  targets?: true;
  /**
   * An exceptional permission (level `system`) is honored only in a version Forgeron built
   * itself. `false` lifts that for one that opens no access to people, settings or records.
   * Say nothing and the build is required.
   */
  forgeronBuild?: false;
}

export const PERMISSIONS = {
  "notifications.in-app": {
    level: "standard",
    summary: "Notify people inside the organization",
  },
  "notifications.push": {
    level: "standard",
    summary: "Show notifications on the phones and computers people added",
  },
  "actions.on-behalf": {
    level: "standard",
    summary: "Act on behalf of the person signed in, with their own access",
  },
  "email.send": { level: "sensitive", summary: "Send emails outside the organization" },
  "email.receive": {
    level: "sensitive",
    summary: "Receive mail at its own addresses, from outside the organization too",
  },
  "sms.send": { level: "sensitive", summary: "Send text messages" },
  "chat.send": { level: "sensitive", summary: "Post to chat tools (Slack, Teams)" },
  "network.fetch": {
    level: "sensitive",
    summary: "Call the listed external domains",
    targets: true,
  },
  "directory.members.read": {
    level: "sensitive",
    summary: "See the other people of the organization: name, picture, language",
  },
  "directory.teams.read": {
    level: "sensitive",
    summary: "See the teams of the organization and who is in them",
  },
  "ai.tokens": { level: "sensitive", summary: "Use AI models, counted in the organization usage" },
  "jobs.background": {
    level: "sensitive",
    summary: "Run tasks in the background and on a schedule",
  },
  "compute.run": {
    level: "sensitive",
    summary: "Run heavy work apart (Python scripts), without Internet",
  },
  "webhooks.receive": {
    level: "sensitive",
    summary: "Receive what other services send it, once their signature is checked",
  },
  "public.expose": {
    level: "sensitive",
    summary: "Open the listed pages, actions and data to anyone, without an account",
    targets: true,
  },
  "guests.sign-in": {
    level: "sensitive",
    summary: "Let guests, who are no members, sign in to use the listed pages, actions and data",
    targets: true,
  },
  "mcp.expose": { level: "sensitive", summary: "Offer its actions as tools to AI assistants" },
  "bridges.consume": {
    level: "sensitive",
    summary: "Read or change data of another app through a declared bridge",
  },
  "bridges.unattended": {
    level: "sensitive",
    summary: "Call other apps by itself, with nobody signed in behind it",
  },
  "connectors.use": {
    level: "sensitive",
    summary: "Reach an outside account (Google, Microsoft) on behalf of people",
  },
  "system.settings.write": { level: "system", summary: "Change the organization settings" },
  "system.members.manage": { level: "system", summary: "Manage members and teams" },
  "system.roles.manage": { level: "system", summary: "Change who can use other apps" },
  "system.usage.manage": { level: "system", summary: "Change usage limits and budgets" },
  "system.apps.manage": { level: "system", summary: "Install, update and remove apps" },
  "system.audit.read": { level: "system", summary: "Read the audit log" },
  "system.logs.read": {
    level: "system",
    summary: "Read the logs, metrics and errors of the other apps",
  },
  "system.auth.manage": { level: "system", summary: "Manage sign-in and single sign-on" },
  "system.address": {
    level: "system",
    summary: "Open on the organization's own address, at the listed paths",
    targets: true,
  },
} as const satisfies Record<string, PermissionInfo>;

export type KnownPermission = keyof typeof PERMISSIONS;

/**
 * Features Forgeron Cloud opens to one organization (early, premium, enterprise):
 * `feature.<name>`. Always a Clearance, so always system. They open a capability of Forgeron Cloud,
 * never people, settings or records: the developer's own build may use them.
 */
export const FEATURE_PREFIX = "feature.";
const FEATURE: PermissionInfo = {
  level: "system",
  summary: "Use a feature Forgeron Cloud opened to the organization",
  forgeronBuild: false,
};

/** The level of a permission, or undefined when the catalog does not know it. */
export function permissionLevel(id: string): PermissionLevel | undefined {
  return infoOf(id)?.level;
}

function infoOf(id: string): PermissionInfo | undefined {
  if (id.startsWith(FEATURE_PREFIX) && id.length > FEATURE_PREFIX.length) return FEATURE;
  return Object.hasOwn(PERMISSIONS, id) ? PERMISSIONS[id as KnownPermission] : undefined;
}

/** Whether only a Clearance opens this permission (`system.*`, `feature.*`), known or not. */
export const isExceptional = (id: string): boolean =>
  id.startsWith("system.") || id.startsWith(FEATURE_PREFIX);

/** Whether this permission is honored only in a version Forgeron built; an unknown one is. */
export const needsForgeronBuild = (id: string): boolean =>
  isExceptional(id) && infoOf(id)?.forgeronBuild !== false;

export function permissionNeedsTargets(id: string): boolean {
  return Object.hasOwn(PERMISSIONS, id) && "targets" in PERMISSIONS[id as KnownPermission];
}
