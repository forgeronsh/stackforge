import { app } from "@stackforge/sdk";

export default app({
  id: "moreau.broken",
  name: "Broken",
  modules: ["deals", "ghost"],
  interfaces: ["web", "mcp"],
  permissions: {
    "email.send": { level: "standard" },
    "made.up": { level: "standard" },
  },
  connectors: { crm: { type: "salesforce" } },
});
