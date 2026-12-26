import { query, z } from "@stackforge/sdk";

export const freeAccounts = query(
  {
    name: "directory.accounts",
    description: "The members of the Organization that no one in the directory is linked to.",
    access: "hr",
    input: z.object({}),
    output: z.array(z.object({ id: z.string(), name: z.string() })),
  },
  async (_input, { accounts }) => accounts.free(),
);
