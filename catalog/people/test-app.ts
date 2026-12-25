// The app mounted in memory for the tests: every declaration of every module, and a small company.
import { testApp } from "@stackforge/sdk/testing";

import peopleApp from "./app.ts";
import { addMembers } from "./modules/directory/actions/add-members.action.ts";
import { addPerson } from "./modules/directory/actions/add-person.action.ts";
import { changePerson } from "./modules/directory/actions/change-person.action.ts";
import { editChange } from "./modules/directory/actions/edit-change.action.ts";
import { editProfile } from "./modules/directory/actions/edit-profile.action.ts";
import { linkAccount } from "./modules/directory/actions/link-account.action.ts";
import { removeTeam } from "./modules/directory/actions/remove-team.action.ts";
import { saveTeam } from "./modules/directory/actions/save-team.action.ts";
import { changes } from "./modules/directory/data/tables/changes.table.ts";
import { people } from "./modules/directory/data/tables/people.table.ts";
import { profiles } from "./modules/directory/data/tables/profiles.table.ts";
import { teams } from "./modules/directory/data/tables/teams.table.ts";
import { directoryApi } from "./modules/directory/index.ts";
import { startDay } from "./modules/directory/jobs/start-day.job.ts";
import { freeAccounts } from "./modules/directory/queries/free-accounts.query.ts";
import { listChanges } from "./modules/directory/queries/list-changes.query.ts";
import { managerOf } from "./modules/directory/queries/manager-of.query.ts";
import { overview } from "./modules/directory/queries/overview.query.ts";
import { accounts } from "./modules/directory/services/accounts.service.ts";
import { org } from "./modules/directory/services/org.service.ts";
import { addPaper } from "./modules/documents/actions/add-paper.action.ts";
import { publishDocument } from "./modules/documents/actions/publish-document.action.ts";
import { readDocument } from "./modules/documents/actions/read-document.action.ts";
import { remindReaders } from "./modules/documents/actions/remind-readers.action.ts";
import { removePaper } from "./modules/documents/actions/remove-paper.action.ts";
import { startUpload } from "./modules/documents/actions/start-upload.action.ts";
import { updateDocument } from "./modules/documents/actions/update-document.action.ts";
import { documents } from "./modules/documents/data/tables/documents.table.ts";
import { papers } from "./modules/documents/data/tables/papers.table.ts";
import { readings } from "./modules/documents/data/tables/readings.table.ts";
import { documentToRead } from "./modules/documents/messages/document-to-read.message.ts";
import { paperAdded } from "./modules/documents/messages/paper-added.message.ts";
import { listDocuments } from "./modules/documents/queries/list-documents.query.ts";
import { listPapers } from "./modules/documents/queries/list-papers.query.ts";
import { openDocument } from "./modules/documents/queries/open-document.query.ts";
import { openPaper } from "./modules/documents/queries/open-paper.query.ts";
import { audience } from "./modules/documents/services/audience.service.ts";
import { shelf } from "./modules/documents/services/shelf.service.ts";
import { addStep } from "./modules/journeys/actions/add-step.action.ts";
import { cancelJourney } from "./modules/journeys/actions/cancel-journey.action.ts";
import { editStep } from "./modules/journeys/actions/edit-step.action.ts";
import { moveJourney } from "./modules/journeys/actions/move-journey.action.ts";
import { removeStep } from "./modules/journeys/actions/remove-step.action.ts";
import { saveChecklist } from "./modules/journeys/actions/save-checklist.action.ts";
import { startJourney } from "./modules/journeys/actions/start-journey.action.ts";
import { tickStep } from "./modules/journeys/actions/tick-step.action.ts";
import { checklists } from "./modules/journeys/data/tables/checklists.table.ts";
import { journeys } from "./modules/journeys/data/tables/journeys.table.ts";
import { steps } from "./modules/journeys/data/tables/steps.table.ts";
import { stepsGiven } from "./modules/journeys/messages/steps-given.message.ts";
import { listChecklists } from "./modules/journeys/queries/list-checklists.query.ts";
import { listJourneys } from "./modules/journeys/queries/list-journeys.query.ts";
import { checklistBook } from "./modules/journeys/services/checklist-book.service.ts";
import { likePost } from "./modules/news/actions/like-post.action.ts";
import { publishPost } from "./modules/news/actions/publish-post.action.ts";
import { removePost } from "./modules/news/actions/remove-post.action.ts";
import { likes } from "./modules/news/data/tables/likes.table.ts";
import { posts } from "./modules/news/data/tables/posts.table.ts";
import { listNews } from "./modules/news/queries/list-news.query.ts";
import { addCertificate } from "./modules/timeoff/actions/add-certificate.action.ts";
import { ask } from "./modules/timeoff/actions/ask.action.ts";
import { cancel } from "./modules/timeoff/actions/cancel.action.ts";
import { correct } from "./modules/timeoff/actions/correct.action.ts";
import { decide } from "./modules/timeoff/actions/decide.action.ts";
import { remind } from "./modules/timeoff/actions/remind.action.ts";
import { saveRules } from "./modules/timeoff/actions/save-rules.action.ts";
import { tellSick } from "./modules/timeoff/actions/tell-sick.action.ts";
import { entries } from "./modules/timeoff/data/tables/entries.table.ts";
import { leaves } from "./modules/timeoff/data/tables/leaves.table.ts";
import { rules } from "./modules/timeoff/data/tables/rules.table.ts";
import { countDays } from "./modules/timeoff/jobs/count-days.job.ts";
import { certificateMissing } from "./modules/timeoff/messages/certificate-missing.message.ts";
import { timeOffAsked } from "./modules/timeoff/messages/time-off-asked.message.ts";
import { timeOffDecided } from "./modules/timeoff/messages/time-off-decided.message.ts";
import { leavePolicy } from "./modules/timeoff/policies/leave.policy.ts";
import { calendar } from "./modules/timeoff/queries/calendar.query.ts";
import { getTimeOff } from "./modules/timeoff/queries/get-time-off.query.ts";
import { ofPerson } from "./modules/timeoff/queries/of-person.query.ts";
import { openCertificate } from "./modules/timeoff/queries/open-certificate.query.ts";
import { payrollMonth } from "./modules/timeoff/queries/payroll-month.query.ts";
import { toDecide } from "./modules/timeoff/queries/to-decide.query.ts";
import { whoIsAway } from "./modules/timeoff/queries/who-is-away.query.ts";
import { yearOfTimeOff } from "./modules/timeoff/queries/year-of-time-off.query.ts";
import { desk } from "./modules/timeoff/services/desk.service.ts";
import { ledger } from "./modules/timeoff/services/ledger.service.ts";

