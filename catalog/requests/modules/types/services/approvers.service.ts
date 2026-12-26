// Who stands behind each role. Nobody approves their own request: the person who asks is left out
// of every role, and Direction answers when a role has nobody else.
import { service, type Context } from "@stackforge/sdk";

import { managerOf } from "../../../bridges/people.consume.ts";
import type { Approvers, Role } from "../../../shared/flow/flow.ts";
import { firstSetup, type SetupRow } from "../domain/entities/setup.entity.ts";

/** The directory gives 50 people of a team at most. */
const TEAM_LIMIT = 50;

export const approvers = service("approvers", ({ bridges, directory, person, setups }: Context) => {
  const setup = async (): Promise<SetupRow> =>
    ((await setups.find("main")) as SetupRow | null) ?? firstSetup();

  /** The people of a role who are still in the Organization. */
  const holders = async (row: SetupRow, role: Role): Promise<string[]> => {
    const { teamId, people } = row.roles[role];
    const [team, named] = await Promise.all([
      teamId === null ? [] : directory.search("", { team: teamId, limit: TEAM_LIMIT }),
      directory.get(people),
    ]);
    return [...new Set([...named, ...team].map((p) => p.id))];
  };

  /**
   * The managers above someone in People, nearest first. Nobody when People is not installed, does
   * not know them or is closed to the one who asks: the manager of their team answers then. A
   * workflow has nobody behind it, and People answers people only.
   */
  const above = async (id: string): Promise<string[]> => {
    if (person.kind !== "user") return [];
    try {
      return (await bridges.call(managerOf, { person: id })).managers;
    } catch {
      return [];
    }
  };

  return {
    setup,
    async of(requesterId: string, ownerId: string | null): Promise<Approvers> {
      const row = await setup();
      const requester = await directory.find(requesterId);
      const ofTeams = (requester?.teams ?? []).flatMap((t) => row.managers[t] ?? []);
      const others = (ids: readonly string[]) => ids.filter((id) => id !== requesterId);
      const active = async (ids: readonly string[]) =>
        others((await directory.get([...new Set(ids)])).map((p) => p.id));
      /** The nearest manager People gives who is still here, else those of their teams. */
      const managers = async () => {
        const chain = await above(requesterId);
        const here = await active(chain);
        const nearest = chain.find((id) => here.includes(id));
        return nearest === undefined ? active(ofTeams) : [nearest];
      };
      const [direction, finance, it, hr, office, manager, owner] = await Promise.all([
        holders(row, "direction"),
        holders(row, "finance"),
        holders(row, "it"),
        holders(row, "hr"),
        holders(row, "office"),
        managers(),
        active(ownerId === null ? [] : [ownerId]),
      ]);
      const last = others(direction);
      const or = (ids: readonly string[]) => (others(ids).length > 0 ? others(ids) : last);
      return {
        direction: last,
        finance: or(finance),
        it: or(it),
        hr: or(hr),
        office: or(office),
        manager: or(manager),
        owner: or(owner),
      };
    },
  };
});
