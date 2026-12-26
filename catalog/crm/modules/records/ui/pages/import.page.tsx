import { page } from "@stackforge/sdk";

import { App } from "../../../../shared/ui/app.tsx";

export const importPage = page(
  { name: "import", path: "/import", title: "Import", access: "read" },
  App,
);