const definitions = [
  addMembers,
  addPerson,
  changePerson,
  editChange,
  editProfile,
  linkAccount,
  removeTeam,
  saveTeam,
  changes,
  people,
  profiles,
  teams,
  directoryApi,
  startDay,
  freeAccounts,
  listChanges,
  managerOf,
  overview,
  accounts,
  org,
  addPaper,
  publishDocument,
  readDocument,
  remindReaders,
  removePaper,
  startUpload,
  updateDocument,
  documents,
  papers,
  readings,
  documentToRead,
  paperAdded,
  listDocuments,
  listPapers,
  openDocument,
  openPaper,
  audience,
  shelf,
  addStep,
  cancelJourney,
  editStep,
  moveJourney,
  removeStep,
  saveChecklist,
  startJourney,
  tickStep,
  checklists,
  journeys,
  steps,
  stepsGiven,
  listChecklists,
  listJourneys,
  checklistBook,
  likePost,
  publishPost,
  removePost,
  likes,
  posts,
  listNews,
  addCertificate,
  ask,
  cancel,
  correct,
  decide,
  remind,
  saveRules,
  tellSick,
  entries,
  leaves,
  rules,
  countDays,
  certificateMissing,
  timeOffAsked,
  timeOffDecided,
  leavePolicy,
  calendar,
  getTimeOff,
  ofPerson,
  openCertificate,
  payrollMonth,
  toDecide,
  whoIsAway,
  yearOfTimeOff,
  desk,
  ledger,
];

const NAMES = {
  camille: "Camille Roy",
  lea: "Lea Martin",
  tom: "Tom Garnier",
  julie: "Julie Lambert",
};
export type Who = keyof typeof NAMES;

/**
 * Tom reports to Lea, Lea and Julie (HR) to Camille. `as.tom` is the app as Tom. It is Friday,
 * January 1, 2027.
 */
export async function company() {
  const app = testApp({
    app: peopleApp,
    definitions,
    people: Object.fromEntries(
      Object.entries(NAMES).map(([id, name]) => [id, { email: `${id}@moreau.example`, name }]),
    ),
  });
  const as = {
    camille: app.as({ profile: "employee", id: "camille" }),
    lea: app.as({ profile: "employee", id: "lea" }),
    tom: app.as({ profile: "employee", id: "tom" }),
    julie: app.as({ profile: "hr", id: "julie" }),
  };
  const team = await as.julie.run(saveTeam, { name: "Operations", minimum: 2 });
  const add = async (who: Who, title: string, managerId: string | null = null) => {
    const values = { name: NAMES[who], title, managerId, teamId: team.id, startOn: "2020-01-06" };
    const { id } = await as.julie.run(addPerson, values);
    await as.julie.run(linkAccount, { personId: id, memberId: who });
    return id;
  };
  const camille = await add("camille", "Chief executive");
  const lea = await add("lea", "Head of operations", camille);
  const tom = await add("tom", "Customer support", lea);
  const julie = await add("julie", "HR officer", camille);
  return { app, as, team, ids: { camille, lea, tom, julie } };
}
