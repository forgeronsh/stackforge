// What the desk offers the other modules: how it answers. Changing it stays here.
import { publicApi } from "@stackforge/sdk";

import type { InboxRow } from "./domain/entities/inbox.entity.ts";
import type { LabelRow } from "./domain/entities/label.entity.ts";
import type { RuleRow } from "./domain/entities/rule.entity.ts";
import { SavedReply, type SavedReplyRow } from "./domain/entities/saved-reply.entity.ts";
import { FIRST_TIMES, type ServiceTimesRow } from "./domain/entities/service-times.entity.ts";

export type { InboxRow } from "./domain/entities/inbox.entity.ts";
export type { LabelRow } from "./domain/entities/label.entity.ts";
export type { RuleRow, RuleStepValue } from "./domain/entities/rule.entity.ts";
export type { SavedReplyRow } from "./domain/entities/saved-reply.entity.ts";
export type { CustomerType, ServiceTimesRow } from "./domain/entities/service-times.entity.ts";
export { Inbox } from "./domain/entities/inbox.entity.ts";
export { Rule } from "./domain/entities/rule.entity.ts";
export { CUSTOMER_TYPES, ServiceTimes } from "./domain/entities/service-times.entity.ts";

export const deskApi = publicApi("desk", ({ inboxes, labels, replies, rules, times }) => ({
  /** The inboxes, in the order of the menu. */
  inboxes: (): Promise<InboxRow[]> => inboxes.list({ orderBy: { position: "asc", id: "asc" } }),
  /** The inbox, or NOT_FOUND. */
  inbox: (id: string): Promise<InboxRow> => inboxes.get(id),
  labels: (): Promise<LabelRow[]> => labels.list({ orderBy: { name: "a-z" } }),
  /** The rules that are on, in their order. */
  rules: (): Promise<RuleRow[]> =>
    rules.list({ where: { on: true }, orderBy: { position: "asc", id: "asc" } }),
  times: async (): Promise<ServiceTimesRow> => (await times.find("desk")) ?? FIRST_TIMES,
  /** A saved reply that is about to be sent, its use counted; null when it was deleted. */
  use: async (id: string): Promise<SavedReplyRow | null> => {
    const reply: SavedReplyRow | null = await replies.find(id);
    return reply === null ? null : replies.update(SavedReply.used(reply));
  },
}));

/** The queries and actions the pages call, as types (nothing of the server reaches them). */
export type { inboxAddress } from "./queries/inbox-address.query.ts";
export type { getDesk } from "./queries/get-desk.query.ts";
export type { listPeople } from "./queries/list-people.query.ts";
export type { listReplies } from "./queries/list-replies.query.ts";
export type { saveInbox } from "./actions/save-inbox.action.ts";
export type { listRules } from "./queries/list-rules.query.ts";
