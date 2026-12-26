import { action, z } from "@stackforge/sdk";

import {
  FIRST_TIMES,
  ServiceTimes,
  type ServiceTimesRow,
} from "../domain/entities/service-times.entity.ts";

export const saveTimes = action(
  {
    name: "desk.saveTimes",
    description:
      'Change how fast a reply is due for each type of customer ("30 minutes", "4 hours", "2 working days") and the opening hours it is counted in (null: day and night). Tickets already waiting keep their time.',
    access: "admin",
    input: z.object({
      reply: ServiceTimes.shape.reply.partial().optional(),
      hours: ServiceTimes.shape.hours.optional(),
    }),
    output: ServiceTimes,
  },
  async ({ reply, hours }, { times }) => {
    const now: ServiceTimesRow = (await times.find("desk")) ?? FIRST_TIMES;
    return times.save(
      ServiceTimes.create({
        id: "desk",
        reply: { ...now.reply, ...reply },
        hours: hours === undefined ? now.hours : hours,
      }),
    );
  },
);
