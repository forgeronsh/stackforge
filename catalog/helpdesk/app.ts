// Helpdesk: the shared inbox of the catalog. Customers' requests become tickets, sorted by the
// time left to answer; the team replies, notes and asks around from one place. Read without
// running it; the version is the one of package.json.
import { app } from "@stackforge/sdk";

export default app({
  id: "forgeron.helpdesk",
  name: "Helpdesk",
  summary: "Answer your customers in time: one queue, replies, notes, rules and reports.",
  icon: "assets/icon.svg",
  modules: ["desk", "customers", "tickets"],
  interfaces: ["web", "api", "mcp", "cli"],
  access: {
    profiles: {
      reader: { label: "Reader", levels: ["read"] },
      agent: { label: "Agent", levels: ["read", "write"], default: true },
      admin: { label: "Admin", levels: ["read", "write", "delete", "admin"] },
    },
  },
  // Live pages: the queue reads again when any ticket changes, and an open ticket shows who else
  // reads it and who is writing.
  realtime: {
    tickets: { access: "read", presence: false },
    ticket: { access: "read", presence: true, send: "read" },
  },
  resources: {
    blob: {
      why: "Keep the files of the conversations: photos, delivery slips, invoices.",
      maxSize: "10MB",
      types: ["*/*"],
    },
  },
  permissions: {
    "email.send": {
      level: "sensitive",
      why: "Send the replies to the customers, and the side chats to the people they are for.",
    },
    "email.receive": {
      level: "sensitive",
      why: "Turn the mails of the customers into tickets, and their answers into the conversation.",
    },
    "directory.members.read": {
      level: "sensitive",
      why: "Show who a ticket is assigned to and who wrote, by name.",
    },
    "notifications.in-app": { level: "standard" },
    "jobs.background": {
      level: "sensitive",
      why: "Bring snoozed tickets back in time, send a reply at the hour chosen, run the rules.",
    },
    "bridges.consume": {
      level: "sensitive",
      why: "Turn a ticket into an issue of Tasks, with the rights the member has in Tasks.",
    },
    "mcp.expose": {
      level: "sensitive",
      why: "Let an assistant like Claude read and answer the tickets a member can, with their rights.",
    },
  },
});
