import { message, z } from "@stackforge/sdk";

export const timeOffDecided = message(
  {
    name: "time-off-decided",
    description: "Told to who asked, once their time off is approved or declined.",
    payload: z.object({ approved: z.boolean(), from: z.string(), answer: z.string().nullable() }),
  },
  {
    "in-app": ({ approved, from, answer }) => ({
      title: `Your time off from ${from} is ${approved ? "approved" : "declined"}`,
      ...(answer === null ? {} : { body: answer }),
      link: "/time-off",
    }),
  },
);
