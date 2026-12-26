// What the inbox module offers the screens of the others, as types.
export type { listInbox } from "./queries/list-inbox.query.ts";

/** The operations the screens call, as types. */
export type { askAccess } from "./actions/ask-access.action.ts";
export type { settleNotices } from "./actions/settle-notices.action.ts";
