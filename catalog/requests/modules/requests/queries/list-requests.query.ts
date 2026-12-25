import { domainError, query, z } from "@stackforge/sdk";

import { PersonView } from "../../types/index.ts";
import { Request, type RequestRow } from "../domain/entities/request.entity.ts";

const OPEN = ["waiting", "doing", "sent-back"];

export const listRequests = query(
  {
    name: "requests.list",
    description:
      "Requests, the latest first. scope `decide`: those that wait for the person's answer or work; `mine`: those they wrote, drafts included; `all`: everyone's, for an admin (`closed: true` for those that are over). `search` finds words of the title or the number.",
    access: "read",
    input: z.object({
      scope: z.enum(["decide", "mine", "all"]).default("mine"),
      closed: z.boolean().default(false),
      search: z.string().max(200).default(""),
      limit: z.int().min(1).max(500).default(200),
    }),
    output: z.object({
      requests: z.array(Request),
      people: z.array(PersonView),
      /** For the counts of the menu, whatever the scope. */
      toDecide: z.int(),
      sentBack: z.int(),
    }),
  },
  async ({ scope, closed, search, limit }, { modules, person, requests }) => {
    if (scope === "all" && !person.has("admin"))
      throw domainError("FORBIDDEN", "Only an admin sees every request.");
    const waits = { waitingIds: { has: person.id } };
    const where =
      scope === "decide"
        ? waits
        : scope === "mine"
          ? { byId: person.id }
          : { status: { in: closed ? ["approved", "declined", "withdrawn"] : OPEN } };
    const words = search.trim();
    const text = words
      ? { OR: [{ title: { contains: words } }, { num: { contains: words.toUpperCase() } }] }
      : {};
    const [rows, toDecide, sentBack] = await Promise.all([
      requests.list({
        where: { AND: [where, text] },
        // What waits longest is answered first.
        orderBy: scope === "decide" ? { dueAt: "asc" } : { updatedAt: "desc" },
        limit,
      }) as Promise<RequestRow[]>,
      requests.count(waits),
      requests.count({ byId: person.id, status: "sent-back" }),
    ]);
    const ids = rows.flatMap((r) => [r.byId, ...r.waitingIds, ...(r.backById ? [r.backById] : [])]);
    return { requests: rows, people: await modules.types.people(ids), toDecide, sentBack };
  },
);
