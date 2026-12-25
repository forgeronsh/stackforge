import { action, domainError, z } from "@stackforge/sdk";

import type { LeaveRow } from "../domain/entities/leave.entity.ts";

export const addCertificate = action(
  {
    name: "timeoff.addCertificate",
    description:
      "Start sending the certificate of a leave (PDF, PNG or JPEG, 25 MB at most). Only the person and HR open it.",
    access: "write",
    interfaces: ["web", "api"],
    input: z.object({
      id: z.string(),
      size: z.number().int().positive(),
      contentType: z.enum(["application/pdf", "image/png", "image/jpeg"]),
    }),
    output: z.object({ url: z.string(), size: z.number(), partSize: z.number() }),
  },
  async ({ id, size, contentType }, { leaves, files, ids, modules, person }) => {
    const leave: LeaveRow = await leaves.get(id);
    const me = await modules.directory.me();
    if (!person.has("hr") && leave.personId !== me?.id)
      throw domainError("FORBIDDEN", "Only the person or HR adds a certificate.");
    const certificateKey = `certificates/${id}/${ids.next("fi")}`;
    const upload = await files.upload(certificateKey, { size, contentType });
    await leaves.patch(id, { certificateKey });
    return { url: upload.url, size: upload.size, partSize: upload.partSize };
  },
);
