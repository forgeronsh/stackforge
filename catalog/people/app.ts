// People: who works here, when they are away, the documents they must read, who arrives and who
// leaves. The rights are on the tables: what a colleague, a manager or HR sees is decided there.
import { app } from "@stackforge/sdk";

export default app({
  id: "forgeron.people",
  name: "People",
  summary: "The directory, time off, documents, arrivals and departures of your company.",
  icon: "assets/icon.svg",
  modules: ["directory", "timeoff", "documents", "journeys", "news"],
  interfaces: ["web", "api", "mcp", "cli"],
  access: {
    levels: { hr: "HR: every file, the rules and the arrivals" },
    profiles: {
      employee: { label: "Employee", levels: ["read", "write"], default: true },
      hr: { label: "HR", levels: ["read", "write", "delete", "hr"] },
    },
  },
  permissions: {
    "directory.members.read": {
      level: "sensitive",
      why: "Link each person of the directory to their account, and add the members of the Organization in one go.",
    },
    "notifications.in-app": { level: "standard" },
    "mcp.expose": {
      level: "sensitive",
      why: "Let an assistant like Claude read the directory and ask for time off, with the rights of the person. Sick leave and personal documents are never offered to it.",
    },
    "jobs.background": {
      level: "sensitive",
      why: "Each night, apply the changes planned for the day; each month, add the days of leave earned.",
    },
  },
  resources: {
    blob: {
      why: "Keep the documents of the company, those of each person, and sick leave certificates.",
      maxSize: "25MB",
      types: ["application/pdf", "image/png", "image/jpeg"],
    },
  },
});
