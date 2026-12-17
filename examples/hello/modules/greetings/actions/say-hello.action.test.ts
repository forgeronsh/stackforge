import { testApp } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import hello from "../../../app.ts";
import { greetings } from "../data/tables/greetings.table.ts";
import { greetingSaid } from "../events/greeting-said.event.ts";
import { sayHello } from "./say-hello.action.ts";

const mount = () => testApp({ app: hello, definitions: [greetings, greetingSaid, sayHello] });

test("greets someone, remembers it and tells the others", async () => {
  const app = mount();
  app.clock.set("2027-01-10T10:00:00Z");
  const greeting = await app.run(sayHello, { name: "Ada" });
  expect(greeting).toEqual({
    id: "grt_0001",
    name: "Ada",
    message: "Hello, Ada!",
    saidAt: new Date("2027-01-10T10:00:00Z"),
  });
  expect(await app.rows(greetings)).toHaveLength(1);
  expect(app.events.emitted("greeting.said")).toEqual([{ id: "grt_0001", name: "Ada" }]);
});

test("refuses an empty name", async () => {
  await expect(mount().run(sayHello, { name: "  " })).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
});

test("someone who can only read cannot greet", async () => {
  await expect(
    mount()
      .as({ levels: ["read"] })
      .run(sayHello, { name: "Ada" }),
  ).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
