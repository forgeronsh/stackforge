import { action, z } from "@stackforge/sdk";

import {
  Recurrence,
  RecurrenceEvery,
  type RecurrenceRow,
} from "../domain/entities/recurrence.entity.ts";
import { IssueDraftFields } from "../domain/entities/template.entity.ts";

export const saveRecurrence = action(
  {
    name: "issues.saveRecurrence",
    description:
      "Make an issue recur (no recurrenceId): the team, the issue to file (title, description, priority, estimate, assignee, labels, project, due in so many days, sub-issues), every so many days, weeks, months or years from a first day, at an hour of the team's time zone. Or change one; paused: true stops it, false starts it again from now; delete: true removes it.",
    access: "write",
    input: z.object({
      recurrenceId: z.string().optional(),
      teamId: z.string().optional(),
      fields: IssueDraftFields.partial().optional(),
      every: RecurrenceEvery.optional(),
      startsOn: z.iso.date().optional(),
      hour: z.int().min(0).max(23).optional(),
      paused: z.boolean().optional(),
      delete: z.boolean().optional(),
    }),
    output: Recurrence.nullable(),
  },
  async (input, { recurrences, tracker, ids, clock, person, authorize }) => {
    const { recurrenceId, paused, delete: remove, ...changes } = input;
    const before: RecurrenceRow | null = recurrenceId ? await recurrences.get(recurrenceId) : null;
    const team = await tracker.teams().team(changes.teamId ?? before?.teamId ?? "");
    authorize("team.file", team);
    if (before && changes.teamId && changes.teamId !== before.teamId)
      authorize("team.file", await tracker.teams().team(before.teamId));
    if (remove) {
      if (before) await recurrences.delete(before.id);
      return null;
    }
    const fields = IssueDraftFields.parse({ ...before?.fields, ...changes.fields });
    if (!fields.title) fields.title = "Recurring issue";
    await tracker.checkLabels(team, fields.labelIds);
    tracker.checkEstimate(team, fields.estimate);
    const now = clock.now();
    const today = new Date(now).toISOString().slice(0, 10);
    let recurrence = Recurrence.create({
      id: before?.id ?? ids.next("rc"),
      teamId: team.id,
      fields,
      every: changes.every ?? before?.every ?? { unit: "week", interval: 1 },
      startsOn: changes.startsOn ?? before?.startsOn ?? today,
      hour: changes.hour ?? before?.hour ?? 9,
      creatorId: before?.creatorId ?? person.id,
      nextAt: now,
      filed: before?.filed ?? 0,
      lastIssueId: before?.lastIssueId ?? null,
      pausedAt: before?.pausedAt ?? null,
    });
    // From now on (an issue due this very hour is still filed): the schedule may have changed.
    const from = new Date(now.getTime() - 1);
    recurrence = Recurrence.create({
      ...recurrence,
      nextAt: Recurrence.nextAfter(recurrence, from, team.settings.timezone),
    });
    if (paused === true) recurrence = Recurrence.pause(recurrence, now);
    if (paused === false) recurrence = Recurrence.resume(recurrence, from, team.settings.timezone);
    return recurrences.save(recurrence);
  },
);
