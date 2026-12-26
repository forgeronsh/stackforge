// CRM: the customers of a small or mid-sized company. Companies and people, deals that move
// through the stages of a pipeline, the next step of each, what was said and written, lists with
// their own steps, and reports. Read without running it; the version is the one of package.json.
import { app } from "@stackforge/sdk";

export default app({
  id: "forgeron.crm",
  name: "CRM",
  summary: "Follow your customers and your deals: the pipeline, the next steps, every exchange.",
  icon: "assets/icon.svg",
  modules: ["pipeline", "records", "lists"],
  interfaces: ["web", "api", "mcp", "cli"],
  access: {
    levels: { manage: "Change the pipeline, the fields and the settings" },
    profiles: {
      viewer: { label: "Viewer", levels: ["read"] },
      member: { label: "Member", levels: ["read", "write"], default: true },
      manager: { label: "Manager", levels: ["read", "write", "delete", "manage"] },
      admin: { label: "Admin", levels: ["read", "write", "delete", "manage", "admin"] },
    },
  },
  // Live pages: the board and the records read again when someone changes something.
  realtime: {
    crm: { access: "read", presence: false },
  },
  permissions: {
    "mcp.expose": {
      level: "sensitive",
      why: "Let an assistant like Claude read and update the customers and deals a member can, with their rights.",
    },
    "email.send": {
      level: "sensitive",
      why: "Send the emails that members write to a customer from a company, a person or a deal.",
    },
    "email.receive": {
      level: "sensitive",
      why: "Show the answers of customers on the record they are about.",
    },
    "bridges.consume": {
      level: "sensitive",
      why: "Create an issue in Tasks from a record, and show how it is doing, with the rights the member has there.",
    },
    "notifications.in-app": { level: "standard" },
    "directory.members.read": {
      level: "sensitive",
      why: "Show the names of colleagues, and choose who owns a deal or a company.",
    },
  },
});
