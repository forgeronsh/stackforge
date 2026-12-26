// What an app may do, as an admin reads it: the sentence of each permission of the platform. One
// that is not known here shows its name, never nothing.
const WORDS: Record<string, string> = {
  "notifications.in-app": "Notify people inside the Organization",
  "notifications.push": "Show notifications on the devices of a person",
  "actions.on-behalf": "Act for the person signed in, with their own access",
  "email.send": "Send emails outside the Organization",
  "sms.send": "Send text messages",
  "chat.send": "Post to chat tools like Slack or Teams",
  "network.fetch": "Call other services on the internet",
  "directory.members.read": "See the names of the members",
  "directory.teams.read": "See the teams and who is in them",
  "ai.tokens": "Use AI, counted in your usage",
  "jobs.background": "Work in the background and on a schedule",
  "webhooks.receive": "Receive what other services send it",
  "mcp.expose": "Answer assistants like Claude",
  "bridges.consume": "Use the data of another app",
  "connectors.use": "Reach an outside account for someone",
  "system.settings.write": "Change the settings of the Organization",
  "system.members.manage": "Manage members and teams",
  "system.roles.manage": "Change who opens the other apps",
  "system.usage.manage": "Change usage limits",
  "system.apps.manage": "Install, update and remove apps",
  "system.audit.read": "Read the audit log",
  "system.logs.read": "Read the logs of the other apps",
  "system.auth.manage": "Manage how people sign in",
  "system.address": "Open on the Organization's own address",
};

export const permissionWords = (permission: string) => WORDS[permission] ?? permission;
