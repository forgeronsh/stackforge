// Triage: issues filed from outside a team wait here until someone accepts, declines or snoozes
// them, as in Linear.
import { Button } from "@stackforge/ui/button";
import { page } from "@stackforge/sdk";
import { useAction, useQuery } from "@stackforge/sdk/pages";
import type { ReactNode } from "react";

import { IssueRow } from "../../../../shared/ui/issues.tsx";
import { Empty, Loading, Shell } from "../../../../shared/ui/shell.tsx";
import { TeamPage } from "../../../../shared/ui/team-page.tsx";
import type { acceptIssue } from "../../actions/accept-issue.action.ts";
import type { declineIssue } from "../../actions/decline-issue.action.ts";
import type { triageQueue } from "../../queries/triage-queue.query.ts";

function Triage({ teamId, picker }: { teamId: string; picker: ReactNode }) {
  const queue = useQuery<typeof triageQueue>("issues.triage", { teamId });
  const accept = useAction<typeof acceptIssue>("issues.accept");
  const decline = useAction<typeof declineIssue>("issues.decline");
  const busy = accept.pending || decline.pending;
  return (
    <Shell
      title={<b>Triage</b>}
      flush
      teamId={teamId}
      people={queue.data?.map((i) => i.assigneeId) ?? []}
      tools={picker}
    >
      <div className="fg-list">
        <Loading error={queue.error} loading={queue.loading && !queue.data} />
        {queue.data?.length === 0 ? (
          <Empty
            scene="done"
            title="Triage is clear"
            description="New requests from outside the team land here."
          />
        ) : null}
        {(queue.data ?? []).map((issue) => (
          <IssueRow
            key={issue.id}
            issue={issue}
            extra={
              <>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={(e) => {
                    e.preventDefault();
                    void accept.run({ issue: issue.id }).catch(() => {});
                  }}
                >
                  Accept
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={(e) => {
                    e.preventDefault();
                    void decline.run({ issue: issue.id }).catch(() => {});
                  }}
                >
                  Decline
                </Button>
              </>
            }
          />
        ))}
      </div>
    </Shell>
  );
}

export const triagePage = page(
  { name: "triage", path: "/triage", title: "Triage", access: "read" },
  () => (
    <TeamPage title={<b>Triage</b>}>
      {(teamId, picker) => <Triage teamId={teamId} picker={picker} />}
    </TeamPage>
  ),
);
