import { action, z } from "@stackforge/sdk";

/** A team id from its name: `Customer success` is `customer-success`. */
export function teamId(name: string): string {
  const id = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 34)
    .replace(/-+$/, "");
  return /^[a-z]/.test(id) ? id : `team-${id}`.slice(0, 34);
}

export const putTeam = action(
  {
    name: "people.putTeam",
    description: "Creates a team, or renames it; its id comes from its name when none is given.",
    access: "admin",
    output: z.object({ id: z.string(), name: z.string() }),
    input: z.object({ id: z.string().optional(), name: z.string().trim().min(1).max(64) }),
  },
  async ({ id, name }, { admin }) => {
    const team = id ?? teamId(name);
    await admin.teams.put(team, name);
    return { id: team, name };
  },
);
