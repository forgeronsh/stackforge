/** An Organization of the console and what its hosts measured, for the tests of its pages. */
import type { MetricsView } from "@stackforge/contracts/host-api";

import type { AppMetrics } from "../src/console-metrics.ts";
import type { OrganizationView, OrgHere } from "../src/console-model.ts";

export const here = (over: Partial<OrganizationView>, now = Date.now()): OrgHere => {
  const org: OrganizationView = {
    handle: "acme",
    name: "Acme",
    signIn: "https://acme.forgeron.test",
    joined: true,
    forgeron: true,
    defaultApp: null,
    apps: [],
    members: [],
    invitations: [],
    mcp: { classic: false, connections: [], log: [] },
    ...over,
  };
  return {
    account: { handle: "lea", name: "Lea", email: "lea@forgeron.test", devices: [] },
    organizations: [org],
    org,
    nonce: "nonce",
    now,
  };
};

export const metricsOf = (
  app: string,
  slug: string,
  total: { runs: number; errors: number; p50: number | null; p95: number | null },
  over: Partial<MetricsView> = {},
): AppMetrics => ({
  app,
  slug,
  metrics: { step: "hour", points: [], total, names: [], calls: [], counts: {}, ...over },
});
