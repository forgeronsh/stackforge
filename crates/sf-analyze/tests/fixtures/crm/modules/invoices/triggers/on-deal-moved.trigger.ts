import { on, trigger } from "@stackforge/sdk";
import { dealsApi } from "../../deals/index";

export const onDealMoved = trigger(
  { name: "create-invoice-draft", on: on.event("deal.moved", { mode: "queue" }) },
  async ({ dealId, to }, { invoices }) => {
    if (to === "won") await invoices.draftFor(dealId);
  },
);
