import { app } from "@stackforge/sdk";

export default app({
  id: "moreau.crm",
  name: "CRM",
  summary: "Follow your deals from first call to signed contract.",
  modules: ["companies", "deals", "invoices"],
  interfaces: ["web", "api", "mcp"],

  access: {
    levels: { approve: "Approve discounts above 15%" },
    profiles: {
      sales: { levels: ["read", "write"], default: true },
      manager: { levels: ["read", "write", "delete", "approve"] },
    },
  },

  permissions: {
    "email.send": {
      level: "sensitive",
      why: "Remind the owner of a deal that has not moved for 14 days.",
    },
    "chat.send": { level: "sensitive", why: "Post stale deals in the sales channel." },
    "notifications.in-app": { level: "standard" },
    "jobs.background": { level: "sensitive", why: "Look for stale deals every morning." },
    "mcp.expose": { level: "sensitive", why: "Let assistants list and move deals for the person." },
    "network.fetch": { level: "sensitive", why: "Fetch company data.", targets: ["api.insee.fr"] },
  },

  data: [
    {
      domain: "moreau.customers",
      mode: "read",
      fields: ["name", "siren"],
      why: "Link deals to known customers.",
    },
  ],

  secrets: ["INSEE_API_KEY"],
});
