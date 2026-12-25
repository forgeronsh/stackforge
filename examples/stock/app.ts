import { app } from "@stackforge/sdk";

export default app({
  id: "local.stock",
  name: "Stock",
  summary: "What is on the shelf, reserved as orders come in.",
  modules: ["stock"],
  interfaces: ["api"],
  permissions: {
    "bridges.consume": { level: "sensitive", why: "Hear of the orders placed in Orders." },
    "bridges.unattended": {
      level: "sensitive",
      why: "Tell Orders that an order is ready, without anyone having to click.",
    },
  },
});
