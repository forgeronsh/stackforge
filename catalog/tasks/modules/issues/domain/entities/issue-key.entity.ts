import { entity, z } from "@stackforge/sdk";

/**
 * A key an issue holds or held. The key is the primary key: two issues can never take the same
 * one, even created at the same instant, and a key an issue left (moved to another team, team
 * renamed) keeps opening it.
 */
export const IssueKeyRecord = entity(
  "IssueKeyRecord",
  z.object({ id: z.string(), issueId: z.string(), teamId: z.string(), number: z.int().min(1) }),
);
export type IssueKeyRow = Readonly<z.output<typeof IssueKeyRecord>>;
