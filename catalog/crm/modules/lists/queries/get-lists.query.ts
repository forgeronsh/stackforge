import { query, z } from "@stackforge/sdk";

import { CompanyList } from "../domain/entities/company-list.entity.ts";
import { SavedView } from "../domain/entities/saved-view.entity.ts";

export const getLists = query(
  {
    name: "lists.all",
    description:
      "The lists of companies with their steps, and the saved views the person sees: theirs and the shared ones. With a companyId, in says which lists hold this company.",
    access: "read",
    input: z.object({ companyId: z.string().optional() }),
    output: z.object({
      lists: z.array(CompanyList),
      views: z.array(SavedView),
      in: z.array(z.string()),
    }),
  },
  async ({ companyId }, { lists, views, listed: rows, person }) => {
    const [all, seen, held] = await Promise.all([
      lists.list({ orderBy: { createdAt: "asc" } }),
      views.list({
        where: { OR: [{ ownerId: person.id }, { shared: true }] },
        orderBy: { createdAt: "asc" },
      }),
      companyId === undefined ? [] : rows.list({ where: { companyId } }),
    ]);
    return { lists: all, views: seen, in: held.map((r) => r.listId) };
  },
);
