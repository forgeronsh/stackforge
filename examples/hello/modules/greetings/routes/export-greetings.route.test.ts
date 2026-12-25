import { testApp } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import app from "../../../app.ts";
import { greetings } from "../data/tables/greetings.table.ts";
import { exportGreetings } from "./export-greetings.route.ts";

test("the file has a line per greeting", async () => {
  const hello = testApp({ app, definitions: [greetings, exportGreetings] });
  await hello.seed(greetings, { name: "Ada", message: "Hello, Ada!" });
  const file = await hello.fetch("/greetings.csv");
  expect(await file.text()).toBe(
    'Name,Greeting,Said at\r\nAda,"Hello, Ada!",2027-01-01T09:00:00.000Z\r\n',
  );
});
