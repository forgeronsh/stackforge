import { action, z } from "@stackforge/sdk";

import { Initiative, InitiativeFields } from "../domain/entities/initiative.entity.ts";
import { Project, type ProjectRow } from "../domain/entities/project.entity.ts";

export const saveInitiative = action(
  {
    name: "planning.saveInitiative",
    description:
      "Create an initiative (no initiativeId) or change one: name, description, owner, status (planned, active, completed), target date, the projects it gathers (projectIds replaces the list); archive: true archives it.",
    access: "write",
    input: InitiativeFields.partial().extend({
      initiativeId: z.string().optional(),
      projectIds: z.array(z.string()).max(100).optional(),
      archive: z.boolean().optional(),
    }),
    output: Initiative,
    cliArgs: ["name"],
  },
  async (
    { initiativeId, projectIds, archive, ...fields },
    { initiatives, projects, ids, clock, person },
  ) => {
    let initiative = initiativeId
      ? Initiative.edit(await initiatives.get(initiativeId), fields)
      : Initiative.create({
          id: ids.next("in"),
          name: fields.name ?? "Untitled initiative",
          description: fields.description ?? "",
          ownerId: fields.ownerId ?? person.id,
          status: fields.status ?? "planned",
          targetDate: fields.targetDate ?? null,
          archivedAt: null,
        });
    if (archive) initiative = Initiative.archive(initiative, clock.now());
    const saved = await initiatives.save(initiative);
    if (projectIds !== undefined) {
      const all: ProjectRow[] = await projects.list();
      for (const project of all) {
        const wanted = projectIds.includes(project.id);
        const has = project.initiativeIds.includes(saved.id);
        if (wanted === has) continue;
        const initiativeIds = wanted
          ? [...project.initiativeIds, saved.id]
          : project.initiativeIds.filter((i) => i !== saved.id);
        await projects.update(Project.create({ ...project, initiativeIds }));
      }
      const unknown = projectIds.filter((id) => !all.some((p) => p.id === id));
      if (unknown.length > 0) await projects.get(unknown[0]!);
    }
    return saved;
  },
);
