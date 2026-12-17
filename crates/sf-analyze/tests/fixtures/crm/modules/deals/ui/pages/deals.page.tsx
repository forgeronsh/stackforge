import { page, useQuery, useAction } from "@stackforge/sdk";
import { listDeals } from "../../queries/list-deals.query";
import { moveDeal } from "../../actions/move-deal.action";

export const dealsBoard = page(
  { name: "deals.board", path: "/deals", title: "Deals", access: "read" },
  function DealsBoard() {
    const { data } = useQuery(listDeals, {});
    const move = useAction(moveDeal);
    return (
      <ul>
        {data.map((d) => (
          <li onClick={() => move({ dealId: d.id, to: "won" })}>{d.title}</li>
        ))}
      </ul>
    );
  },
);
