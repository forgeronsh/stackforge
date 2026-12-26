// The app mounted in memory for the tests: every declaration, on HostFake, with an Organization
// in memory (OrgFake) answering the Administration ops. Camille is an admin, Jules a member;
// Notes waits for a version that asks to send mail.
import { OrgFake, testApp, type TestApp } from "@stackforge/sdk/testing";

import adminApp from "./app.ts";
import { approveVersion } from "./modules/apps/actions/approve-version.action.ts";
import { setTrustPolicy } from "./modules/apps/actions/set-trust-policy.action.ts";
import { declineVersion } from "./modules/apps/actions/decline-version.action.ts";
import { rollBack } from "./modules/apps/actions/roll-back.action.ts";
import { setAccess } from "./modules/apps/actions/set-access.action.ts";
import { deleteSecret, setSecret } from "./modules/apps/actions/set-secret.action.ts";
import { getTrustPolicy } from "./modules/apps/queries/get-trust-policy.query.ts";
import { getOverview } from "./modules/apps/queries/get-overview.query.ts";
import { getVersions } from "./modules/apps/queries/get-versions.query.ts";
import { listApps } from "./modules/apps/queries/list-apps.query.ts";
import { listSecrets } from "./modules/apps/queries/list-secrets.query.ts";
import { dismissRequests } from "./modules/marketplace/actions/dismiss-requests.action.ts";
import { installApp } from "./modules/marketplace/actions/install-app.action.ts";
import { requestApp } from "./modules/marketplace/actions/request-app.action.ts";
import { listMarketplace } from "./modules/marketplace/queries/list-marketplace.query.ts";
import { searchAudit } from "./modules/audit/queries/search-audit.query.ts";
import { inviteMember } from "./modules/people/actions/invite-member.action.ts";
import {
  cancelInvitation,
  renewInvitation,
} from "./modules/people/actions/change-invitation.action.ts";
import { deleteTeam } from "./modules/people/actions/delete-team.action.ts";
import { signOut } from "./modules/people/actions/sign-out.action.ts";
import { disconnectAssistant } from "./modules/security/actions/disconnect-assistant.action.ts";
import { setSignIn } from "./modules/security/actions/set-sign-in.action.ts";
import { getSignIn } from "./modules/security/queries/get-sign-in.query.ts";
import { listAssistants } from "./modules/security/queries/list-assistants.query.ts";
import { putTeam } from "./modules/people/actions/put-team.action.ts";
import { setMemberDisabled } from "./modules/people/actions/set-member-disabled.action.ts";
import { setTeamMember } from "./modules/people/actions/set-team-member.action.ts";
import { listMembers } from "./modules/people/queries/list-members.query.ts";
import { listTeams } from "./modules/people/queries/list-teams.query.ts";

const definitions = [
  listMembers,
  listTeams,
  inviteMember,
  setMemberDisabled,
  putTeam,
  setTeamMember,
  deleteTeam,
  renewInvitation,
  cancelInvitation,
  signOut,
  getSignIn,
  setSignIn,
  listAssistants,
  disconnectAssistant,
  listApps,
  getOverview,
  getVersions,
  getTrustPolicy,
  setTrustPolicy,
  setAccess,
  approveVersion,
  declineVersion,
  rollBack,
  listSecrets,
  setSecret,
  deleteSecret,
  listMarketplace,
  installApp,
  requestApp,
  dismissRequests,
  searchAudit,
];

export const CAMILLE = "per_01JF0000000000000000CAM1LE";
export const JULES = "per_01JF00000000000000000JULES";

/** A fresh Organization, and the app as Camille (an admin); `.as({ member: JULES })` for Jules. */
export function mount() {
  // The host audits each call; the Organization reads it back for audit.search.
  let host: TestApp["host"] | undefined;
  const org = new OrgFake({
    people: {
      [CAMILLE]: { email: "camille@moreau.fr", name: "Camille Moreau", teams: ["admin"] },
      [JULES]: { email: "jules@moreau.fr", name: "Jules Petit" },
    },
    apps: {
      notes: {
        appId: "forgeron.notes",
        name: "Notes",
        profiles: {
          reader: { label: "Reader", levels: ["read"] },
          writer: { label: "Writer", levels: ["read", "write", "delete"], default: true },
          manager: { label: "Manager", levels: ["read", "write", "delete", "admin"] },
        },
        access: { "team:admin": { kind: "all" }, everyone: { kind: "profile", profile: "writer" } },
        secrets: { NOTES_KEY: "Reads the notes service." },
        live: {
          version: "1.0.0",
          permissions: { "mcp.expose": { level: "sensitive", why: "Let Claude read notes." } },
        },
        waiting: {
          version: "1.1.0",
          added: ["email.send"],
          permissions: {
            "mcp.expose": { level: "sensitive", why: "Let Claude read notes." },
            "email.send": { level: "sensitive", why: "Mail a note to a colleague." },
          },
        },
      },
    },
    marketplace: [
      {
        app_id: "forgeron.tasks",
        name: "Tasks",
        summary: "Track the work of every team.",
        version: "0.1.0",
        publisher: "forgeron",
        permissions: [
          { permission: "mcp.expose", level: "sensitive", why: "Let an assistant file issues." },
        ],
      },
    ],
    audit: () => host?.audit ?? [],
    now: () => "2027-01-01T09:00:00Z",
  });
  const app = testApp({
    app: adminApp,
    definitions,
    org,
    people: {
      [CAMILLE]: { email: "camille@moreau.fr", name: "Camille Moreau", teams: ["admin"] },
      [JULES]: { email: "jules@moreau.fr", name: "Jules Petit" },
    },
  });
  host = app.host;
  return { org, app, camille: app.as({ member: CAMILLE }), jules: app.as({ member: JULES }) };
}
