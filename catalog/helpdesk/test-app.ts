// The app mounted in memory for the tests: every declaration of every module, on HostFake.
import { testApp, type TestAppOptions } from "@stackforge/sdk/testing";

import helpdeskApp from "./app.ts";
import { fileIssue } from "./bridges/tasks.consume.ts";
import { customersApi } from "./modules/customers/index.ts";
import { deskApi } from "./modules/desk/index.ts";
import { saveContact } from "./modules/customers/actions/save-contact.action.ts";
import { saveCustomer } from "./modules/customers/actions/save-customer.action.ts";
import { contacts } from "./modules/customers/data/tables/contacts.table.ts";
import { customers } from "./modules/customers/data/tables/customers.table.ts";
import { getCustomer } from "./modules/customers/queries/get-customer.query.ts";
import { listContacts } from "./modules/customers/queries/list-contacts.query.ts";
import { listCustomers } from "./modules/customers/queries/list-customers.query.ts";
import { deleteReply } from "./modules/desk/actions/delete-reply.action.ts";
import { deleteRule } from "./modules/desk/actions/delete-rule.action.ts";
import { saveInbox } from "./modules/desk/actions/save-inbox.action.ts";
import { saveLabel } from "./modules/desk/actions/save-label.action.ts";
import { saveReply } from "./modules/desk/actions/save-reply.action.ts";
import { saveRule } from "./modules/desk/actions/save-rule.action.ts";
import { saveTimes } from "./modules/desk/actions/save-times.action.ts";
import { inboxes } from "./modules/desk/data/tables/inboxes.table.ts";
import { labels } from "./modules/desk/data/tables/labels.table.ts";
import { replies } from "./modules/desk/data/tables/replies.table.ts";
import { rules } from "./modules/desk/data/tables/rules.table.ts";
import { times } from "./modules/desk/data/tables/times.table.ts";
import { getDesk } from "./modules/desk/queries/get-desk.query.ts";
import { inboxAddress } from "./modules/desk/queries/inbox-address.query.ts";
import { listPeople } from "./modules/desk/queries/list-people.query.ts";
import { listReplies } from "./modules/desk/queries/list-replies.query.ts";
import { listRules } from "./modules/desk/queries/list-rules.query.ts";
import { attachFile } from "./modules/tickets/actions/attach-file.action.ts";
import { cancelMessage } from "./modules/tickets/actions/cancel-message.action.ts";
import { createIssue } from "./modules/tickets/actions/create-issue.action.ts";
import { linkIssue } from "./modules/tickets/actions/link-issue.action.ts";
import { mergeTickets } from "./modules/tickets/actions/merge-tickets.action.ts";
import { noteTicket } from "./modules/tickets/actions/note-ticket.action.ts";
import { openTicket } from "./modules/tickets/actions/open-ticket.action.ts";
import { readTicket } from "./modules/tickets/actions/read-ticket.action.ts";
import { receiveMessage } from "./modules/tickets/actions/receive-message.action.ts";
import { reopenTickets } from "./modules/tickets/actions/reopen-tickets.action.ts";
import { replyTicket } from "./modules/tickets/actions/reply-ticket.action.ts";
import { sideChat } from "./modules/tickets/actions/side-chat.action.ts";
import { snoozeTickets } from "./modules/tickets/actions/snooze-tickets.action.ts";
import { solveTickets } from "./modules/tickets/actions/solve-tickets.action.ts";
import { undoChange } from "./modules/tickets/actions/undo-change.action.ts";
import { updateTickets } from "./modules/tickets/actions/update-tickets.action.ts";
import { changes } from "./modules/tickets/data/tables/changes.table.ts";
import { messages } from "./modules/tickets/data/tables/messages.table.ts";
import { readings } from "./modules/tickets/data/tables/readings.table.ts";
import { tickets } from "./modules/tickets/data/tables/tickets.table.ts";
import { ticketTold } from "./modules/tickets/messages/ticket-told.message.ts";
import { countTickets } from "./modules/tickets/queries/count-tickets.query.ts";
import { fileUrl } from "./modules/tickets/queries/file-url.query.ts";
import { getTicket } from "./modules/tickets/queries/get-ticket.query.ts";
import { listTickets } from "./modules/tickets/queries/list-tickets.query.ts";
import { reportTickets } from "./modules/tickets/queries/report-tickets.query.ts";
import { searchTickets } from "./modules/tickets/queries/search-tickets.query.ts";
import { ticketsByCustomer } from "./modules/tickets/queries/tickets-by-customer.query.ts";
import { intake } from "./modules/tickets/services/intake.service.ts";
import { keeper } from "./modules/tickets/services/keeper.service.ts";
import { lister } from "./modules/tickets/services/lister.service.ts";
import { post } from "./modules/tickets/services/post.service.ts";
import { rulebook } from "./modules/tickets/services/rulebook.service.ts";
import { deliver } from "./modules/tickets/triggers/deliver.trigger.ts";
import { mailCameBack } from "./modules/tickets/triggers/mail-came-back.trigger.ts";
import { mailCameIn } from "./modules/tickets/triggers/mail-came-in.trigger.ts";
import { tidy } from "./modules/tickets/triggers/tidy.trigger.ts";
import { watch } from "./modules/tickets/triggers/watch.trigger.ts";

