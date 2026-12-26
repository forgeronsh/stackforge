import { query, z } from "@stackforge/sdk";

import { CLOSED_FAMILIES } from "../../teams/index.ts";
import type { IssueRow } from "../domain/entities/issue.entity.ts";

/** Published to the other apps as `issue-states`: how the issues they filed are doing. */
export const issueStates = query(
  {
    name: "issues.states",
    description:
      "How issues are doing, by id or key: title, status and whether they are closed. Those deleted or out of the person's sight are left out. Other apps call it through the bridge issue-states.",
    access: "read",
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
  },
  async ({ issues: refs }, { issues, identifiers, tracker }) => {
    const readable = new Set<string>(await tracker.readableTeamIds());
    const found = new Map<string, IssueRow>();
    for (const ref of refs) {
      const key = await identifiers.find(ref.trim().toUpperCase());
      const issue: IssueRow | null = await issues.find(key?.issueId ?? ref);
      if (issue && issue.trashedAt === null && readable.has(issue.teamId))
        found.set(issue.id, issue);
    }
    return Promise.all(
      [...found.values()].map(async ({ id, key, title, statusId, family }) => ({
        id,
        key,
        title,
        status: (await tracker.teams().status(statusId)).name,
        closed: CLOSED_FAMILIES.includes(family),
      })),
    );
  },
);
