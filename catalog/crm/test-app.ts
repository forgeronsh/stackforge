// The app mounted in memory for the tests: every declaration of every module, on HostFake.
import { testApp, type TestAppOptions } from "@stackforge/sdk/testing";

import crm from "./app.ts";
import { fileIssue, issueStates, listTeams } from "./bridges/tasks.consume.ts";
import { addToList } from "./modules/lists/actions/add-to-list.action.ts";
import { moveListed } from "./modules/lists/actions/move-listed.action.ts";
import { noteListed } from "./modules/lists/actions/note-listed.action.ts";
import { removeFromList } from "./modules/lists/actions/remove-from-list.action.ts";
import { removeView } from "./modules/lists/actions/remove-view.action.ts";
import { saveList } from "./modules/lists/actions/save-list.action.ts";
import { saveView } from "./modules/lists/actions/save-view.action.ts";
import { trashList } from "./modules/lists/actions/trash-list.action.ts";
import { listed } from "./modules/lists/data/tables/listed.table.ts";
import { lists } from "./modules/lists/data/tables/lists.table.ts";
import { views } from "./modules/lists/data/tables/views.table.ts";
import { getList } from "./modules/lists/queries/get-list.query.ts";
import { getLists } from "./modules/lists/queries/get-lists.query.ts";
import { orderStages } from "./modules/pipeline/actions/order-stages.action.ts";
import { saveSettings } from "./modules/pipeline/actions/save-settings.action.ts";
import { saveStage } from "./modules/pipeline/actions/save-stage.action.ts";
import { setTarget } from "./modules/pipeline/actions/set-target.action.ts";
import { settings } from "./modules/pipeline/data/tables/settings.table.ts";
import { stages } from "./modules/pipeline/data/tables/stages.table.ts";
import { targets } from "./modules/pipeline/data/tables/targets.table.ts";
import { pipelineApi } from "./modules/pipeline/index.ts";
import { getSetup } from "./modules/pipeline/queries/get-setup.query.ts";
import { board } from "./modules/pipeline/services/board.service.ts";
import { addStep } from "./modules/records/actions/add-step.action.ts";
import { createCompany } from "./modules/records/actions/create-company.action.ts";
import { createDeal } from "./modules/records/actions/create-deal.action.ts";
import { createIssue } from "./modules/records/actions/create-issue.action.ts";
import { createPerson } from "./modules/records/actions/create-person.action.ts";
import { defineField } from "./modules/records/actions/define-field.action.ts";
import { editCompanies } from "./modules/records/actions/edit-companies.action.ts";
import { editDeals } from "./modules/records/actions/edit-deals.action.ts";
import { editField } from "./modules/records/actions/edit-field.action.ts";
import { editPerson } from "./modules/records/actions/edit-person.action.ts";
import { editStep } from "./modules/records/actions/edit-step.action.ts";
import { finishStep } from "./modules/records/actions/finish-step.action.ts";
import { importCompanies } from "./modules/records/actions/import-companies.action.ts";
import { moveDeals } from "./modules/records/actions/move-deals.action.ts";
import { removeField } from "./modules/records/actions/remove-field.action.ts";
import { removeStage } from "./modules/records/actions/remove-stage.action.ts";
import { restoreRecords } from "./modules/records/actions/restore-records.action.ts";
import { restoreStage } from "./modules/records/actions/restore-stage.action.ts";
import { trashRecords } from "./modules/records/actions/trash-records.action.ts";
import { undoMove } from "./modules/records/actions/undo-move.action.ts";
import { writeEntry } from "./modules/records/actions/write-entry.action.ts";
import { activity } from "./modules/records/data/tables/activity.table.ts";
import { companies } from "./modules/records/data/tables/companies.table.ts";
import { deals } from "./modules/records/data/tables/deals.table.ts";
import { issues } from "./modules/records/data/tables/issues.table.ts";
import { people } from "./modules/records/data/tables/people.table.ts";
import { steps } from "./modules/records/data/tables/steps.table.ts";
import { answerReceived } from "./modules/records/messages/answer-received.message.tsx";
import { dealPolicy } from "./modules/records/policies/deal.policy.ts";
import { recordPolicy } from "./modules/records/policies/record.policy.ts";
import { findRecords } from "./modules/records/queries/find-records.query.ts";
import { getRecord } from "./modules/records/queries/get-record.query.ts";
import { getReports } from "./modules/records/queries/get-reports.query.ts";
import { getToday } from "./modules/records/queries/get-today.query.ts";
import { listCompanies } from "./modules/records/queries/list-companies.query.ts";
import { listDeals } from "./modules/records/queries/list-deals.query.ts";
import { listFields } from "./modules/records/queries/list-fields.query.ts";
import { listIssues } from "./modules/records/queries/list-issues.query.ts";
import { listPeople } from "./modules/records/queries/list-people.query.ts";
import { listTeam } from "./modules/records/queries/list-team.query.ts";
import { matchCompanies } from "./modules/records/queries/match-companies.query.ts";
import { exportCompanies } from "./modules/records/routes/export-companies.route.ts";
import { ledger } from "./modules/records/services/ledger.service.ts";
import { reader } from "./modules/records/services/reader.service.ts";
import { tasksApp } from "./modules/records/services/tasks.service.ts";
import { mailReceived } from "./modules/records/triggers/mail-received.trigger.ts";
import { mailReturned } from "./modules/records/triggers/mail-returned.trigger.ts";

