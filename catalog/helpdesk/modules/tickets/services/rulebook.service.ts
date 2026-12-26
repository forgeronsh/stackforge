// Runs the rules an admin wrote: at once when a ticket opens or the customer writes, from the
// watch when time passes. What a rule does is never looked at by another rule.
import type { Condition } from "@stackforge/app-kit/conditions";
import { service, type Context } from "@stackforge/sdk";

import { factsOf, type FactName } from "../../../shared/facts.ts";
import { fillReply } from "../../../shared/fill.ts";
import { personName } from "../../../shared/person-name.ts";
import type { ContactRow, CustomerRow } from "../../customers/index.ts";
import { Rule, type LabelRow, type RuleRow } from "../../desk/index.ts";
import { Ticket, type TicketRow } from "../domain/entities/ticket.entity.ts";
import type { Work } from "./keeper.service.ts";
import type { Post } from "./post.service.ts";

const PRIORITIES = ["none", "Urgent", "High", "Medium", "Low"];

export const rulebook = service("rulebook", (ctx: Context) => {
  const { modules, directory, clock } = ctx;
  const post = (): Post => ctx.post as Post;

  /** Does what the rule says; the words of what changed. */
  async function carryOut(work: Work, id: string, rule: RuleRow, labels: readonly LabelRow[]) {
    const done: string[] = [];
    for (const step of rule.steps) {
      const ticket = work.ticket(id);
      switch (step.do) {
        case "priority":
          if (ticket.priority === step.priority) break;
          work.set({ ...ticket, priority: step.priority });
          done.push(`priority set to ${PRIORITIES[step.priority]}`);
          break;
        case "assign": {
          const who = await directory.find(step.personId);
          // Someone who left the Organization is given nothing.
          if (who === null || ticket.assigneeId === who.id) break;
          work.set({ ...ticket, assigneeId: who.id });
          await post().tell([who.id], ticket, `#${ticket.number} is yours`, ticket.subject);
          done.push(`assigned to ${personName(who, "a colleague")}`);
          break;
        }
        case "label": {
          const label = labels.find((l) => l.id === step.labelId);
          if (label === undefined || ticket.labelIds.includes(label.id)) break;
          work.set({ ...ticket, labelIds: [...ticket.labelIds, label.id] });
          done.push(`label ${label.name} added`);
          break;
        }
        case "reply": {
          const reply = await modules.desk.use(step.replyId);
          if (reply === null) break;
          const contact: ContactRow = await modules.customers.contact(ticket.contactId);
          const inbox = await modules.desk.inbox(ticket.inboxId);
          const names = { customer: contact.name, agent: inbox.name, ticket: ticket.number };
          const kept = {
            askedAt: ticket.askedAt,
            replyDue: ticket.replyDue,
            firstReplyAt: ticket.firstReplyAt,
            state: ticket.state,
            waitingSince: ticket.waitingSince,
            ruled: ticket.ruled,
          };
          const message = await post().answer(work, id, {
            text: fillReply(reply.text, names),
            authorId: null,
          });
          // An automatic answer is not the answer of the team: the clock goes on.
          work.set({ ...work.ticket(id), ...kept });
          work.amend(message.id, { waited: null, onTime: null, first: false });
          done.push(`"${reply.name}" sent`);
          break;
        }
        case "solve":
          if (ticket.state === "solved") break;
          work.set(Ticket.solve(ticket, clock.now()));
          done.push("solved");
          break;
        case "tell":
          await post().tell(
            [ticket.assigneeId],
            ticket,
            `#${ticket.number} needs a reply`,
            ticket.subject,
          );
          break;
      }
    }
    return done;
  }

  async function run(
    work: Work,
    id: string,
    wanted: (rule: RuleRow, ticket: TicketRow) => boolean,
    text: string,
  ): Promise<void> {
    const rules: RuleRow[] = (await modules.desk.rules()).filter((r: RuleRow) =>
      wanted(r, work.ticket(id)),
    );
    if (rules.length === 0) return;
    const labels: LabelRow[] = await modules.desk.labels();
    const facts = factsOf({ inboxes: await modules.desk.inboxes(), labels });
    const customer: CustomerRow | null = await modules.customers.customer(
      work.ticket(id).customerId,
    );
    for (const rule of rules) {
      const ticket = work.ticket(id);
      const holds = facts.holds(rule.conditions as Condition<FactName>[], {
        customer: customer?.type ?? null,
        subject: ticket.subject,
        text,
        inbox: ticket.inboxId,
        labels: ticket.labelIds,
      });
      if (!holds) continue;
      const done = await carryOut(work, id, rule, labels);
      const last = work.ticket(id);
      if (rule.when.on === "silent" || rule.when.on === "due")
        work.set({ ...last, ruled: [...last.ruled, rule.id] });
      if (done.length > 0) {
        const said = done.join(", ");
        work.event(id, `${said.charAt(0).toUpperCase()}${said.slice(1)}, by a rule`);
      }
    }
  }

  return {
    /** The customer opened the ticket, or wrote in it. */
    heard: (work: Work, id: string, moment: "opened" | "wrote", text: string) =>
      run(work, id, (rule) => rule.when.on === moment, text),
    /** The rules whose time has come since the last message, each once. */
    due: (work: Work, id: string, now: Date) =>
      run(
        work,
        id,
        (rule, t) =>
          !t.ruled.includes(rule.id) &&
          Rule.ripe(rule, now, {
            since: t.state === "waiting" ? t.waitingSince : null,
            due: t.state === "open" ? t.replyDue : null,
          }),
        "",
      ),
  };
});

export type Rulebook = ReturnType<(typeof rulebook)["create"]>;
