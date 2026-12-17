import { query, z } from "@stackforge/sdk";

import { Recurrence, type RecurrenceRow } from "../domain/entities/recurrence.entity.ts";
import { Template, type TemplateRow } from "../domain/entities/template.entity.ts";

export const listTemplates = query(
  {
    name: "issues.templates",
    description:
      "The templates offered to a team (its own and those of every team), by name, and its recurring issues by next time.",
    access: "read",
    input: z.object({ teamId: z.string() }),
    output: z.object({ templates: z.array(Template), recurring: z.array(Recurrence) }),
  },
  async ({ teamId }, { templates, recurrences, tracker, authorize }) => {
    authorize("team.read", await tracker.teams().team(teamId));
    const all: TemplateRow[] = await templates.list();
    const recurring: RecurrenceRow[] = await recurrences.list({ where: { teamId } });
    return {
      templates: all
        .filter((t) => t.archivedAt === null && (t.teamId === null || t.teamId === teamId))
        .sort((a, b) => a.name.localeCompare(b.name)),
      recurring: recurring.sort((a, b) => a.nextAt.getTime() - b.nextAt.getTime()),
    };
  },
);
