// The app mounted in memory for the tests: every declaration of every module, on HostFake.
import { testApp } from "@stackforge/sdk/testing";

import tasksApp from "./app.ts";
import { planningApi } from "./modules/planning/index.ts";
import { teamsApi } from "./modules/teams/index.ts";
import { viewsApi } from "./modules/views/index.ts";
import { archiveNotifications } from "./modules/inbox/actions/archive-notifications.action.ts";
import { markRead } from "./modules/inbox/actions/mark-read.action.ts";
import { snoozeNotification } from "./modules/inbox/actions/snooze-notification.action.ts";
import { notifications } from "./modules/inbox/data/tables/notifications.table.ts";
import { onIssueCommented } from "./modules/inbox/handlers/on-issue-commented.handler.ts";
import { onIssueCreated } from "./modules/inbox/handlers/on-issue-created.handler.ts";
import { onIssueSlaAtRisk } from "./modules/inbox/handlers/on-issue-sla-at-risk.handler.ts";
import { onIssueUpdated } from "./modules/inbox/handlers/on-issue-updated.handler.ts";
import { listInbox } from "./modules/inbox/queries/list-inbox.query.ts";
import { deliver } from "./modules/inbox/services/deliver.service.ts";
import { acceptIssue } from "./modules/issues/actions/accept-issue.action.ts";
import { archiveIssue } from "./modules/issues/actions/archive-issue.action.ts";
import { bulkUpdateIssues } from "./modules/issues/actions/bulk-update-issues.action.ts";
import { commentIssue } from "./modules/issues/actions/comment-issue.action.ts";
import { createIssue } from "./modules/issues/actions/create-issue.action.ts";
import { declineIssue } from "./modules/issues/actions/decline-issue.action.ts";
import { fileIssue } from "./modules/issues/actions/file-issue.action.ts";
import { editComment } from "./modules/issues/actions/edit-comment.action.ts";
import { markDuplicate } from "./modules/issues/actions/mark-duplicate.action.ts";
import { moveIssue } from "./modules/issues/actions/move-issue.action.ts";
import { relateIssues } from "./modules/issues/actions/relate-issues.action.ts";
import { reorderIssue } from "./modules/issues/actions/reorder-issue.action.ts";
import { saveRecurrence } from "./modules/issues/actions/save-recurrence.action.ts";
import { saveTemplate } from "./modules/issues/actions/save-template.action.ts";
import { snoozeIssue } from "./modules/issues/actions/snooze-issue.action.ts";
import { subscribeIssue } from "./modules/issues/actions/subscribe-issue.action.ts";
import { trashIssue } from "./modules/issues/actions/trash-issue.action.ts";
import { updateIssue } from "./modules/issues/actions/update-issue.action.ts";
import { comments } from "./modules/issues/data/tables/comments.table.ts";
import { history } from "./modules/issues/data/tables/history.table.ts";
import { identifiers } from "./modules/issues/data/tables/identifiers.table.ts";
import { issues } from "./modules/issues/data/tables/issues.table.ts";
import { recurrences } from "./modules/issues/data/tables/recurrences.table.ts";
import { relations } from "./modules/issues/data/tables/relations.table.ts";
import { snapshots } from "./modules/issues/data/tables/snapshots.table.ts";
import { templates } from "./modules/issues/data/tables/templates.table.ts";
import { issueCommented } from "./modules/issues/events/issue-commented.event.ts";
import { issueCreated } from "./modules/issues/events/issue-created.event.ts";
import { issueSlaAtRisk } from "./modules/issues/events/issue-sla-at-risk.event.ts";
import { issueUpdated } from "./modules/issues/events/issue-updated.event.ts";
import { clearMilestone } from "./modules/issues/handlers/clear-milestone.handler.ts";
import { rekeyTeamIssues } from "./modules/issues/handlers/rekey-team-issues.handler.ts";
import { rollOverCycle } from "./modules/issues/handlers/roll-over-cycle.handler.ts";
import { fileRecurring } from "./modules/issues/jobs/file-recurring.job.ts";
import { snapshotCycles } from "./modules/issues/jobs/snapshot-cycles.job.ts";
import { tidyIssues } from "./modules/issues/jobs/tidy-issues.job.ts";
import { watchSlas } from "./modules/issues/jobs/watch-slas.job.ts";
import { commentPolicy } from "./modules/issues/policies/comment.policy.ts";
import { cycleProgress } from "./modules/issues/queries/cycle-progress.query.ts";
import { findIssues } from "./modules/issues/queries/find-issues.query.ts";
import { getIssue } from "./modules/issues/queries/get-issue.query.ts";
import { issueStates } from "./modules/issues/queries/issue-states.query.ts";
import { issueActivity } from "./modules/issues/queries/issue-activity.query.ts";
import { listIssues } from "./modules/issues/queries/list-issues.query.ts";
import { listTemplates } from "./modules/issues/queries/list-templates.query.ts";
import { projectProgress } from "./modules/issues/queries/project-progress.query.ts";
import { projectsProgress } from "./modules/issues/queries/projects-progress.query.ts";
import { today } from "./modules/issues/queries/today.query.ts";
import { triageQueue } from "./modules/issues/queries/triage-queue.query.ts";
import { finder } from "./modules/issues/services/finder.service.ts";
import { opener } from "./modules/issues/services/opener.service.ts";
import { progress } from "./modules/issues/services/progress.service.ts";
import { tracker } from "./modules/issues/services/tracker.service.ts";
import { addMilestone } from "./modules/planning/actions/add-milestone.action.ts";
import { createProject } from "./modules/planning/actions/create-project.action.ts";
import { editMilestone } from "./modules/planning/actions/edit-milestone.action.ts";
import { postUpdate } from "./modules/planning/actions/post-update.action.ts";
import { saveInitiative } from "./modules/planning/actions/save-initiative.action.ts";
import { scheduleCycles } from "./modules/planning/actions/schedule-cycles.action.ts";
import { updateCycle } from "./modules/planning/actions/update-cycle.action.ts";
import { updateProject } from "./modules/planning/actions/update-project.action.ts";
import { cycles } from "./modules/planning/data/tables/cycles.table.ts";
import { initiatives } from "./modules/planning/data/tables/initiatives.table.ts";
import { milestones } from "./modules/planning/data/tables/milestones.table.ts";
import { projects } from "./modules/planning/data/tables/projects.table.ts";
import { updates } from "./modules/planning/data/tables/updates.table.ts";
import { cycleCompleted } from "./modules/planning/events/cycle-completed.event.ts";
import { milestoneDeleted } from "./modules/planning/events/milestone-deleted.event.ts";
import { rollCycles } from "./modules/planning/jobs/roll-cycles.job.ts";
import { getProject } from "./modules/planning/queries/get-project.query.ts";
import { listCycles } from "./modules/planning/queries/list-cycles.query.ts";
import { listInitiatives } from "./modules/planning/queries/list-initiatives.query.ts";
import { listProjects } from "./modules/planning/queries/list-projects.query.ts";
import { calendar } from "./modules/planning/services/calendar.service.ts";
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
import { teamKeyChanged } from "./modules/teams/events/team-key-changed.event.ts";
import { teamPolicy } from "./modules/teams/policies/team.policy.ts";
import { fileableTeams } from "./modules/teams/queries/fileable-teams.query.ts";
import { getTeam } from "./modules/teams/queries/get-team.query.ts";
import { listPeople } from "./modules/teams/queries/list-people.query.ts";
import { lookup } from "./modules/teams/queries/lookup.query.ts";
import { listTeams } from "./modules/teams/queries/list-teams.query.ts";
import { pinFavorite } from "./modules/views/actions/pin-favorite.action.ts";
import { saveView } from "./modules/views/actions/save-view.action.ts";
import { favorites } from "./modules/views/data/tables/favorites.table.ts";
import { views } from "./modules/views/data/tables/views.table.ts";
import { viewPolicy } from "./modules/views/policies/view.policy.ts";
import { listFavorites } from "./modules/views/queries/list-favorites.query.ts";
import { listViews } from "./modules/views/queries/list-views.query.ts";

