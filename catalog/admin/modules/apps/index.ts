// What the apps module offers the other modules of Administration: its queries, as types for
// their pages (nothing of the server reaches them).
export type { listApps } from "./queries/list-apps.query.ts";
export type { getTrustPolicy } from "./queries/get-trust-policy.query.ts";
export type { listSecrets } from "./queries/list-secrets.query.ts";
