import { action, z } from "@stackforge/sdk";

import { Listed } from "../domain/entities/company-list.entity.ts";

export const addToList = action(
  {
    name: "lists.add",
    description:
      "Put companies in the first step of a list. Those already in it stay where they are. Returns the companies added.",
    access: "write",
    input: z.object({ listId: z.string(), companyIds: z.array(z.string()).min(1).max(1000) }),
    output: z.object({ added: z.array(z.string()) }),
  },
  async ({ listId, companyIds }, { lists, listed: rows, ids, realtime }) => {
    const list = await lists.get(listId);
    const wanted = [...new Set(companyIds)];
    const there = await rows.list({ where: { listId, companyId: { in: wanted } } });
    const added = wanted.filter((id) => !there.some((r) => r.companyId === id));
    const [last] = await rows.list({ where: { listId }, orderBy: { position: "desc" }, limit: 1 });
    if (added.length > 0)
      await rows.insertMany(
        added.map((companyId, i) =>
          Listed.create({
            id: ids.next("lr"),
            listId,
            companyId,
            stepId: list.steps[0]!.id,
            position: (last?.position ?? 0) + (i + 1) * 1024,
            note: "",
          }),
        ),
      );
    await realtime.publish("crm", "changed");
    return { added };
  },
);
