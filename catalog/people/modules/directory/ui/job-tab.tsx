// The jobs of a person: what comes, what is, what was.
import { Timeline, TimelineItem } from "@stackforge/ui/timeline";

import { Group } from "../../../shared/ui/parts.tsx";
import { useApp, useData, type Entry } from "../../../shared/ui/store.tsx";
import { FIELD, long, said } from "../../../shared/ui/words.ts";
import type { listChanges } from "../queries/list-changes.query.ts";

export function JobTab({ of }: { of: Entry }) {
  const app = useApp();
  const changes = useData<typeof listChanges>("directory.changes", { personId: of.id }).data ?? [];
  const newest = [...changes].reverse();
  const item = (change: (typeof changes)[number], state: "todo" | "done") => (
    <TimelineItem
      key={change.id}
      state={state}
      title={`${FIELD[change.field]}: ${said(change.field, change.toLabel)}`}
      meta={`${long(change.on)}, instead of ${said(change.field, change.fromLabel)}`}
    />
  );
  const started = of.startOn <= app.today;
  return (
    <Group>
      <Timeline compact>
        {newest.filter((c) => c.state === "planned").map((c) => item(c, "todo"))}
        <TimelineItem
          state={started ? "current" : "todo"}
          title={of.title || "Works here"}
          meta={app.team(of.teamId) || "No team yet"}
        />
        {newest.filter((c) => c.state === "applied").map((c) => item(c, "done"))}
        <TimelineItem
          state={started ? "done" : "todo"}
          title={started ? "Joined" : "Joins"}
          meta={long(of.startOn)}
        />
      </Timeline>
    </Group>
  );
}
