import { action, z } from "@stackforge/sdk";

import { Greeting } from "../domain/entities/greeting.entity.ts";

export const sayHello = action(
  {
    name: "greetings.sayHello",
    description: "Greet someone by name and remember it.",
    access: "write",
    input: z.object({ name: z.string().trim().min(1).max(60) }),
    output: Greeting,
    emits: ["greeting.said"],
    cliArgs: ["name"],
  },
  async ({ name }, { greetings, clock, ids, events }) => {
    const greeting = await greetings.insert({
      id: ids.next("grt"),
      name,
      message: `Hello, ${name}!`,
      saidAt: clock.now(),
    });
    events.emit("greeting.said", { id: greeting.id, name });
    return greeting;
  },
);
