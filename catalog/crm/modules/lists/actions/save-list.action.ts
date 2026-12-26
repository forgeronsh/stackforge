import { action, domainError, z } from "@stackforge/sdk";

import { CompanyList, ListFields, ListStep } from "../domain/entities/company-list.entity.ts";

const DEFAULT_STEPS = ["To do", "In progress", "Done"];

export const saveList = action(
  {
    name: "lists.save",
    description:
      "Make a list of companies with steps of its own (To do, In progress and Done unless said), or change one given its listId. A step without an id is new; companies in a step left out go to the first one.",
    access: "write",
    input: z.object({
      listId: z.string().optional(),
      name: ListFields.shape.name.optional(),
      steps: z
        .array(ListStep.extend({ id: z.string().optional() }))
        .min(1)
        .max(20)
        .optional(),
    }),
    output: CompanyList,
  },
  async ({ listId, name, steps }, { lists, ids, realtime }) => {
    const given = steps?.map((s) => ({ id: s.id ?? ids.next("ls"), name: s.name }));
    await realtime.publish("crm", "changed");
    if (listId !== undefined)
      return lists.patch(listId, {
        ...(name === undefined ? {} : { name }),
        ...(given === undefined ? {} : { steps: given }),
      });
    if (name === undefined) throw domainError("INVALID_INPUT", "Name the new list.");
    return lists.insert(
      CompanyList.create({
        id: ids.next("li"),
        name,
        steps: given ?? DEFAULT_STEPS.map((step) => ({ id: ids.next("ls"), name: step })),
      }),
    );
  },
);
