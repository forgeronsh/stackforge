// What the spaces module offers the others: a space, and what a person may do in it.
import { publicApi, type Person } from "@stackforge/sdk";

import { subjectsOf, type Role } from "../../shared/access.ts";
import { Access, type AccessRow } from "./domain/entities/access.entity.ts";
import type { SpaceRow } from "./domain/entities/space.entity.ts";

export { RoleValue } from "./domain/entities/access.entity.ts";
export { Space, type SpaceRow } from "./domain/entities/space.entity.ts";
export type { listSpaces } from "./queries/list-spaces.query.ts";

export type SpaceRole = Role | "owner";

export const spacesApi = publicApi("spaces", ({ spaces, grants }) => ({
  /** The space, or NOT_FOUND for who does not open it. */
  space: (id: string): Promise<SpaceRow> => spaces.get(id),
  /** What this person does in the space: their strongest role; null for a space they do not open. */
  roleOf: async (
    space: SpaceRow,
    person: Pick<Person, "id" | "teams">,
  ): Promise<SpaceRole | null> => {
    if (space.ownerId === person.id) return "owner";
    const lines: AccessRow[] = await grants.list({ where: { spaceId: space.id } });
    return lines[0] ? Access.best(lines[0], lines, subjectsOf(person)) : null;
  },
}));

/** The operations the screens call, as types. */
export type { createSpace } from "./actions/create-space.action.ts";
export type { deleteSpace } from "./actions/delete-space.action.ts";
export type { setAccess } from "./actions/set-access.action.ts";
export type { updateSpace } from "./actions/update-space.action.ts";
export type { getAccess } from "./queries/get-access.query.ts";
