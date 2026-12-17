import { vo, z } from "@stackforge/sdk";

/** The short name of a team that starts its issue keys: `OPS` gives OPS-142. */
export const TeamKey = vo(
  "TeamKey",
  z
    .string()
    .trim()
    .toUpperCase()
    .regex(
      /^[A-Z][A-Z0-9]{0,6}$/,
      "A team key is 1 to 7 letters or digits, starting with a letter.",
    ),
);
