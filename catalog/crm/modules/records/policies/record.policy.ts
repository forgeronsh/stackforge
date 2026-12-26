import { policy } from "@stackforge/sdk";

import { mayManage, type Manage } from "../../../shared/domain/rights.ts";

/** Who imports, exports and deletes records: what the settings say, a manager always. */
export const recordPolicy = policy("record", {
  manage: ({ person }, rule: Manage) =>
    mayManage({ id: person.id, manager: person.has("manage") }, rule),
});
