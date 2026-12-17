import { page } from "@stackforge/sdk";
import { deals } from "../../data/tables/deals.table";

export const board = page(
  { name: "deals.board", path: "/deals", title: "Deals", access: "read" },
  () => <div />,
);
