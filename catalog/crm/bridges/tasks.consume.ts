// What the CRM calls in Tasks. The schemas are its own copy of the contracts Tasks publishes
// (major 1): the server calls Tasks only while the installed one still has the same.
import { consume, z } from "@stackforge/sdk";

export const listTeams = consume({
  name: "list-teams",
  app: "forgeron.tasks",
  operation: "list-teams",
  major: 1,
  description: "The teams of Tasks the person can file an issue in.",
  input: z.object({}),
  output: z.array(z.object({ key: z.string(), name: z.string() })),
});

export const fileIssue = consume({
  name: "file-issue",
  app: "forgeron.tasks",
  operation: "file-issue",
  major: 1,
  description: "File a request as an issue in a team of Tasks, given by its key.",
  input: z.object({
    team: z.string().min(1).max(10),
    title: z.string().min(1).max(500),
    description: z.string().max(100_000).optional(),
    from: z
      .object({ label: z.string().min(1).max(200), ref: z.string().max(200).optional() })
      .optional(),
  }),
  output: z.object({ id: z.string(), key: z.string(), title: z.string() }),
});

export const issueStates = consume({
  name: "issue-states",
  app: "forgeron.tasks",
  operation: "issue-states",
  major: 1,
  description: "Where issues of Tasks stand, as the person sees them.",
  input: z.object({ issues: z.array(z.string()).min(1).max(50) }),
  output: z.array(
    z.object({
      id: z.string(),
      key: z.string(),
      title: z.string(),
      status: z.string(),
      closed: z.boolean(),
    }),
  ),
});
