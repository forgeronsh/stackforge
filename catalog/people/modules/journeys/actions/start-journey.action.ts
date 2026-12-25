import { action, domainError, z } from "@stackforge/sdk";

import { DAY_PATTERN, dayOf } from "../../../shared/days.ts";
import type { DirectoryApi, PersonRow } from "../../directory/index.ts";
import type { ChecklistRow } from "../domain/entities/checklist.entity.ts";
import { Journey, planStep } from "../domain/entities/journey.entity.ts";
import { stepsGiven } from "../messages/steps-given.message.ts";

const Day = z.string().regex(DAY_PATTERN);

export const startJourney = action(
  {
    name: "journeys.start",
    description:
      "Prepare an arrival (the person is added to the directory, with their first day) or a departure (personId, with their last day). The steps of the checklist go to who does them.",
    access: "hr",
    input: z.object({
      on: Day,
      checklistId: z.string().optional(),
      /** Someone who leaves. */
      personId: z.string().optional(),
      /** Someone who arrives. */
      newcomer: z
        .object({
          name: z.string().trim().min(1).max(120),
          title: z.string().trim().min(1).max(120),
          teamId: z.string().nullable().default(null),
          managerId: z.string().nullable().default(null),
          site: z.string().trim().max(80).default(""),
        })
        .optional(),
    }),
    output: Journey,
  },
  async (input, { journeys, steps, checklistBook, modules, ids, notify, person, clock }) => {
    const directory = modules.directory as DirectoryApi;
    const { on, personId, newcomer } = input;
    if ((personId === undefined) === (newcomer === undefined))
      throw domainError("CONFLICT", "Give who leaves, or who arrives.");
    const kind = newcomer === undefined ? "departure" : "arrival";
    const known: ChecklistRow[] = (await checklistBook.all()).filter(
      (c: ChecklistRow) => c.kind === kind,
    );
    const checklist =
      input.checklistId === undefined ? known[0] : known.find((c) => c.id === input.checklistId);
    if (checklist === undefined) throw domainError("NOT_FOUND", `No such checklist for ${kind}s.`);

    let who: PersonRow;
    if (newcomer === undefined) {
      who = await directory.person(personId!);
      const open = { personId: who.id, kind, cancelled: false };
      if (who.leaveOn !== null && (await journeys.count(open)) > 0)
        throw domainError("CONFLICT", `The departure of ${who.name} is already prepared.`);
      if (on < who.startOn)
        throw domainError("CONFLICT", "The last day is before the first day of the person.");
      who = await directory.setLeave(who.id, on);
    } else {
      who = await directory.add({
        ...newcomer,
        startOn: on,
        contract: "permanent",
        contractEndOn: null,
        workTime: null,
      });
    }

    const journey = await journeys.insert({
      id: ids.next("jo"),
      personId: who.id,
      kind,
      on,
      checklist: checklist.name,
      cancelled: false,
    });
    const everyone = new Map((await directory.all()).map((p) => [p.id, p]));
    const given = new Map<string, number>();
    const today = dayOf(clock.now());
    for (const [position, step] of checklist.steps.entries()) {
      const plan = planStep(step, on, { person: who.id, manager: who.managerId });
      // Someone named in the checklist may have left since: HR takes the step.
      const owner = everyone.get(plan.ownerId ?? "");
      const ownerId = owner === undefined || owner.gone ? null : owner.id;
      const { title, phase } = step;
      const id = ids.next("st");
      await steps.insert({
        id,
        journeyId: journey.id,
        phase,
        title,
        ownerId,
        // Prepared late, a step is to do now: it does not start its life overdue.
        due: plan.due < today ? today : plan.due,
        done: false,
        position,
      });
      if (owner?.memberId && owner.memberId !== person.id)
        given.set(owner.memberId, (given.get(owner.memberId) ?? 0) + 1);
    }
    for (const [memberId, count] of given)
      await notify(memberId, stepsGiven, { name: who.name, kind, steps: count, id: journey.id });
    return journey;
  },
);
