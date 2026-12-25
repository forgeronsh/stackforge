// What the types module offers the requests: the types, who approves for a person, the time to
// answer, and names for ids.
import { publicApi } from "@stackforge/sdk";

import { addWorking } from "../../shared/flow/dates.ts";
import { spanOf } from "./domain/entities/setup.entity.ts";

export type { RequestTypeRow } from "./domain/entities/request-type.entity.ts";
export type { PersonValue } from "./services/directory-book.service.ts";
export { PersonView } from "./services/directory-book.service.ts";

export const typesApi = publicApi("types", ({ approvers, book, catalog }) => ({
  /** The type, or NOT_FOUND. */
  get: catalog.get,
  all: catalog.all,
  /** The people behind each role, for a request of this person. */
  approvers: approvers.of,
  /** When a request that waits from `at` becomes late. */
  dueFrom: async (at: Date): Promise<Date> => addWorking(at, spanOf(await approvers.setup())),
  people: book.people,
}));

/** The queries pages of the requests call, as types. */
export type { findApprovers } from "./queries/find-approvers.query.ts";
export type { listTypes } from "./queries/list-types.query.ts";
