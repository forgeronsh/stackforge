import { expect, test } from "vitest";

import { inboxPlaces } from "./places.ts";

test("an inbox is reached by its name, by its id when the name is taken or empty", () => {
  const places = inboxPlaces([
    { id: "in_1", name: "Support" },
    { id: "in_2", name: "Réclamations & IT" },
    { id: "in_3", name: "support" },
    { id: "in_4", name: "Settings" },
    { id: "in_5", name: "支持" },
  ]).map((x) => x.place);
  expect(places).toEqual(["support", "reclamations-it", "in_3", "in_4", "in_5"]);
});
