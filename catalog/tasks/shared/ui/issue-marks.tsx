// The marks of an issue on one line, without a link: its key, status, priority, due date and
// assignee. The views use it where a page uses the row, which links to another page.
import { Calendar01Icon } from "@forgeron/icons";
import { Avatar } from "@stackforge/ui/avatar";
import { Badge } from "@stackforge/ui/badge";
import { PriorityGlyph, StatusGlyph } from "@stackforge/ui/glyphs";

import { glyphOf, type IssueLike } from "./issues.tsx";

export function IssueMarks(props: { issue: IssueLike; status?: string }) {
  const { issue } = props;
  return (
    <div className="tk-view-row">
      <PriorityGlyph level={issue.priority as 0 | 1 | 2 | 3 | 4} size={12} />
      <span className="fg-irow-id">{issue.key}</span>
      <StatusGlyph status={glyphOf(issue.family, props.status)} size={12} />
      {props.status ? <span className="fg-faint">{props.status}</span> : null}
      {issue.dueDate ? (
        <Badge variant="outline" icon={Calendar01Icon}>
          {new Date(`${issue.dueDate}T12:00:00Z`).toLocaleDateString(undefined, {
            day: "numeric",
            month: "short",
          })}
        </Badge>
      ) : null}
      <Avatar
        name={issue.assigneeId ?? ""}
        size={16}
        {...(issue.assigneeId ? {} : { variant: "empty" as const })}
      />
    </div>
  );
}
