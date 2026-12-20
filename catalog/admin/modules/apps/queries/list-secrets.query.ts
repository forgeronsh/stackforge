import { query, z } from "@stackforge/sdk";

export const listSecrets = query(
  {
    name: "apps.secrets",
    description:
      "The secrets an app declares and whether each has a value in the Vault, when and by whom. Never a value.",
    access: "read",
    input: z.object({ app: z.string().min(1) }),
    output: z.object({
      secrets: z.array(
        z.object({
          name: z.string(),
          why: z.string(),
          set: z.boolean(),
          updated_at: z.string().nullable(),
          updated_by: z.string().nullable(),
        }),
      ),
    }),
  },
  async ({ app }, { admin }) => admin.apps.secrets(app),
);
