import { bridge } from "@stackforge/sdk";

export const crmBridge = bridge({
  major: 1,
  provides: {
    moveDeal: { action: "deals.move", version: "1.3.0" },
  },
});
