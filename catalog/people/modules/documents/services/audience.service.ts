// Who has to read a document, and who did not yet.
import { service, type Context } from "@stackforge/sdk";

import { dayOf } from "../../../shared/days.ts";
import { Person, type DirectoryApi, type PersonRow } from "../../directory/index.ts";
import type { DocumentRow } from "../domain/entities/document.entity.ts";
import type { ReadingRow } from "../domain/entities/reading.entity.ts";

export const audience = service("audience", ({ readings, modules, clock }: Context) => {
  /** Those who are here and can open the app. */
  const everyone = async (): Promise<PersonRow[]> => {
    const all = await (modules.directory as DirectoryApi).all();
    return all.filter((p) => p.memberId !== null && Person.isHere(p, dayOf(clock.now())));
  };
  return {
    everyone,
    missing: async ({ id, version }: DocumentRow): Promise<PersonRow[]> => {
      const read = new Set<string>();
      const rows = readings.each({ where: { documentId: id, version } });
      for await (const row of rows as AsyncIterable<ReadingRow>) read.add(row.personId);
      return (await everyone()).filter((p) => !read.has(p.id));
    },
  };
});
