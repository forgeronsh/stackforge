import { on, trigger } from "@stackforge/sdk";

import { Issue, type IssueRow } from "../domain/entities/issue.entity.ts";
import { IssueKey } from "../domain/value-objects/issue-key.vo.ts";

/**
 * A team took a new key: its issues take new keys with the same numbers (OPS-142 becomes
 * DEP-142), and the old keys keep opening them, as in Linear.
 */
export const rekeyTeamIssues = trigger(
  { name: "rekey-team-issues", on: on.event("team.keyChanged", { mode: "queue" }) },
  async (payload, { issues, identifiers }) => {
    const { teamId, to } = payload as { teamId: string; from: string; to: string };
    for await (const issue of issues.each({ where: { teamId } }) as AsyncIterable<IssueRow>) {
      const key = IssueKey.of("", to, issue.number);
      if (key === issue.key) continue;
      await identifiers.save({ id: key, issueId: issue.id, teamId, number: issue.number });
      await issues.update(Issue.create({ ...issue, key }));
    }
  },
);
