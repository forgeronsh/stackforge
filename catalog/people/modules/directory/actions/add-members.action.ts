import { action, z } from "@stackforge/sdk";

import { dayOf } from "../../../shared/days.ts";

export const addMembers = action(
  {
    name: "directory.addMembers",
    description:
      "Add to the directory every member of the Organization who is not in it yet. Their job, team and manager are filled in after.",
    access: "hr",
    input: z.object({ ids: z.array(z.string()).max(1000).optional() }),
    output: z.object({ added: z.number() }),
  },
  async ({ ids }, { org, accounts, clock }) => {
    const free: { id: string; name: string }[] = await accounts.free();
    const chosen = free.filter((m) => ids === undefined || ids.includes(m.id));
    for (const member of chosen)
      await org.add({
        memberId: member.id,
        name: member.name,
        title: "",
        teamId: null,
        managerId: null,
        site: "",
        startOn: dayOf(clock.now()),
        contract: "permanent",
        contractEndOn: null,
        workTime: null,
      });
    return { added: chosen.length };
  },
);
