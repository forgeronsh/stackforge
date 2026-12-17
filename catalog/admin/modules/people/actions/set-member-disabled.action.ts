import { action, z } from "@stackforge/sdk";

export const setMemberDisabled = action(
  {
    name: "people.setDisabled",
    description: "Turns a person off (their sessions end at once) or back on.",
    access: "admin",
    input: z.object({ person: z.string().min(1), disabled: z.boolean() }),
  },
  async ({ person, disabled }, { admin }) => {
    await admin.members.setDisabled(person, disabled);
    return { person, disabled };
  },
);
