import { table, z } from "@stackforge/sdk";

export const invoices = table("invoices", {
  description: "Invoice drafts",
  row: z.object({ id: z.string(), dealId: z.string(), status: z.enum(["draft", "sent"]) }),
});