const definitions = [
  customersApi,
  deskApi,
  fileIssue,
  saveContact,
  saveCustomer,
  contacts,
  customers,
  getCustomer,
  listContacts,
  listCustomers,
  deleteReply,
  deleteRule,
  saveInbox,
  saveLabel,
  saveReply,
  saveRule,
  saveTimes,
  inboxes,
  labels,
  replies,
  rules,
  times,
  getDesk,
  inboxAddress,
  listPeople,
  listReplies,
  listRules,
  attachFile,
  cancelMessage,
  createIssue,
  linkIssue,
  mergeTickets,
  noteTicket,
  openTicket,
  readTicket,
  receiveMessage,
  reopenTickets,
  replyTicket,
  sideChat,
  snoozeTickets,
  solveTickets,
  undoChange,
  updateTickets,
  changes,
  messages,
  readings,
  tickets,
  ticketTold,
  countTickets,
  fileUrl,
  getTicket,
  listTickets,
  reportTickets,
  searchTickets,
  ticketsByCustomer,
  intake,
  keeper,
  lister,
  post,
  rulebook,
  deliver,
  mailCameBack,
  mailCameIn,
  tidy,
  watch,
];

/** Ada is an admin; Bob an agent. Monday January 4, 2027, 10:00 in Paris: the desk is open. */
export const mount = (options: Partial<TestAppOptions> = {}) =>
  testApp({
    app: helpdeskApp,
    definitions,
    now: "2027-01-04T09:00:00Z",
    ...options,
    people: {
      p_ada: { email: "ada@people.test", name: "Ada Martin" },
      p_bob: { email: "bob@people.test", name: "Bob Petit" },
    },
  }).as({ profile: "admin", id: "p_ada" });

/** A desk with the inbox Support, and a ticket a customer just opened: #1, to answer by 14:00. */
export async function withTicket(options: Partial<TestAppOptions> = {}) {
  const app = mount(options);
  const inbox = await app.run(saveInbox, {
    name: "Support",
    address: "support@moreau.test",
    signature: "{{agent_first_name}}, Atelier Moreau",
  });
  const ticket = await app.run(openTicket, {
    email: "julien@transalp.test",
    name: "Julien Arnaud",
    company: "Transalp",
    subject: "Credit note for the return",
    text: "Did you send it?",
    from: "customer",
  });
  return { app, inbox, ticket, bob: app.as({ profile: "agent", id: "p_bob" }) };
}
