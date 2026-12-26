import { module } from "@stackforge/sdk";

export default module({
  name: "tickets",
  description:
    "The requests of the customers: their conversation, their state, when a reply is due.",
  uses: ["desk", "customers"],
});
