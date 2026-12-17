import { vo, z } from "@stackforge/sdk";

/** A tag: lower case letters, digits and hyphens, like `meeting` or `q1-plan`. */
export const Tag = vo(
  "Tag",
  z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{0,29}$/, "A tag is 1 to 30 letters, digits or hyphens."),
  {
    /** The tags without duplicates, in the order given. */
    unique: (_tag, tags: readonly string[]) => [...new Set(tags)],
  },
);
