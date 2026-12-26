import { query, z } from "@stackforge/sdk";

import { CompanyList, Listed } from "../domain/entities/company-list.entity.ts";

const Company = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  ownerId: z.string().nullable(),
});

export const getList = query(
  {
    name: "lists.get",
    description:
      "One list with its steps and its companies in order: the step each is in and its note. Null when it was deleted.",
    access: "read",
    input: z.object({ listId: z.string() }),
    output: z
      .object({ list: CompanyList, rows: z.array(Listed.extend({ company: Company })) })
      .nullable(),
  },
  async ({ listId }, { lists, listed: rows }) => {
    const list = await lists.find(listId);
    if (list === null) return null;
    const found = await rows.list({
      where: { listId },
      orderBy: { position: "asc" },
      limit: 1000,
      with: { company: true },
    });
    return {
      list,
      rows: found.flatMap(({ company, ...row }) =>
        company === null
          ? []
          : [
              {
                ...row,
                stepId: CompanyList.stepOf(list, row.stepId),
                company: {
                  id: company.id,
                  name: company.name,
                  city: company.city,
                  ownerId: company.ownerId,
                },
              },
            ],
      ),
    };
  },
);
