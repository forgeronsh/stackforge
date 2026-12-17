import { publicApi } from "@stackforge/sdk";
import type { CompanyId } from "@shared/ids.vo";

export const companiesApi = publicApi("companies", ({ companies }) => ({
  require: (id: CompanyId) => companies.get(id).then(() => undefined),
  nameOf: (id: CompanyId) => companies.get(id).then((c) => c.name),
}));
