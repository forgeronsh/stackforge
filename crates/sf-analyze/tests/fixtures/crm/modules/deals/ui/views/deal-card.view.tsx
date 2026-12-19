import { view } from "@stackforge/sdk";

export const dealCard = view(
  {
    name: "deal-card",
    kind: "card",
    title: "Deal",
    description: "One deal with its stage and amount.",
    access: "read",
  },
  function DealCard() {
    return <p>deal</p>;
  },
);
