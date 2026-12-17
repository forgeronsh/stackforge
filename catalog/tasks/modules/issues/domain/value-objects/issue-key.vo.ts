import { vo, z } from "@stackforge/sdk";

/** An issue's key, team key and number: OPS-142. */
export const IssueKey = vo(
  "IssueKey",
  z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z][A-Z0-9]{0,6}-[1-9][0-9]{0,8}$/, "An issue key is like OPS-142."),
  {
    of: (_key, teamKey: string, number: number) => `${teamKey}-${number}`,
    /** Whether some text looks like a key rather than an id. */
    looksLike: (_key, text: string) =>
      /^[A-Za-z][A-Za-z0-9]{0,6}-[1-9][0-9]{0,8}$/.test(text.trim()),
  },
);
