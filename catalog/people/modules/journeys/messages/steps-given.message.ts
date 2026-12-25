import { message, z } from "@stackforge/sdk";

export const stepsGiven = message(
  {
    name: "steps-given",
    description: "Tells someone what they have to do for an arrival or a departure.",
    payload: z.object({
      name: z.string(),
      kind: z.enum(["arrival", "departure"]),
      steps: z.number(),
      id: z.string(),
    }),
  },
  {
    "in-app": ({ name, kind, steps, id }) => ({
      title: `${name} ${kind === "arrival" ? "arrives" : "leaves"}: ${steps} ${steps > 1 ? "steps" : "step"} for you`,
      link: `/arrivals?see=${id}`,
    }),
  },
);
