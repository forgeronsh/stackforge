import { action, domainError, z } from "@stackforge/sdk";

import { addDays, DAY_PATTERN, gap } from "../../../shared/days.ts";
import type { DirectoryApi } from "../../directory/index.ts";
import { Journey, type JourneyRow } from "../domain/entities/journey.entity.ts";
import type { StepRow } from "../domain/entities/step.entity.ts";

export const moveJourney = action(
  {
    name: "journeys.move",
    description:
      "Move the first day of an arrival or the last day of a departure. The steps not done yet move with it.",
    access: "hr",
    input: z.object({ id: z.string(), on: z.string().regex(DAY_PATTERN) }),
    output: Journey,
  },
  async ({ id, on }, { journeys, steps, modules }) => {
    const journey: JourneyRow = await journeys.get(id);
    if (journey.cancelled) throw domainError("CONFLICT", "It was cancelled.");
    const directory = modules.directory as DirectoryApi;
    if (journey.kind === "arrival") await directory.setStart(journey.personId, on);
    else await directory.setLeave(journey.personId, on);
    const shift = gap(journey.on, on);
    const left: StepRow[] = await steps.list({ where: { journeyId: id, done: false } });
    for (const step of left) await steps.patch(step.id, { due: addDays(step.due, shift) });
    return journeys.patch(id, { on });
  },
);
