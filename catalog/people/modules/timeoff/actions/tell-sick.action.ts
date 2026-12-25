import { action, z } from "@stackforge/sdk";

import { DAY_PATTERN } from "../../../shared/days.ts";
import { Leave } from "../domain/entities/leave.entity.ts";

export const tellSick = action(
  {
    name: "timeoff.tellSick",
    description:
      "Tell HR of a sick leave. It is booked at once; the managers and the colleagues only see that the person is away.",
    access: "write",
    interfaces: ["web", "api"],
    input: z.object({
      from: z.string().regex(DAY_PATTERN),
      to: z.string().regex(DAY_PATTERN),
      half: z.boolean().default(false),
      personId: z.string().optional(),
    }),
    output: Leave.omit({ certificateKey: true, before: true, cancelledAt: true }),
  },
  async ({ personId, ...days }, { desk }) => {
    const { id } = await desk.whose(personId);
    return desk.book({ ...days, personId: id, kind: "sick", note: null, state: "approved" });
  },
);
