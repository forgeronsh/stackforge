import { action, domainError, z } from "@stackforge/sdk";

export const removeDraft = action(
  {
    name: "requests.removeDraft",
    description: "Delete a draft of the person. A request that was sent is withdrawn instead.",
    access: "write",
    input: z.object({ id: z.string() }),
    output: z.object({ id: z.string() }),
  },
  async ({ id }, { desk, requests }) => {
    const row = await desk.owned(id);
    if (row.status !== "draft") throw domainError("CONFLICT", "This request was sent.");
    await requests.delete(id);
    return { id };
  },
);
