// Tasks: the issue tracker of the catalog, in the spirit of Linear and for the whole company.
// Teams with their own workflow, issues with keys like OPS-142, triage, cycles, projects,
// views and an inbox. Read without running it; the version is the one of package.json.
import { app } from "@stackforge/sdk";

export default app({
  id: "forgeron.tasks",
  name: "Tasks",
  summary: "Track the work of every team: issues, triage, cycles, projects and views.",
  icon: "assets/icon.svg",
  modules: ["teams", "planning", "views", "issues", "inbox"],
  interfaces: ["web", "api", "mcp", "cli"],
  access: {
    profiles: {
      viewer: { label: "Viewer", levels: ["read"] },
      member: { label: "Member", levels: ["read", "write", "delete"], default: true },
      admin: { label: "Admin", levels: ["read", "write", "delete", "admin"] },
    },
  },
  // Live pages: the issue lists read again when any issue changes, and an open issue shows who
  // else looks at it and who is writing a comment.
  realtime: {
    issues: { access: "read", presence: false },
    issue: { access: "read", presence: true, send: "read" },
  },
  permissions: {
    "directory.members.read": {
      level: "sensitive",
      why: "Show who an issue is assigned to and who wrote a comment by name, and choose an assignee.",
    },
    "mcp.expose": {
      level: "sensitive",
      why: "Let an assistant like Claude read, file and update the issues a member can, with their rights.",
    },
    "jobs.background": {
      level: "sensitive",
      why: "Every hour, complete the cycles that ended, roll their open issues over and note how each cycle goes.",
    },
  },
});
