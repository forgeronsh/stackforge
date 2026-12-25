import { action, z } from "@stackforge/sdk";

import { Profile, ProfileFields } from "../domain/entities/profile.entity.ts";

export const editProfile = action(
  {
    name: "directory.editProfile",
    description:
      "Change what a person says of themselves: email, phone, pronouns, about, skills, clubs, birthday (MM-DD). One's own, or anyone's for HR.",
    access: "write",
    input: ProfileFields.partial().extend({ personId: z.string() }),
    output: Profile,
  },
  // The rights of the table refuse the profile of someone else.
  async ({ personId, ...changes }, { profiles }) => profiles.patch(personId, changes),
);
