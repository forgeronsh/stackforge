import { page } from "@stackforge/sdk";

import { App } from "../../../../shared/ui/app.tsx";

export const companiesPage = page(
  { name: "companies", path: "/companies", title: "Companies", access: "read" },
  App,
);
