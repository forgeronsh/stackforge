// Who stands behind each role. Nobody approves their own request: the person who asks is left out
// of every role, and Direction answers when a role has nobody else.
import { service, type Context } from "@stackforge/sdk";

import type { Approvers, Role } from "../../../shared/flow/flow.ts";
import { firstSetup, type SetupRow } from "../domain/entities/setup.entity.ts";

/** The directory gives 50 people of a team at most. */
const TEAM_LIMIT = 50;

export const approvers = service("approvers", ({ directory, setups }: Context) => {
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

  return {
    setup,
    async of(requesterId: string, ownerId: string | null): Promise<Approvers> {
      const row = await setup();
      const requester = await directory.find(requesterId);
      const managers = (requester?.teams ?? []).flatMap((t) => row.managers[t] ?? []);
      const others = (ids: readonly string[]) => ids.filter((id) => id !== requesterId);
      const active = async (ids: readonly string[]) =>
        others((await directory.get([...new Set(ids)])).map((p) => p.id));
      const [direction, finance, it, hr, office, manager, owner] = await Promise.all([
        holders(row, "direction"),
        holders(row, "finance"),
        holders(row, "it"),
        holders(row, "hr"),
        holders(row, "office"),
        active(managers),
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
