// The operations of Tasks that Helpdesk calls. The schemas are Helpdesk's own copy of the contract
// Tasks publishes as `file-issue` (major 1): the build hashes this copy, and the server calls
// Tasks only while the hash is the one of the installed Tasks.
import { consume, z } from "@stackforge/sdk";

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
