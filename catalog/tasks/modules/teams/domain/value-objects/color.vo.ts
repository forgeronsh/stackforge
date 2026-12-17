import { vo, z } from "@stackforge/sdk";

/** A colour as six hexadecimal digits, `#c8371e`, stored lower case. */
export const Color = vo(
  "Color",
  z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^#[0-9a-f]{6}$/, "A colour is # and six hexadecimal digits."),
);
