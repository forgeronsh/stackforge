import { page } from "@stackforge/sdk";

import { App } from "../../../../shared/ui/app.tsx";

export const companyPage = page(
  { name: "company", path: "/companies/:id", title: "Company", access: "read" },
  App,
);
