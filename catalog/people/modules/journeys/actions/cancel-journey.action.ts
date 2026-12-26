import { action, z } from "@stackforge/sdk";

import type { DirectoryApi } from "../../directory/index.ts";
import { Journey, type JourneyRow } from "../domain/entities/journey.entity.ts";

export const cancelJourney = action(
  {
    name: "journeys.cancel",
    description:
      "Cancel an arrival (the person leaves the directory) or a departure (they stay). With undo, take it back.",
    access: "hr",
    input: z.object({ id: z.string(), undo: z.boolean().default(false) }),
    output: Journey,
  },
  async ({ id, undo }, { journeys, modules }) => {
    const { personId, kind, on }: JourneyRow = await journeys.get(id);
    const directory = modules.directory as DirectoryApi;
    if (kind === "arrival") await directory.setGone(personId, !undo);
    else await directory.setLeave(personId, undo ? on : null);
    return journeys.patch(id, { cancelled: !undo });
  },
);
