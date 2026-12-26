import { policy } from "@stackforge/sdk";

import type { PersonRow } from "../../directory/index.ts";
import type { RulesRow } from "../domain/entities/rules.entity.ts";

/**
 * Who answers a request: a manager above the person, or HR. Never the person themselves, unless
 * they are HR and nobody is above them.
 */
export const leavePolicy = policy("leave", {
  decide: ({ person }, of: { asker: PersonRow; rules: RulesRow }) =>
    of.asker.memberId === person.id
      ? person.has("hr") && of.asker.above.length === 0
      : person.has("hr") || (of.rules.decide === "manager" && of.asker.above.includes(person.id)),
});
