// Requests: ask for something, see who approves it while you write, and know where it stands.
// Purchases, time off, access, trips: one form and one flow per type, that an admin changes.
// Read without running it; the version is the one of package.json.
import { app } from "@stackforge/sdk";

export default app({
  id: "forgeron.requests",
  name: "Requests",
  summary: "Ask, approve and follow: purchases, time off, access, trips and what you add.",
  icon: "assets/icon.svg",
  modules: ["types", "requests"],
  interfaces: ["web", "api", "mcp", "cli"],
  access: {
    profiles: {
      member: { label: "Member", levels: ["read", "write"], default: true },
      admin: { label: "Admin", levels: ["read", "write", "admin"] },
    },
  },
  // Live pages: a list reads again when a request moves. The message says nothing but that.
  realtime: {
    requests: { access: "read", presence: false },
  },
  resources: {
    // Quotes and other files joined to a request.
    blob: { maxSize: "25MB", types: ["image/*", "application/pdf", "text/*", "application/*"] },
  },
  permissions: {
    "mcp.expose": {
      level: "sensitive",
      why: "Let an assistant like Claude find and prepare requests with the rights of the person. It never answers one.",
    },
    "jobs.background": {
      level: "sensitive",
      why: "Wait for the answers, go from one approver to the next, and remind those who are late.",
    },
    "directory.members.read": {
      level: "sensitive",
      why: "Show the names of those who ask and approve, and let an admin choose who approves.",
    },
    "directory.teams.read": {
      level: "sensitive",
      why: "Find the manager of a person by their team, and give a role to a whole team.",
    },
    "bridges.consume": {
      level: "sensitive",
      why: "Ask People who the manager of a person is, with the rights of the one who asks.",
    },
    "email.send": {
      level: "sensitive",
      why: "Tell people that a request waits for them, and tell the person who asked what was decided.",
    },
    "notifications.in-app": {
      level: "standard",
      why: "The same news behind the bell.",
    },
  },
});
