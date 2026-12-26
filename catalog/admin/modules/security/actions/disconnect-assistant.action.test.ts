import { expect, test } from "vitest";

import { JULES, mount } from "../../../test-app.ts";
import { listAssistants } from "../queries/list-assistants.query.ts";
import { disconnectAssistant } from "./disconnect-assistant.action.ts";

test("an admin ends the connection of an assistant", async () => {
  const { camille, jules, org } = mount();
  org.connections.push({
    id: "con_1",
    person: JULES,
    client: "Claude",
    created_at: "2026-12-01T09:00:00Z",
    last_used_at: "2026-12-24T09:00:00Z",
  });
  await expect(jules.run(disconnectAssistant, { connection: "con_1" })).rejects.toThrow(/admin/);
  await camille.run(disconnectAssistant, { connection: "con_1" });
  expect(await camille.run(listAssistants, {})).toEqual({ connections: [] });
});
