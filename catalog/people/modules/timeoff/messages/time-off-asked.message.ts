import { message, z } from "@stackforge/sdk";

export const timeOffAsked = message(
  {
    name: "time-off-asked",
    description: "Told to the manager of who asks for time off.",
    payload: z.object({ name: z.string(), days: z.number(), id: z.string() }),
  },
  {
    "in-app": ({ name, days, id }) => ({
      title: `${name} asks for ${days} ${days > 1 ? "days" : "day"} off`,
      link: `/time-off?view=calendar&see=${id}`,
    }),
  },
);
