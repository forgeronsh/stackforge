// Names for ids. The directory writes the id of someone who gave no name yet: an id never reaches
// a page.
import { service, z, type Context, type DirectoryPerson } from "@stackforge/sdk";

export const PersonView = z.object({
  id: z.string(),
  name: z.string(),
  avatar: z.string().nullable(),
  /** Their teams, as a line under the name. */
  team: z.string(),
});
export type PersonValue = z.output<typeof PersonView>;

export const book = service("book", ({ directory }: Context) => ({
  /** The people with these ids; who left is named as such. */
  async people(ids: readonly string[]): Promise<PersonValue[]> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return [];
    const [found, teams] = await Promise.all([directory.get(wanted), directory.teams()]);
    const byId = new Map<string, DirectoryPerson>(found.map((p) => [p.id, p]));
    const names = new Map(teams.map((t) => [t.id, t.name]));
    return wanted.map((id) => {
      const person = byId.get(id);
      if (!person) return { id, name: "Former member", avatar: null, team: "" };
      const team = (person.teams ?? []).flatMap((t) => names.get(t) ?? []).join(", ");
      const name = person.name === id ? "Unnamed member" : person.name;
      return { id, name, avatar: person.avatar, team };
    });
  },
}));
