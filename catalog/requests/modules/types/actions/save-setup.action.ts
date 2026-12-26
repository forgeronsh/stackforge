import { action, z } from "@stackforge/sdk";

import { Setup, SetupFields } from "../domain/entities/setup.entity.ts";

export const saveSetup = action(
  {
    name: "types.saveSetup",
    description:
      "Change the settings of Requests: who holds each role (a team, people), the manager of each team, the time to answer. Requests already sent keep the people they were sent to.",
    access: "admin",
    input: z.object(SetupFields.partial().shape),
    output: Setup,
  },
  async (changes, { approvers, setups }) =>
    setups.save(Setup.edit(await approvers.setup(), changes)),
);
