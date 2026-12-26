import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { getDesk } from "./get-desk.query.ts";

test("a new desk has office hours and reply times before anyone sets them", async () => {
  const app = mount();
  const desk = await app.run(getDesk, {});
  expect(desk).toMatchObject({ inboxes: [], labels: [], admin: true });
  expect(desk.times.reply).toEqual({ key: "1 hour", standard: "4 hours", small: "1 working day" });
  const agent = await app.as({ profile: "agent", id: "p_bob" }).run(getDesk, {});
  expect(agent.admin).toBe(false);
});
