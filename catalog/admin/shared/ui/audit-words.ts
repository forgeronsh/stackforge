// The audit log in sentences. An event names an operation and what it acts on (an app, a team, a
// person); this says it as someone would, and tells the reads from what changes something.

export interface AuditEvent {
  seq: number;
  at: string;
  app_id: string;
  op: string;
  resource: string | null;
  decision: "allow" | "deny";
  reason: string | null;
  actor: { kind: string; id: string | null };
  permission: string | null;
  hash: string;
}

export interface Names {
  app(id: string): string;
  team(id: string): string;
  person(id: string): string;
}

const SAY: Record<string, (what: string | null, names: Names) => string> = {
  "admin.members.list": () => "looked at the members",
  "admin.members.invite": () => "invited someone",
  "admin.members.set_disabled": (p, n) =>
    p ? `turned the account of ${n.person(p)} on or off` : "turned an account on or off",
  "admin.members.renew_invitation": () => "sent an invitation again",
  "admin.members.cancel_invitation": () => "cancelled an invitation",
  "admin.members.sign_out": () => "signed someone out everywhere",
  "admin.sign_in.get": () => "looked at how people sign in",
  "admin.sign_in.set": () => "changed how people sign in",
  "admin.assistants.list": () => "looked at the connected assistants",
  "admin.assistants.disconnect": () => "disconnected an assistant",
  "admin.teams.delete": () => "deleted a team",
  "admin.teams.list": () => "looked at the teams",
  "admin.teams.put": () => "created or renamed a team",
  "admin.teams.set_member": (t, n) => (t ? `changed who is in ${n.team(t)}` : "changed a team"),
  "admin.apps.list": () => "looked at the apps",
  "admin.apps.set_access": (a, n) =>
    a ? `changed who opens ${n.app(a)}` : "changed who opens an app",
  "admin.apps.versions": (a, n) =>
    a ? `looked at the versions of ${n.app(a)}` : "looked at versions",
  "admin.apps.approve": (a, n) => (a ? `approved a version of ${n.app(a)}` : "approved a version"),
  "admin.apps.decline": (a, n) => (a ? `declined a version of ${n.app(a)}` : "declined a version"),
  "admin.apps.rollback": (a, n) =>
    a ? `went back to an earlier ${n.app(a)}` : "went back to an earlier version",
  "admin.trust.get": () => "looked at the trust rules",
  "admin.trust.set": () => "changed which apps are allowed",
  "admin.trust.check": () => "checked the installed versions",
  "admin.marketplace.list": () => "looked at the Marketplace",
  "admin.marketplace.install": (a, n) => (a ? `installed ${n.app(a)}` : "installed an app"),
  "admin.marketplace.request": (a, n) => (a ? `asked for ${n.app(a)}` : "asked for an app"),
  "admin.marketplace.dismiss": (a, n) =>
    a ? `declined the requests for ${n.app(a)}` : "declined the requests for an app",
  "admin.secrets.list": (a, n) =>
    a ? `looked at which secrets ${n.app(a)} has` : "looked at secrets",
  "admin.secrets.set": (a, n) => (a ? `saved a secret of ${n.app(a)}` : "saved a secret"),
  "admin.secrets.delete": (a, n) => (a ? `removed a secret of ${n.app(a)}` : "removed a secret"),
  "admin.audit.search": () => "read the audit log",
  "admin.logs.search": (a, n) => (a ? `read the logs of ${n.app(a)}` : "read the logs"),
  "admin.logs.run": (a, n) => (a ? `read the logs of ${n.app(a)}` : "read the logs"),
  "admin.metrics.get": (a, n) =>
    a ? `looked at how ${n.app(a)} runs` : "looked at how an app runs",
  "admin.errors.list": (a, n) =>
    a ? `looked at the errors of ${n.app(a)}` : "looked at the errors",
  "admin.quotas.get": (a, n) =>
    a ? `looked at the limits of ${n.app(a)}` : "looked at the limits",
  "admin.quotas.set": (a, n) => (a ? `changed a limit of ${n.app(a)}` : "changed a limit"),
  "admin.mail.blocked": () => "looked at the blocked addresses",
  "admin.mail.unblock": () => "let the apps write to an address again",
  "email.send": () => "sent an email",
  "email.get": () => "looked at what became of an email",
  "notification.send": () => "sent a notification",
  "http.fetch": (host) => (host ? `called ${host}` : "called another service"),
  "people.get": () => "read a member's name",
  "people.search": () => "looked for a member",
  "teams.list": () => "read the teams",
  "secret.get": (name) => (name ? `used the secret ${name}` : "used a secret"),
  "bridge.call": (what) => (what ? `used ${what} from another app` : "used another app"),
};

/** `discount.approved` reads `discount approved`. */
const plain = (name: string) =>
  name
    .replaceAll(/[._-]+/g, " ")
    .trim()
    .toLowerCase();

/** What was done, after the name of who did it. */
export function sentence(event: Pick<AuditEvent, "op" | "resource">, names: Names): string {
  if (event.op === "audit.record") return `recorded “${plain(event.resource ?? "an event")}”`;
  const say = SAY[event.op];
  if (say) return say(event.resource, names);
  return `did “${plain(event.op)}”${event.resource ? ` on ${event.resource}` : ""}`;
}

/** Who did it, when it was not a member. */
export const actorName = (event: Pick<AuditEvent, "actor">, names: Names) =>
  event.actor.id === null || event.actor.kind !== "user"
    ? event.actor.kind === "user"
      ? "Someone"
      : "The app itself"
    : names.person(event.actor.id);
