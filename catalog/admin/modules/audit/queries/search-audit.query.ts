import { query, z } from "@stackforge/sdk";

import { AuditPage } from "../../../shared/views.ts";

export const searchAudit = query(
  {
    name: "audit.search",
    description:
      "The audit log of every app, newest first, filtered by member, app and decision; before pages back in time.",
    access: "read",
    output: AuditPage,
    input: z.object({
      person: z.string().optional(),
      app: z.string().optional(),
      decision: z.enum(["allow", "deny"]).optional(),
      before: z.string().optional(),
      limit: z.int().min(1).max(200).default(50),
    }),
  },
  async (filter, { admin }) => admin.audit.search(filter),
);
