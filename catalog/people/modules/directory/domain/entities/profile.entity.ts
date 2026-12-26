import { entity, z } from "@stackforge/sdk";

const Words = z.array(z.string().trim().min(1).max(40)).max(20);

export const ProfileFields = z.object({
  email: z.string().trim().max(200),
  phone: z.string().trim().max(40),
  pronouns: z.string().trim().max(40),
  about: z.string().trim().max(600),
  skills: Words,
  clubs: Words,
  /** The day and the month, never the year: `12-19`. */
  birthday: z
    .string()
    .regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "A birthday is a month and a day, MM-DD.")
    .nullable(),
});

/** What a person says of themselves. Its id is the person's. */
export const Profile = entity(
  "Profile",
  z.object({ id: z.string(), personId: z.string(), ...ProfileFields.shape }),
  {},
);
export type ProfileRow = Readonly<z.output<typeof Profile>>;

export const emptyProfile = (personId: string): ProfileRow => ({
  id: personId,
  personId,
  email: "",
  phone: "",
  pronouns: "",
  about: "",
  skills: [],
  clubs: [],
  birthday: null,
});
