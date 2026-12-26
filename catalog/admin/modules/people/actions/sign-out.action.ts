import { action, z } from "@stackforge/sdk";

export const signOut = action(
  {
    name: "people.signOut",
    description: "Ends every session of a person, on every device; they can sign in again.",
    access: "admin",
    input: z.object({ person: z.string().min(1) }),
  },
  async ({ person }, { admin }) => {
    await admin.members.signOut(person);
    return { person };
  },
);
