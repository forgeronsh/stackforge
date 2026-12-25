// The queries and actions of time off that the pages of the other modules call, as types.
export type { addCertificate } from "./actions/add-certificate.action.ts";
export type { ask } from "./actions/ask.action.ts";
export type { cancel } from "./actions/cancel.action.ts";
export type { correct } from "./actions/correct.action.ts";
export type { decide } from "./actions/decide.action.ts";
export type { tellSick } from "./actions/tell-sick.action.ts";
export type { KindValue } from "./domain/entities/leave.entity.ts";
export type { calendar } from "./queries/calendar.query.ts";
export type { ofPerson } from "./queries/of-person.query.ts";
export type { saveRules } from "./actions/save-rules.action.ts";
export type { toDecide } from "./queries/to-decide.query.ts";
export type { yearOfTimeOff } from "./queries/year-of-time-off.query.ts";
