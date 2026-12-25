// The marks of an issue on one line, without a link: its key, status, priority, due date and
// assignee. The views use it where a page uses the row, which links to another page.
import { PriorityGlyph, StatusGlyph, type PriorityLevel } from "@stackforge/ui/glyphs";

import { Due } from "./issues.tsx";
import { glyphOf, type IssueLike } from "./model.ts";
import { Who } from "./people.tsx";

export function IssueMarks(props: { issue: IssueLike; status?: string }) {
  const { issue } = props;
  return (
    <div className="tk-view-row">
      <PriorityGlyph level={issue.priority as PriorityLevel} size={12} />
      <span className="fg-irow-id">{issue.key}</span>
      <StatusGlyph status={glyphOf(issue.family, props.status)} size={12} />
      {props.status ? <span className="fg-faint">{props.status}</span> : null}
      <Due date={issue.dueDate} />
      <Who id={issue.assigneeId} />
    </div>
  );
}
