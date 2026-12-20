// Triage: issues filed from outside a team wait here until someone accepts, declines or snoozes
// them, as in Linear.
import { Button } from "@stackforge/ui/button";
import { Select } from "@stackforge/ui/select";
import { page } from "@stackforge/sdk";
import { useAction, useQuery } from "@stackforge/sdk/pages";
import { useState } from "react";

import { IssueRow } from "../../../../shared/ui/issues.tsx";
import { Empty, Loading, Shell } from "../../../../shared/ui/shell.tsx";
import type { listTeams } from "../../../teams/index.ts";
import type { acceptIssue } from "../../actions/accept-issue.action.ts";
import type { declineIssue } from "../../actions/decline-issue.action.ts";
import type { triageQueue } from "../../queries/triage-queue.query.ts";

function Triage() {
  const teams = useQuery<typeof listTeams>("teams.list", {});
  const [chosen, setChosen] = useState("");
  const teamId = chosen || teams.data?.[0]?.id || "";
  const queue = useQuery<typeof triageQueue>("issues.triage", { teamId });
  const accept = useAction<typeof acceptIssue>("issues.accept");
  const decline = useAction<typeof declineIssue>("issues.decline");
  const busy = accept.pending || decline.pending;
  return (
    <Shell
      title={<b>Triage</b>}
      flush
      tools={
        <Select
          aria-label="Team"
          value={teamId}
          onChange={(event) => setChosen(event.target.value)}
          options={(teams.data ?? []).map((t) => ({ value: t.id, label: `${t.key} · ${t.name}` }))}
        />
      }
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
  Triage,
);
