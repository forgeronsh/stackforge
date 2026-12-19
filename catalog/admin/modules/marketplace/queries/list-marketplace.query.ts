import { query, z } from "@stackforge/sdk";

import { Marketplace } from "../../../shared/views.ts";

export const listMarketplace = query(
  {
    name: "marketplace.list",
    description:
      "Forgeron's apps the Organization can install, what each asks for, and who asked for it.",
    access: "request",
    output: Marketplace,
    input: z.object({}),
  },
  async (_input, { admin }) => admin.marketplace.list(),
);
