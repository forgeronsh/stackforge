import { query, z } from "@stackforge/sdk";

import type { DirectoryApi } from "../../directory/index.ts";
import { Leave, type LeaveRow } from "../domain/entities/leave.entity.ts";

export const getTimeOff = query(
  {
    name: "timeoff.get",
    description:
      "One time off, by id. person is an account of the Organization; kind and left are null for who may not know them, and a sick leave never says so here.",
    access: "read",
    input: z.object({ id: z.string() }),
    output: Leave.pick({
      id: true,
      kind: true,
      from: true,
      to: true,
      days: true,
      state: true,
    }).extend({ person: z.string().nullable(), left: z.number().nullable() }),
  },
  async ({ id }, { leaves, ledger, modules, person }) => {
    const leave: LeaveRow = await leaves.get(id);
    const who = await (modules.directory as DirectoryApi).person(leave.personId);
    const close = person.has("hr") || who.memberId === person.id || who.above.includes(person.id);
    const kind = leave.kind === "sick" ? null : leave.kind;
    const left = close && (kind === "paid" || kind === "rtt") ? await ledger.left(who.id) : null;
    return {
      ...leave,
      kind,
      person: who.memberId,
      left: left === null ? null : left[kind as "paid"],
    };
  },
);
