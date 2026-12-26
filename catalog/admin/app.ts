// Administration: the system app of every Organization, sealed by Forgeron with the system
// permissions no other app can get. Members and teams, which role of each app a team gets, the
// versions of the apps (approve what a version asks for, decline, roll back), and the audit of
// every app. The server checks the rights of the admin who acts too: a member who opens it with
// fewer rights sees less and is refused the rest. Read without running it; the version is the
// one of package.json.
import { app } from "@stackforge/sdk";

export default app({
  id: "forgeron.admin",
  name: "Administration",
  summary:
    "Invite members, make teams, give them roles in each app, approve versions, read the audit.",
  icon: "assets/icon.svg",
  modules: ["home", "people", "apps", "marketplace", "security", "audit"],
  interfaces: ["web", "api"],
  // The admin team gets every level of every app. Everyone else only opens the Marketplace, to
  // ask for an app: the `request` level, and no other.
  access: {
    levels: { request: "Ask the admins for an app" },
    profiles: { requester: { label: "Requester", levels: ["request"], default: true } },
  },
  permissions: {
    "system.members.manage": {
      level: "system",
      why: "Invite people, turn them off, make their teams, and choose how they sign in.",
    },
    "system.roles.manage": {
      level: "system",
      why: "Give each team a role in each app of the Organization.",
    },
    "system.apps.manage": {
      level: "system",
      why: "Approve a version that asks for more, decline it, or roll an app back.",
    },
    "system.audit.read": {
      level: "system",
      why: "Show the audit log of every app, by member and by app.",
    },
    "system.address": {
      level: "system",
      why: "Open on the Organization's own address, under /admin.",
      targets: ["/admin"],
    },
  },
});
