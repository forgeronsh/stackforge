import { event, z } from "@stackforge/sdk";

export const greetingSaid = event({
  name: "greeting.said",
  description: "Someone was greeted.",
  payload: z.object({ id: z.string(), name: z.string() }),
});
