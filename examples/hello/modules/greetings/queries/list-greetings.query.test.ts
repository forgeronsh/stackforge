import { testApp } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import hello from "../../../app.ts";
import { greetings } from "../data/tables/greetings.table.ts";
import { listGreetings } from "./list-greetings.query.ts";

test("lists the greetings, newest first", async () => {
  const app = testApp({ app: hello, definitions: [greetings, listGreetings] });
  await app.seed(greetings, { name: "Ada", saidAt: new Date("2027-01-01T10:00:00Z") });
  await app.seed(greetings, { name: "Grace", saidAt: new Date("2027-01-02T10:00:00Z") });
  const listed = await app.run(listGreetings, {});
  expect(listed.map((g) => g.name)).toEqual(["Grace", "Ada"]);
  expect(listed[0]!.saidAt).toBeInstanceOf(Date);
  expect(await app.run(listGreetings, { limit: 1 })).toHaveLength(1);
});
