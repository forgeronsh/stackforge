// What the apps module offers the other modules of Administration: its queries, as types for
// their pages (nothing of the server reaches them).
export type { listApps } from "./queries/list-apps.query.ts";
export type { getTrustPolicy } from "./queries/get-trust-policy.query.ts";
export type { listSecrets } from "./queries/list-secrets.query.ts";
export type { getOverview } from "./queries/get-overview.query.ts";
export type { getVersions } from "./queries/get-versions.query.ts";
export type { setAccess } from "./actions/set-access.action.ts";
