import { entity, z } from "@stackforge/sdk";

import { ROLES, type Role } from "../../../../shared/access.ts";

export const RoleValue = z.enum(ROLES);

/** `everyone`, a team (`team:sales`) or the id of a person. */
export const Subject = z.string().min(1).max(100);

const AccessSchema = z.object({
  id: z.string(),
  spaceId: z.string(),
  subject: Subject,
  role: RoleValue,
});

export type AccessRow = Readonly<z.output<typeof AccessSchema>>;

export const Access = entity("Access", AccessSchema, {
  /** The strongest role these lines give to someone who answers to `subjects`; null: none. */
  best(_access, lines: readonly AccessRow[], subjects: readonly string[]): Role | null {
    let best = -1;
    for (const line of lines)
      if (subjects.includes(line.subject)) best = Math.max(best, ROLES.indexOf(line.role));
    return ROLES[best] ?? null;
  },
});
