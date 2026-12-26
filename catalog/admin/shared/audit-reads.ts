// The operations that only read: the log keeps them, the pages leave them out unless asked.
const READS = new Set([
  "admin.members.list",
  "admin.teams.list",
  "admin.sign_in.get",
  "admin.assistants.list",
  "admin.apps.list",
  "admin.apps.versions",
  "admin.trust.get",
  "admin.trust.check",
  "admin.marketplace.list",
  "admin.secrets.list",
  "admin.audit.search",
  "admin.logs.search",
  "admin.logs.run",
  "admin.metrics.get",
  "admin.errors.list",
  "admin.quotas.get",
  "admin.mail.blocked",
  "people.get",
  "people.search",
  "teams.list",
  "email.get",
]);

/** Whether an event changed something, or was refused: what an admin looks for first. */
export const isChange = (event: { op: string; decision: "allow" | "deny" }) =>
  event.decision === "deny" || !READS.has(event.op);
