import { action, domainError, z } from "@stackforge/sdk";

import { IssueDraftFields, Template } from "../domain/entities/template.entity.ts";

export const saveTemplate = action(
  {
    name: "issues.saveTemplate",
    description:
      "Create a template of issues (no templateId) or change one: name, team (null for every team), the fields it fills in (title, description, priority, estimate, assignee, labels, project, due in so many days) and its sub-issues. archive: true archives it. Members of a team keep its templates; a template of every team needs an admin.",
    access: "write",
    input: z.object({
      templateId: z.string().optional(),
      name: z.string().trim().min(1).max(80).optional(),
      teamId: z.string().nullable().optional(),
      fields: IssueDraftFields.partial().optional(),
      archive: z.boolean().optional(),
    }),
    output: Template,
    cliArgs: ["name"],
  },
  async (
    { templateId, archive, ...changes },
    { templates, tracker, ids, clock, person, authorize },
  ) => {
    const before = templateId ? await templates.get(templateId) : null;
    const teamId = changes.teamId !== undefined ? changes.teamId : (before?.teamId ?? null);
    if (teamId === null) {
      if (!person.has("admin"))
        throw domainError("FORBIDDEN", "Only an admin keeps templates for every team.");
    } else authorize("team.file", await tracker.teams().team(teamId));
    const fields = IssueDraftFields.parse({ ...before?.fields, ...changes.fields });
    if (teamId !== null) {
      const team = await tracker.teams().team(teamId);
      await tracker.checkLabels(team, fields.labelIds);
      tracker.checkEstimate(team, fields.estimate);
    }
    const template = Template.create({
      id: before?.id ?? ids.next("tp"),
      teamId,
      name: changes.name ?? before?.name ?? "Untitled template",
      fields,
      archivedAt: archive ? (before?.archivedAt ?? clock.now()) : (before?.archivedAt ?? null),
    });
    return templates.save(template);
  },
);
