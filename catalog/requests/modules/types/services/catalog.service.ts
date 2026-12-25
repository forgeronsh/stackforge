// The request types: the defaults of the app, each replaced by what an admin changed, then those
// an admin added.
import { domainError, service, type Context } from "@stackforge/sdk";

import { DEFAULT_TYPES } from "../../../shared/flow/defaults.ts";
import { RequestType, type RequestTypeRow } from "../domain/entities/request-type.entity.ts";

export const catalog = service("catalog", ({ request_types }: Context) => {
  const all = async (): Promise<RequestTypeRow[]> => {
    const saved: RequestTypeRow[] = await request_types.list({ limit: 200 });
    const byId = new Map(saved.map((t) => [t.id, t]));
    const defaults = DEFAULT_TYPES.map((t) => byId.get(t.id) ?? RequestType.create({ ...t }));
    const known = new Set(DEFAULT_TYPES.map((t) => t.id));
    return [...defaults, ...saved.filter((t) => !known.has(t.id))];
  };
  return {
    all,
    async get(id: string): Promise<RequestTypeRow> {
      const found = (await all()).find((t) => t.id === id);
      if (!found) throw domainError("NOT_FOUND", "This request type does not exist.");
      return found;
    },
  };
});
