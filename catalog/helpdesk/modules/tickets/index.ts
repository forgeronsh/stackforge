// Types only: the pages of the other modules call these queries, nothing of the server reaches them.
export type { ticketsByCustomer } from "./queries/tickets-by-customer.query.ts";
export type { reportTickets } from "./queries/report-tickets.query.ts";
export type { listTickets } from "./queries/list-tickets.query.ts";
export type { searchTickets } from "./queries/search-tickets.query.ts";
export type { countTickets } from "./queries/count-tickets.query.ts";
export type { getTicket } from "./queries/get-ticket.query.ts";
export type { openTicket } from "./actions/open-ticket.action.ts";
export type { undoChange } from "./actions/undo-change.action.ts";
