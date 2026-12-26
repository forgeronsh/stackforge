import { domainError, query, z } from "@stackforge/sdk";

import type { LeaveRow } from "../domain/entities/leave.entity.ts";

export const openCertificate = query(
  {
    name: "timeoff.openCertificate",
    description: "A short-lived address of the certificate of a leave, for the person and HR.",
    access: "read",
    interfaces: ["web", "api"],
    input: z.object({ id: z.string() }),
    output: z.object({ url: z.string() }),
  },
  async ({ id }, { leaves, files }) => {
    const leave: LeaveRow = await leaves.get(id);
    // Null too for who may not open it: the right is on the field.
    if (leave.certificateKey === null || (await files.head(leave.certificateKey)) === null)
      throw domainError("NOT_FOUND", "There is no certificate to open.");
    return { url: (await files.url(leave.certificateKey)).url };
  },
);
