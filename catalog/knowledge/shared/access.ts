// Who reaches what in Knowledge, in one place: the rights of every table are built from these
// filters, and the framework applies them to each read and write a person makes.
//
// A page takes the rights of its space. Sharing one page with someone adds to them, and never
// takes away. A private page (no space) belongs to its author alone, unless they share it.
import type { Person } from "@stackforge/sdk";

/** What someone may do on a space or on one page. */
export const ROLES = ["read", "comment", "edit"] as const;
export type Role = (typeof ROLES)[number];

type Who = Pick<Person, "id" | "teams">;

/** The names access is given to that hold this person: everyone, their teams, themselves. */
export const subjectsOf = (person: Who): string[] => [
  "everyone",
  ...person.teams.map((team) => `team:${team}`),
  person.id,
];

const given = (person: Who, roles: readonly Role[]) => ({
  access: { some: { subject: { in: subjectsOf(person) }, role: { in: roles } } },
});

/** The spaces a person opens. */
export const readableSpace = (person: Who) => ({
  OR: [{ ownerId: person.id }, given(person, ROLES)],
});

/** The spaces a person writes in. */
export const editableSpace = (person: Who) => ({
  OR: [{ ownerId: person.id }, given(person, ["edit"])],
});

/** The pages a person opens: a draft shows only to those who can write it. */
export const readablePage = (person: Who) => ({
  OR: [
    editorOfPlace(person),
    { status: "published" as const, space: given(person, ROLES) },
    { shares: { some: { personId: person.id } } },
  ],
});

/** The pages a person comments. */
export const commentablePage = (person: Who) => ({
  OR: [
    editorOfPlace(person),
    { status: "published" as const, space: given(person, ["comment"]) },
    { shares: { some: { personId: person.id, role: { in: ["comment", "edit"] as Role[] } } } },
  ],
});

/** The pages a person writes. */
export const writablePage = (person: Who) => ({
  OR: [editorOfPlace(person), { shares: { some: { personId: person.id, role: "edit" as const } } }],
});

/** Those who write every page of the place it is in, drafts included. */
export const editorOfPlace = (person: Who) => ({
  OR: [
    { spaceId: null, ownerId: person.id },
    { space: { ownerId: person.id } },
    { space: given(person, ["edit"]) },
  ],
});
