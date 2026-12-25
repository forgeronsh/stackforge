import { on, trigger } from "@stackforge/sdk";

export const elsewhere = trigger(
  { name: "elsewhere", on: on.event("invoice.paid", { mode: "queue", from: "acme.billing" }) },
  async () => {},
);
