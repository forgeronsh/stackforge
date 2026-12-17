// The person's day: their open issues by due date, what blocks each, and what they wait on.
import { EmptyState } from "@forgeron/ui";
import { page } from "@stackforge/sdk";
import { useQuery } from "@stackforge/sdk/pages";

import { IssueRow } from "../../../../shared/ui/issues.tsx";
import { Loading, Shell } from "../../../../shared/ui/shell.tsx";
import type { today } from "../../queries/today.query.ts";

function Today() {
  const day = useQuery<typeof today>("issues.today", {});
  const mine = day.data?.mine ?? [];
  const waiting = day.data?.waiting ?? [];
  return (
    <Shell title="Today">
      <Loading error={day.error} loading={day.loading && !day.data} />
      {day.data && mine.length === 0 && waiting.length === 0 ? (
        <div className="tk-pad">
          <EmptyState
            variant="hatch"
            title="Nothing on your plate"
            description="Issues assigned to you and still open show here, the most urgent first."
          />
        </div>
      ) : null}
      {mine.length > 0 ? (
        <section>
          <div className="tk-group">
            Mine <span className="tk-count">{mine.length}</span>
          </div>
          {mine.map((issue) => (
            <IssueRow
              key={issue.id}
              issue={issue}
              extra={
                issue.blockedBy.length > 0 ? (
                  <span>Blocked by {issue.blockedBy.join(", ")}</span>
                ) : null
              }
            />
          ))}
        </section>
      ) : null}
      {waiting.length > 0 ? (
        <section>
          <div className="tk-group">
            Waiting on others <span className="tk-count">{waiting.length}</span>
          </div>
          {waiting.map((issue) => (
            <IssueRow key={issue.id} issue={issue} />
          ))}
        </section>
      ) : null}
    </Shell>
  );
}

export const todayPage = page({ name: "today", path: "/", title: "Today", access: "read" }, Today);
