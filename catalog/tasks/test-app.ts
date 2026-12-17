// The app mounted in memory for the tests: every declaration of every module, on HostFake.
import { testApp } from "@stackforge/sdk/testing";

import tasksApp from "./app.ts";
import { addLabel } from "./modules/teams/actions/add-label.action.ts";
import { addStatus } from "./modules/teams/actions/add-status.action.ts";
import { archiveTeam } from "./modules/teams/actions/archive-team.action.ts";
import { createTeam } from "./modules/teams/actions/create-team.action.ts";
import { editLabel } from "./modules/teams/actions/edit-label.action.ts";
import { editStatus } from "./modules/teams/actions/edit-status.action.ts";
import { joinTeam } from "./modules/teams/actions/join-team.action.ts";
import { leaveTeam } from "./modules/teams/actions/leave-team.action.ts";
import { moveStatus } from "./modules/teams/actions/move-status.action.ts";
import { updateTeam } from "./modules/teams/actions/update-team.action.ts";
import { labels } from "./modules/teams/data/tables/labels.table.ts";
import { statuses } from "./modules/teams/data/tables/statuses.table.ts";
import { teams } from "./modules/teams/data/tables/teams.table.ts";
import { teamCreated } from "./modules/teams/events/team-created.event.ts";
import { teamPolicy } from "./modules/teams/policies/team.policy.ts";
import { getTeam } from "./modules/teams/queries/get-team.query.ts";
import { listTeams } from "./modules/teams/queries/list-teams.query.ts";

const definitions = [
  teams,
  statuses,
  labels,
  teamPolicy,
  teamCreated,
  createTeam,
  updateTeam,
  archiveTeam,
  joinTeam,
  leaveTeam,
  addStatus,
  editStatus,
  moveStatus,
  addLabel,
  editLabel,
  getTeam,
  listTeams,
];

/** Ada is an admin (she sets teams up); `.as({ profile, id })` switches person. */
export const mount = () =>
  testApp({ app: tasksApp, definitions }).as({ profile: "admin", id: "p_ada" });

/** A mounted app with the team OPS (Ada leads it) and its default workflow. */
export async function withTeam() {
  const app = mount();
  const team = await app.run(createTeam, { key: "OPS", name: "Operations" });
  return { app, team };
}
