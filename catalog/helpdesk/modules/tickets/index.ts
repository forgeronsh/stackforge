// Types only: the pages of the other modules call these queries, nothing of the server reaches them.
export type { ticketsByCustomer } from "./queries/tickets-by-customer.query.ts";
export type { reportTickets } from "./queries/report-tickets.query.ts";
export type { listTickets } from "./queries/list-tickets.query.ts";
export type { searchTickets } from "./queries/search-tickets.query.ts";
