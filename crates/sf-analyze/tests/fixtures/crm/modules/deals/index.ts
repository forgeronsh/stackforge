import { publicApi } from "@stackforge/sdk";

export const dealsApi = publicApi("deals", ({ deals }) => ({
  wonDeals: () => deals.list({ stage: "won" }),
}));
