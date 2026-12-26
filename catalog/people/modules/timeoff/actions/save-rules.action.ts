import { action } from "@stackforge/sdk";

import { Rules } from "../domain/entities/rules.entity.ts";

export const saveRules = action(
  {
    name: "timeoff.saveRules",
    description:
      "Change the rules of time off: whether days are counted, paid leave a month, RTT a year and whether they are lost, the public holidays, who decides.",
    access: "hr",
    input: Rules.omit({ id: true }).partial(),
    output: Rules,
  },
  async (changes, { rules, ledger }) => {
    const next = Rules.create({ ...(await ledger.rules()), ...changes });
    return (await rules.find("org")) === null ? rules.insert(next) : rules.save(next);
  },
);
