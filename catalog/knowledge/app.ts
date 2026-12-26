// Knowledge: the wiki of the company, in the spirit of Notion and Confluence. Spaces, pages in a
// tree, one editor, comments, a history, and pages someone vouches for. Read without running it;
// the version is the one of package.json.
import { app } from "@stackforge/sdk";

export default app({
  id: "forgeron.knowledge",
  name: "Knowledge",
  summary:
    "Write down how the company works, and keep it right: spaces, pages, comments, readings.",
  icon: "assets/icon.svg",
  modules: ["people", "spaces", "pages", "readings", "comments", "inbox"],
  interfaces: ["web", "api", "mcp", "cli"],
  access: {
    profiles: {
      viewer: { label: "Viewer", levels: ["read"] },
      member: { label: "Member", levels: ["read", "write", "delete"], default: true },
      admin: { label: "Admin", levels: ["read", "write", "delete", "admin"] },
    },
  },
  // The menus read again when any page changes; an open page shows who else is on it.
  realtime: {
    pages: { access: "read", presence: false },
    page: { access: "read", presence: true, authorize: "pages.join" },
  },
  resources: {
    blob: {
      why: "The images and files people put in their pages.",
      maxSize: "20MB",
      types: ["image/*", "application/*", "text/*", "audio/*", "video/*"],
    },
  },
  permissions: {
    "mcp.expose": {
      level: "sensitive",
      why: "Let an assistant like Claude find, read and write the pages a member can, with their rights.",
    },
    "directory.members.read": {
      level: "sensitive",
      why: "Show who owns, wrote and commented each page, and let people mention each other.",
    },
    "directory.teams.read": {
      level: "sensitive",
      why: "Open a space to a team, and ask a team to read a page.",
    },
    "jobs.background": {
      level: "sensitive",
      why: "Pass on to the owner of a page that someone asks to open it.",
    },
    "notifications.in-app": {
      level: "standard",
      why: "Tell people when they are mentioned, answered or asked to read a page.",
    },
  },
});
