// What the directory offers the other modules of People.
import { publicApi } from "@stackforge/sdk";

import type { PersonRow } from "./domain/entities/person.entity.ts";
import type { TeamRow } from "./domain/entities/team.entity.ts";
import type { NewPerson } from "./services/org.service.ts";

export { Person, type ContractValue, type PersonRow } from "./domain/entities/person.entity.ts";
export type { TeamRow } from "./domain/entities/team.entity.ts";

export const directoryApi = publicApi("directory", ({ people, teams, org, person }) => ({
  /** The file of the person who acts, or null: an account that HR did not link yet. */
  me: async (): Promise<PersonRow | null> =>
    (await people.list({ where: { memberId: person.id }, limit: 1 }))[0] ?? null,
  person: (id: string): Promise<PersonRow> => people.get(id),
  /** Everyone, those who left included. */
  all: (): Promise<PersonRow[]> => org.all(),
  team: (id: string): Promise<TeamRow | null> => teams.find(id),
  add: (values: NewPerson): Promise<PersonRow> => org.add(values),
  /** The first day of someone who has not started yet. */
  setStart: (id: string, startOn: string): Promise<PersonRow> => people.patch(id, { startOn }),
  /** The last day of someone, or null when they stay. */
  setLeave: (id: string, leaveOn: string | null): Promise<PersonRow> =>
    people.patch(id, { leaveOn }),
  /** Someone who will not come after all, or who will in the end. */
  setGone: (id: string, gone: boolean): Promise<PersonRow> => people.patch(id, { gone }),
}));
export type DirectoryApi = ReturnType<(typeof directoryApi)["create"]>;

// The queries and actions that the pages of the other modules call, as types.
export type { addMembers } from "./actions/add-members.action.ts";
export type { addPerson } from "./actions/add-person.action.ts";
export type { changePerson } from "./actions/change-person.action.ts";
export type { editProfile } from "./actions/edit-profile.action.ts";
export type { linkAccount } from "./actions/link-account.action.ts";
export type { removeTeam } from "./actions/remove-team.action.ts";
export type { saveTeam } from "./actions/save-team.action.ts";
export type { ChangeFieldValue } from "./domain/entities/change.entity.ts";
export type { freeAccounts } from "./queries/free-accounts.query.ts";
export type { listChanges } from "./queries/list-changes.query.ts";
export type { overview } from "./queries/overview.query.ts";