const definitions = [
  planningApi,
  teamsApi,
  viewsApi,
  archiveNotifications,
  markRead,
  snoozeNotification,
  notifications,
  onIssueCommented,
  onIssueCreated,
  onIssueSlaAtRisk,
  onIssueUpdated,
  listInbox,
  deliver,
  acceptIssue,
  archiveIssue,
  bulkUpdateIssues,
  commentIssue,
  createIssue,
  declineIssue,
  editComment,
  fileIssue,
  markDuplicate,
  moveIssue,
  relateIssues,
  reorderIssue,
  saveRecurrence,
  saveTemplate,
  snoozeIssue,
  subscribeIssue,
  trashIssue,
  updateIssue,
  comments,
  history,
  identifiers,
  issues,
  recurrences,
  relations,
  snapshots,
  templates,
  issueCommented,
  issueCreated,
  issueSlaAtRisk,
  issueUpdated,
  clearMilestone,
  rekeyTeamIssues,
  rollOverCycle,
  fileRecurring,
  snapshotCycles,
  tidyIssues,
  watchSlas,
  commentPolicy,
  cycleProgress,
  findIssues,
  getIssue,
  issueActivity,
  issueStates,
  listIssues,
  listTemplates,
  projectProgress,
  projectsProgress,
  today,
  triageQueue,
  finder,
  opener,
  progress,
  tracker,
  addMilestone,
  createProject,
  editMilestone,
  postUpdate,
  saveInitiative,
  scheduleCycles,
  updateCycle,
  updateProject,
  cycles,
  initiatives,
  milestones,
  projects,
  updates,
  cycleCompleted,
  milestoneDeleted,
  rollCycles,
  getProject,
  listCycles,
  listInitiatives,
  listProjects,
  calendar,
  addLabel,
  addStatus,
  archiveTeam,
  createTeam,
  editLabel,
  editStatus,
  joinTeam,
  leaveTeam,
  moveStatus,
  updateTeam,
  labels,
  statuses,
  teams,
  teamCreated,
  teamKeyChanged,
  teamPolicy,
  fileableTeams,
  getTeam,
  listTeams,
  listPeople,
  lookup,
  pinFavorite,
  saveView,
  favorites,
  views,
  viewPolicy,
  listFavorites,
  listViews,
];

/** Ada is an admin (she sets teams up); `.as({ profile, id })` switches person. */
export const mount = () =>
  testApp({
    app: tasksApp,
    definitions,
    people: {
      p_ada: { email: "ada@people.test", name: "Ada Martin" },
      p_bob: { email: "bob@people.test", name: "Bob Petit" },
    },
  }).as({ profile: "admin", id: "p_ada" });

/** A mounted app with the team OPS (Ada leads it) and its default workflow. */
export async function withTeam() {
  const app = mount();
  const team = await app.run(createTeam, { key: "OPS", name: "Operations" });
  return { app, team };
}

/** The team OPS with three issues, OPS-1 to OPS-3, in that order. */
export async function withIssues() {
  const { app, team } = await withTeam();
  const make = (title: string) => app.run(createIssue, { teamId: team.id, title });
  const [one, two, three] = [
    await make("Printer jams"),
    await make("Order boxes"),
    await make("Gate 2"),
  ];
  return { app, team, one: one!, two: two!, three: three! };
}
