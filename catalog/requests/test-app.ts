// The app mounted in memory for the tests: every declaration of both modules, on HostFake, with
// the people of a small company and who approves.
import { testApp, type TestApp } from "@stackforge/sdk/testing";

import requestsApp from "./app.ts";
import { commentRequest } from "./modules/requests/actions/comment-request.action.ts";
import { decideRequest } from "./modules/requests/actions/decide-request.action.ts";
import { finishTask } from "./modules/requests/actions/finish-task.action.ts";
import { joinFile } from "./modules/requests/actions/join-file.action.ts";
import { openFile } from "./modules/requests/actions/open-file.action.ts";
import { remindApprovers } from "./modules/requests/actions/remind-approvers.action.ts";
import { removeDraft } from "./modules/requests/actions/remove-draft.action.ts";
import { saveDraft } from "./modules/requests/actions/save-draft.action.ts";
import { sendBack } from "./modules/requests/actions/send-back.action.ts";
import { sendRequest } from "./modules/requests/actions/send-request.action.ts";
import { withdrawRequest } from "./modules/requests/actions/withdraw-request.action.ts";
import { notes } from "./modules/requests/data/tables/notes.table.ts";
import { requests } from "./modules/requests/data/tables/requests.table.ts";
import { requestNews } from "./modules/requests/messages/request-news.message.ts";
import { requestPolicy } from "./modules/requests/policies/request.policy.ts";
import { answerTimes } from "./modules/requests/queries/answer-times.query.ts";
import { getRequest } from "./modules/requests/queries/get-request.query.ts";
import { listRequests } from "./modules/requests/queries/list-requests.query.ts";
import { checks } from "./modules/requests/services/checks.service.ts";
import { desk } from "./modules/requests/services/desk.service.ts";
import { writer } from "./modules/requests/services/writer.service.ts";
import { approval } from "./modules/requests/workflows/approval.workflow.ts";
import { addType } from "./modules/types/actions/add-type.action.ts";
import { openType } from "./modules/types/actions/open-type.action.ts";
import { saveSetup } from "./modules/types/actions/save-setup.action.ts";
import { saveType } from "./modules/types/actions/save-type.action.ts";
import { request_types } from "./modules/types/data/tables/request-types.table.ts";
import { setups } from "./modules/types/data/tables/setups.table.ts";
import { typesApi } from "./modules/types/index.ts";
import { findApprovers } from "./modules/types/queries/find-approvers.query.ts";
import { getSetup } from "./modules/types/queries/get-setup.query.ts";
import { listTypes } from "./modules/types/queries/list-types.query.ts";
import { approvers } from "./modules/types/services/approvers.service.ts";
import { catalog } from "./modules/types/services/catalog.service.ts";
import { book } from "./modules/types/services/directory-book.service.ts";

const definitions = [
  commentRequest,
  decideRequest,
  finishTask,
  joinFile,
  openFile,
  remindApprovers,
  removeDraft,
  saveDraft,
  sendBack,
  sendRequest,
  withdrawRequest,
  notes,
  requests,
  requestNews,
  requestPolicy,
  answerTimes,
  getRequest,
  listRequests,
  checks,
  desk,
  writer,
  approval,
  addType,
  openType,
  saveSetup,
  saveType,
  request_types,
  setups,
  typesApi,
  findApprovers,
  getSetup,
  listTypes,
  approvers,
  catalog,
  book,
];

const someone = (name: string, team: string) => ({ name, teams: [team] });

const members = {
  camille: someone("Camille Roy", "direction"),
  ines: someone("Inès Moreau", "direction"),
  lea: someone("Léa Martin", "workshop"),
  thomas: someone("Thomas Petit", "workshop"),
  sofia: someone("Sofia Dupont", "finance"),
  hugo: someone("Hugo Bernard", "it"),
  nadia: someone("Nadia Lefèvre", "hr"),
  tom: someone("Tom Garnier", "support"),
  nina: someone("Nina Caron", "sales"),
  paul: someone("Paul Girard", "sales"),
};

const directory = Object.fromEntries(
  Object.entries(members).map(([id, member]) => [id, { ...member, email: `${id}@moreau.test` }]),
);

const teams = {
  direction: { name: "Direction" },
  workshop: { name: "Workshop" },
  finance: { name: "Finance" },
  it: { name: "IT" },
  hr: { name: "HR" },
  support: { name: "Support" },
  sales: { name: "Sales" },
};

/** Camille is the admin; everyone else is a member. */
export const people = Object.fromEntries(
  Object.keys(members).map((id) => [id, { profile: id === "camille" ? "admin" : "member", id }]),
) as Record<keyof typeof members, { profile: string; id: string }>;

/** The app as it is installed: nobody approves yet. */
export const bare = (now?: string): TestApp =>
  testApp({
    app: requestsApp,
    definitions,
    people: directory,
    teams,
    ...(now ? { now } : {}),
  }).as(people.camille);

const role = (teamId: string | null, ...named: string[]) => ({ teamId, people: named });

/** The app with its settings: who holds each role, and the manager of each team. */
export async function mount(now?: string): Promise<TestApp> {
  const app = bare(now);
  await app.run(saveSetup, {
    roles: {
      direction: role("direction"),
      finance: role("finance"),
      it: role("it"),
      hr: role(null, "nadia"),
      office: role(null, "ines"),
    },
    managers: { workshop: "ines", direction: "ines", sales: "camille", support: "camille" },
  });
  return app;
}

/** Léa asks for a purchase: her manager Inès, then Finance over €500, Direction over €5,000. */
export const sent = (app: TestApp, amount = 1200) =>
  app.as(people.lea).run(sendRequest, {
    type: "purchase",
    values: { title: "Edge bander", amount: String(amount), why: "The old one burns the edges." },
  });
