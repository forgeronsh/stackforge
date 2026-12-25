import { flag } from "@stackforge/sdk";

export const newBoard = flag({
  name: "deals.new-board",
  description: "The new board of the pipeline.",
  until: "2027-03-31",
});
