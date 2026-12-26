// The accounts of the Organization that no one in the directory has yet.
import { service, type Context, type DirectoryPerson } from "@stackforge/sdk";

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const MOST = 50;

export const accounts = service("accounts", ({ directory, people }: Context) => ({
  free: async (): Promise<{ id: string; name: string }[]> => {
    const found = new Map<string, DirectoryPerson>();
    const keep = (members: DirectoryPerson[]) => {
      for (const member of members) if (member.kind === "member") found.set(member.id, member);
      return members.length === MOST;
    };
    // A search gives 50 people at most: past it, one search per first letter.
    if (keep(await directory.search("", { limit: MOST })))
      for (const letter of LETTERS) keep(await directory.search(letter, { limit: MOST }));
    const taken = new Set<string | null>();
    for await (const { memberId } of people.each({})) taken.add(memberId);
    return [...found.values()]
      .filter((m) => !taken.has(m.id))
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  },
}));
