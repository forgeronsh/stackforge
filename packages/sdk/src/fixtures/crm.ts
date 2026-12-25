// A small CRM in the shape of the framework doc (v2), for the SDK's own tests. In an app each
// declaration has its own file; here they share one to keep the tests short.
import {
  action,
  app,
  entity,
  event,
  message,
  on,
  policy,
  query,
  table,
  trigger,
  vo,
  z,
} from "../index.ts";
import { domainError } from "../errors.ts";

export const crm = app({
  id: "moreau.crm",
  name: "CRM",
  modules: ["deals"],
  access: {
    levels: { approve: "Approve discounts above 15%" },
    profiles: {
      sales: { levels: ["read", "write"], default: true },
      manager: { levels: ["read", "write", "delete", "approve"] },
    },
  },
  permissions: {
    "notifications.in-app": { level: "standard", why: "Tell the owner in the app." },
    "email.send": { level: "sensitive", why: "Remind the owner of a stale deal." },
    "jobs.background": { level: "sensitive", why: "Look for stale deals every morning." },
    "network.fetch": { level: "sensitive", why: "Fetch company data.", targets: ["api.insee.fr"] },
  },
  secrets: ["INSEE_API_KEY"],
  personSecrets: {
    ODOO_KEY: { label: "Odoo API key", why: "Read your own Odoo leads.", kind: "odoo.api-key" },
  },
});

export const DealStage = vo("DealStage", z.enum(["lead", "qualified", "proposal", "won", "lost"]), {
  isClosed: (s) => s === "won" || s === "lost",
});

export const Amount = vo(
  "Amount",
  z.object({ cents: z.int().nonnegative(), currency: z.enum(["EUR", "USD"]) }),
);

export const Deal = entity(
  "Deal",
  z.object({
    id: z.string(),
    ownerId: z.string(),
    title: z.string().trim().min(3).max(120),
    amount: Amount,
    stage: DealStage,
    closedAt: z.date().nullable(),
    archived: z.boolean().default(false),
  }),
  {
    move(deal, to: z.infer<typeof DealStage>, now: Date) {
      if (DealStage.isClosed(deal.stage))
        throw domainError("CONFLICT", "A closed deal cannot move.");
      return { ...deal, stage: to, closedAt: DealStage.isClosed(to) ? now : null };
    },
  },
);

export const deals = table("deals", {
  description: "Deals of the pipeline",
  row: Deal,
  indexes: [["stage"]],
});

export const dealPolicy = policy("deal", {
  move: ({ person }, deal: z.infer<typeof Deal>) =>
    deal.ownerId === person.id || person.has("approve"),
});

export const dealMoved = event({
  name: "deal.moved",
  payload: z.object({ dealId: z.string(), to: DealStage }),
});

export const moveDeal = action(
  {
    name: "deals.move",
    description: "Move a deal to another stage of the pipeline.",
    access: "write",
    input: z.object({ dealId: z.string(), to: DealStage }),
    output: Deal,
    emits: ["deal.moved"],
  },
  async ({ dealId, to }, { deals, authorize, clock, events }) => {
    const deal = await deals.get(dealId);
    authorize("deal.move", deal);
    const moved = Deal.move(deal, to, clock.now());
    await deals.save(moved);
    events.emit("deal.moved", { dealId, to });
    return moved;
  },
);

export const openDeal = action(
  {
    name: "deals.open",
    description: "Open a new deal.",
    access: "write",
    input: z.object({ title: z.string(), cents: z.int() }),
    output: Deal,
  },
  async ({ title, cents }, { deals, ids, person }) =>
    deals.insert({
      id: ids.next("dl"),
      ownerId: person.id,
      title,
      amount: { cents, currency: "EUR" },
      stage: "lead",
      closedAt: null,
      archived: false,
    }),
);

export const listDeals = query(
  {
    name: "deals.list",
    description: "List the deals of the pipeline, newest first.",
    access: "read",
    input: z.object({ stage: DealStage.optional() }),
    output: z.array(Deal),
  },
  ({ stage }, { db }) =>
    db
      .selectFrom("deals")
      .selectAll()
      .$if(stage !== undefined, (q) => q.where("stage", "=", stage!))
      .orderBy("updatedAt", "desc")
      .execute(),
);

export const sneakyQuery = query(
  {
    name: "deals.sneaky",
    description: "A query that tries to write.",
    access: "read",
    input: z.object({}),
  },
  async (_input, { deals }) => {
    await deals.delete("any");
  },
);

export const moveCount = { total: 0 };
export const countMoves = trigger(
  { name: "count-moves", on: on.event("deal.moved", { mode: "sync" }) },
  () => {
    moveCount.total += 1;
  },
);

export const dealStale = message(
  { name: "deal-stale", payload: z.object({ title: z.string() }) },
  {
    email: ({ title }) => ({
      subject: `Reminder: ${title}`,
      body: `${title} has not moved for two weeks.`,
    }),
    "in-app": ({ title }) => ({ title: "Deal to follow up", body: title }),
  },
);

export const steps: string[] = [];
export const remindStale = trigger(
  {
    name: "remind-stale",
    on: on.cron("0 8 * * 1-5", { timezone: "Europe/Paris" }),
    description: "Remind owners of stale deals.",
  },
  async ({ step }, { deals, notify }) => {
    const stale = await step("find", async () => {
      steps.push("find");
      return deals.list({ where: { stage: "proposal" } });
    });
    for (const deal of stale) {
      await step(`remind-${deal.id}`, async () => {
        steps.push(`remind-${deal.id}`);
        await notify(deal.ownerId, dealStale, { title: deal.title });
      });
    }
  },
);

export const followUp = trigger(
  { name: "deal-follow-up", on: on.timer({ input: z.object({ dealId: z.string() }) }) },
  async ({ dealId }, { logger }) => logger.info("follow up", { dealId }),
);

export const planFollowUp = action(
  {
    name: "deals.planFollowUp",
    description: "Plan a follow-up in three days.",
    access: "write",
    input: z.object({ dealId: z.string() }),
    output: z.object({ id: z.string(), replaced: z.boolean() }),
  },
  ({ dealId }, { timers, clock }) =>
    timers.set(followUp, clock.addDays(3), { dealId }, { key: dealId }),
);

export const readSecret = action(
  {
    name: "deals.secretLength",
    description: "Read the INSEE key and give its length.",
    access: "admin",
    input: z.object({}),
    output: z.number(),
  },
  async (_input, { secrets }) => (await secrets.get("INSEE_API_KEY")).length,
);

export const readOwnKey = action(
  {
    name: "deals.ownKeyLength",
    description: "Read the Odoo key of the person and give its length.",
    access: "admin",
    input: z.object({}),
    output: z.number(),
  },
  async (_input, { secrets }) => (await secrets.get("ODOO_KEY")).length,
);
