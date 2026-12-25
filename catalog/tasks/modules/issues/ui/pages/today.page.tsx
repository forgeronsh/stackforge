// The person's day: their open issues by due date, what blocks each, and what they wait on.
import { Badge } from "@stackforge/ui/badge";
import { Count } from "@stackforge/ui/trame-marks";
import { page } from "@stackforge/sdk";
import { useQuery } from "@stackforge/sdk/pages";

import { IssueRow } from "../../../../shared/ui/issues.tsx";
import { Empty, Loading, Shell } from "../../../../shared/ui/shell.tsx";
import type { today } from "../../queries/today.query.ts";

function Today() {
  const day = useQuery<typeof today>("issues.today", {});
  const mine = day.data?.mine ?? [];
  const waiting = day.data?.waiting ?? [];
  return (
    <Shell title={<b>Today</b>} flush people={[...mine, ...waiting].map((i) => i.assigneeId)}>
      <div className="fg-list">
        <Loading error={day.error} loading={day.loading && !day.data} />
        {day.data && mine.length === 0 && waiting.length === 0 ? (
          <Empty
            scene="done"
            title="Nothing on your plate"
            description="Issues assigned to you and still open show here, the most urgent first."
          />
        ) : null}
        {mine.length > 0 ? (
          <section>
            <div className="fg-grp-h">
              Mine <Count value={mine.length} />
            </div>
            {mine.map((issue) => (
              <IssueRow
                key={issue.id}
                issue={issue}
                extra={
                  issue.blockedBy.length > 0 ? (
                    <Badge variant="outline" tone="danger" dot>
                      Blocked by {issue.blockedBy.join(", ")}
                    </Badge>
                  ) : null
                }
              />
            ))}
          </section>
        ) : null}
        {waiting.length > 0 ? (
          <section>
            <div className="fg-grp-h">
              Waiting on others <Count value={waiting.length} />
            </div>
            {waiting.map((issue) => (
              <IssueRow key={issue.id} issue={issue} />
            ))}
          </section>
        ) : null}
      </div>
    </Shell>
  );
}

export const todayPage = page({ name: "today", path: "/", title: "Today", access: "read" }, Today);
