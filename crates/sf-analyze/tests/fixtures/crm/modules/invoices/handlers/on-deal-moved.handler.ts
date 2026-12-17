import { handler } from "@stackforge/sdk";
import { dealsApi } from "../../deals/index";

export const onDealMoved = handler(
  { name: "create-invoice-draft", event: "deal.moved", mode: "queue" },
  async ({ dealId, to }, { invoices }) => {
    if (to === "won") await invoices.draftFor(dealId);
  },
);
