// A request before it leaves: a draft, or one sent back that is written again.
import { domainError, service, type Context } from "@stackforge/sdk";

import type { ValuesOf } from "../../../shared/flow/form.ts";
import type { RequestTypeRow } from "../../types/index.ts";
import {
  draftOf,
  Request,
  type FileValue,
  type RequestRow,
} from "../domain/entities/request.entity.ts";
import type { TypesApi } from "./desk.service.ts";

export interface Written {
  id?: string | undefined;
  type: string;
  values: ValuesOf;
  files: readonly FileValue[];
}

/** Where the files a person joined are kept: nobody else can join them to a request. */
export const uploadsOf = (personId: string): string => `up/${personId}/`;

export const writer = service("writer", (ctx: Context) => {
  const { desk, files: store, ids, person } = ctx;
  const types = (): TypesApi => ctx.modules.types as TypesApi;

  const start = async (typeId: string): Promise<RequestRow> => {
    const type: RequestTypeRow = await types().get(typeId);
    if (!type.live && !person.has("admin"))
      throw domainError("CONFLICT", `${type.name} is closed for now.`);
    return draftOf(type, { id: ids.next("rq"), personId: person.id });
  };

  /** A draft takes the questions and the rules of today; a request sent back keeps its own. */
  const refresh = async (row: RequestRow): Promise<RequestRow> => {
    if (row.status !== "draft") return row;
    const fresh = await start(row.typeId);
    return { ...fresh, id: row.id, files: row.files };
  };

  return {
    /** The request with these answers, not saved yet, and the row as it was, if any. */
    async write(input: Written): Promise<{ before: RequestRow | null; next: RequestRow }> {
      const before: RequestRow | null = input.id ? await desk.owned(input.id) : null;
      const row = before ? await refresh(before) : await start(input.type);
      const had = new Set(before?.files.map((f) => f.key));
      for (const file of input.files) {
        if (had.has(file.key)) continue;
        if (!file.key.startsWith(uploadsOf(person.id)) || !(await store.head(file.key)))
          throw domainError("INVALID_INPUT", `${file.name} did not arrive. Join it again.`);
      }
      return { before, next: Request.write(row, input.values, input.files) };
    },
  };
});
