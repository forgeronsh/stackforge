// The person's day as a panel beside the conversation: their open issues on the left, the one
// they pick on the right, where they can move it along and comment.
import { Count } from "@stackforge/ui/trame-marks";
import { PriorityGlyph, StatusGlyph } from "@stackforge/ui/glyphs";
import { view } from "@stackforge/sdk";
import { useQuery } from "@stackforge/sdk/views";
import { useState } from "react";

import "../../../../shared/ui/views.css";
import { IssueDetail } from "../../../../shared/ui/issue-detail.tsx";
import { glyphOf, type IssueLike } from "../../../../shared/ui/issues.tsx";
import type { today } from "../../queries/today.query.ts";

function Row(props: { issue: IssueLike; selected: boolean; onPick: () => void }) {
  const { issue } = props;
  return (
    <div
      role="button"
      tabIndex={0}
      className={`fg-irow${props.selected ? " fg-sel" : ""}`}
      onClick={props.onPick}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") props.onPick();
      }}
    >
      <span aria-hidden="true" />
      <PriorityGlyph level={issue.priority as 0 | 1 | 2 | 3 | 4} size={12} />
      <span className="fg-irow-id">{issue.key}</span>
      <StatusGlyph status={glyphOf(issue.family)} size={12} />
      <span className="fg-irow-t">{issue.title}</span>
    </div>
  );
}

function MyDay() {
  const day = useQuery<typeof today>("issues.today", {});
  const [picked, setPicked] = useState<string | null>(null);
  const mine = day.data?.mine ?? [];
  const waiting = day.data?.waiting ?? [];
  const selected = picked ?? mine[0]?.key ?? waiting[0]?.key ?? null;
  return (
    <div className="tk-panel">
      <div className="tk-panel-list">
        {day.error ? <p role="alert">{day.error.message}</p> : null}
        {day.data && mine.length === 0 && waiting.length === 0 ? (
          <p className="fg-faint tk-view">Nothing on your plate.</p>
        ) : null}
        {mine.length > 0 ? (
          <section>
            <div className="fg-grp-h">
              Mine <Count value={mine.length} />
            </div>
            {mine.map((issue) => (
              <Row
                key={issue.id}
                issue={issue}
                selected={issue.key === selected}
                onPick={() => setPicked(issue.key)}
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
              <Row
                key={issue.id}
                issue={issue}
                selected={issue.key === selected}
                onPick={() => setPicked(issue.key)}
              />
            ))}
          </section>
        ) : null}
      </div>
      <div>{selected ? <IssueDetail key={selected} issueKey={selected} /> : null}</div>
    </div>
  );
}

export const myDay = view(
  {
    name: "my-day",
    kind: "panel",
    title: "My day",
    description:
      "The person's day: their open issues by due date and priority, and the ones they wait on, with the selected issue's detail beside the list to move it along or comment. No params.",
    access: "read",
  },
  MyDay,
);
