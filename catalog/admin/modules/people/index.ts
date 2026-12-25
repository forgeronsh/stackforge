// What the people module offers the other modules of Administration: its queries, as types for
// their pages (nothing of the server reaches them).
export type { listMembers } from "./queries/list-members.query.ts";
export type { listTeams } from "./queries/list-teams.query.ts";
export type { inviteMember } from "./actions/invite-member.action.ts";