const definitions = [
  addToList,
  moveListed,
  noteListed,
  removeFromList,
  removeView,
  saveList,
  saveView,
  trashList,
  listed,
  lists,
  views,
  getList,
  getLists,
  orderStages,
  saveSettings,
  saveStage,
  setTarget,
  settings,
  stages,
  targets,
  pipelineApi,
  getSetup,
  board,
  addStep,
  createCompany,
  createDeal,
  createPerson,
  defineField,
  editCompanies,
  editDeals,
  editField,
  editPerson,
  editStep,
  finishStep,
  importCompanies,
  moveDeals,
  removeField,
  removeStage,
  restoreRecords,
  restoreStage,
  trashRecords,
  undoMove,
  writeEntry,
  activity,
  companies,
  deals,
  people,
  steps,
  dealPolicy,
  recordPolicy,
  findRecords,
  getRecord,
  getReports,
  getToday,
  listCompanies,
  listDeals,
  listFields,
  listPeople,
  listTeam,
  matchCompanies,
  exportCompanies,
  ledger,
  reader,
  answerReceived,
  fileIssue,
  issueStates,
  listTeams,
  createIssue,
  issues,
  listIssues,
  tasksApp,
  mailReceived,
  mailReturned,
];

/** Ada manages the CRM; Bob is a member. `.as({ profile, id })` switches person. */
export const mount = (options: Pick<TestAppOptions, "providers"> = {}) =>
  testApp({
    ...options,
    app: crm,
    definitions,
    people: {
      p_ada: { email: "ada@moreau.example", name: "Ada Roy" },
      p_bob: { email: "bob@moreau.example", name: "Bob Morel" },
    },
  }).as({ profile: "manager", id: "p_ada" });

export const bob = { profile: "member", id: "p_bob" } as const;

/** Transalp, with Nadia who works there, and a deal in the first stage. */
export async function withDeal(options: Parameters<typeof mount>[0] = {}) {
  const app = mount(options);
  const company = await app.run(createCompany, { name: "Transalp", website: "transalp.eu" });
  const person = await app.run(createPerson, {
    name: "Nadia Roche",
    companyId: company.id,
    email: "nadia@transalp.example",
  });
  const deal = await app.run(createDeal, {
    name: "Alps route",
    companyId: company.id,
    value: 36000,
    personIds: [person.id],
  });
  return { app, company, person, deal };
}
