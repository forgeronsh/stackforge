import { app } from "@stackforge/sdk";

export default app({
  id: "local.orders",
  name: "Orders",
  summary: "What customers ordered, and what is ready to ship.",
  modules: ["orders"],
  interfaces: ["api"],
});
