import { query, z } from "@stackforge/sdk";

import { addDays, dayOf } from "../../../shared/days.ts";
import { Journey, type JourneyRow } from "../domain/entities/journey.entity.ts";
import { Step, type StepRow } from "../domain/entities/step.entity.ts";

export const listJourneys = query(
  {
    name: "journeys.list",
    description:
      "The arrivals and departures in progress with their steps: all for HR, those of their teams for managers, and for the others the steps they do.",
    access: "read",
    input: z.object({}),
    output: z.array(
      Journey.omit({ cancelled: true }).extend({
        steps: z.array(Step.omit({ journeyId: true, position: true })),
      }),
    ),
  },
  async (_input, { journeys, clock }) => {
    const rows: (JourneyRow & { steps: StepRow[] })[] = await journeys.list({
      where: { cancelled: false },
      orderBy: { on: "asc" },
      with: { steps: { orderBy: { phase: "asc", position: "asc" }, limit: 200 } },
      limit: 1000,
    });
    // Once everything is done, it stays a month after its day.
    const old = addDays(dayOf(clock.now()), -30);
    return rows.filter((row) => row.on >= old || row.steps.some((step) => !step.done));
  },
);
