// Issues as cards in columns, one per status: the board of the kit, with the workflow of the
// teams on it. A card dropped in a column takes the status of that name.
import { PriorityGlyph, StatusGlyph } from "@stackforge/ui/glyphs";
import { Board } from "@stackforge/ui/blocks/board";
import { useContext } from "react";

import { CatalogContext } from "./catalog.ts";
import { Due, Label, level, type Listed } from "./issues.tsx";
import { arrange, glyphOf, group, isClosed, type Ordering } from "./model.ts";
import { Who } from "./people.tsx";
import { useTools } from "./use-tools.ts";

export function IssueBoard(props: {
  issues: readonly Listed[];
  /** The teams whose workflow makes the columns. */
  teamIds: readonly string[];
  ordering: Ordering;
  open: string | null;
  onOpen: (key: string) => void;
}) {
  const catalog = useContext(CatalogContext);
  const tools = useTools();
  const found = group(props.issues, "status", {
    statuses: catalog.statuses,
    person: String,
    projects: [],
  });
  // The columns of the workflow stay, empty or not, so that a card has where to go.
  const families = new Map<string, string>();
  for (const s of catalog.statuses)
    if (props.teamIds.includes(s.teamId) && !["triage", "duplicate", "canceled"].includes(s.family))
      families.set(s.name, s.family);
  for (const g of found) if (!families.has(g.label)) families.set(g.label, g.family ?? "");

  /** The status of that name in the card's own team, or the first one of the same family. */
  const drop = (key: string, column: string) => {
    const issue = props.issues.find((i) => i.key === key);
    const own = catalog.statuses.filter((s) => s.teamId === issue?.teamId);
    const target =
      own.find((s) => s.name === column) ?? own.find((s) => s.family === families.get(column));
    if (issue && target && target.id !== issue.statusId) tools.set(issue, { statusId: target.id });
  };

  return (
    <Board<Listed>
      columns={[...families].map(([name, family]) => ({
        id: name,
        label: name,
        glyph: <StatusGlyph status={glyphOf(family, name)} size={12} />,
        items: arrange(found.find((g) => g.label === name)?.issues ?? [], props.ordering),
        onAdd: () => tools.create({ statusName: name }),
      }))}
      idOf={(issue) => issue.key}
      open={props.open}
      onOpen={props.onOpen}
      onMove={drop}
      card={(issue) => (
        <>
          <div className="fg-kb-card-top">
            {issue.key}
            <Who id={issue.assigneeId} size={20} />
          </div>
          <div className="fg-kb-card-t">{issue.title}</div>
          {issue.priority || issue.labelIds.length || issue.dueDate ? (
            <div className="fg-kb-card-meta">
              <PriorityGlyph level={level(issue.priority)} size={12} />
              {issue.labelIds.slice(0, 1).map((id) => (
                <Label key={id} id={id} />
              ))}
              <Due date={issue.dueDate} closed={isClosed(issue.family)} />
            </div>
          ) : null}
        </>
      )}
    />
  );
}
