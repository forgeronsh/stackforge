// Notes: the reference app of the catalog. Small, but every part of it is the way a real app
// is written: one module, an entity with its rules, a policy, access profiles, events and a
// nightly job. Read without running it; the version is the one of package.json.
import { app } from "@stackforge/sdk";

export default app({
  id: "forgeron.notes",
  name: "Notes",
  summary: "Write notes, tag them, share them with the team or keep them private.",
  icon: "assets/icon.svg",
  modules: ["notes"],
  interfaces: ["web", "api", "mcp", "cli"],
  access: {
    profiles: {
      reader: { label: "Reader", levels: ["read"] },
      writer: { label: "Writer", levels: ["read", "write", "delete"], default: true },
      manager: { label: "Manager", levels: ["read", "write", "delete", "admin"] },
    },
  },
  permissions: {
    "mcp.expose": {
      level: "sensitive",
      why: "Let an assistant like Claude read and write the notes a member can, with their rights.",
    },
    "jobs.background": {
      level: "sensitive",
      why: "Empty the trash every night: notes trashed for 30 days are deleted.",
    },
    "bridges.consume": {
      level: "sensitive",
      why: "Turn a note into an issue of Tasks, with the rights the member has in Tasks.",
    },
  },
});
