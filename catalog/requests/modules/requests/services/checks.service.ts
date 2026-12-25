// What helps to decide, computed from what the app knows and nothing else: requests that look the
// same, quotes that are missing, who of the team is already away on those days.
import { service, z, type Context } from "@stackforge/sdk";

import { nextWorkdays, period } from "../../../shared/flow/dates.ts";
import { euro } from "../../../shared/flow/flow.ts";
import type { RequestRow } from "../domain/entities/request.entity.ts";
import type { TypesApi } from "./desk.service.ts";

export const TeamView = z.object({
  name: z.string(),
  days: z.array(z.string()),
  rows: z.array(z.object({ id: z.string(), away: z.array(z.string()), asks: z.boolean() })),
});

const MONTH = 30 * 86_400_000;
const QUOTES_OVER = 5000;
const SHOWN = 6;
const within = (day: string, from = "", to = ""): boolean => from <= day && day <= to;

export const checks = service("checks", ({ clock, directory, modules, requests }: Context) => {
  const similar = async (row: RequestRow): Promise<string | null> => {
    if (row.amount === null) return null;
    const { typeId, amount, byId } = row;
    const since = new Date((row.sentAt ?? clock.now()).getTime() - MONTH);
    const near: RequestRow[] = await requests.list({
      where: { typeId, amount, byId, sentAt: { gte: since } },
      limit: 10,
    });
    const twin = near.find((r) => r.id !== row.id && r.num !== null && r.status !== "withdrawn");
    return twin ? `${twin.num} asks for the same amount, by the same person.` : null;
  };

  /** Those of the same team, and the working days they asked to be away. */
  const team = async (row: RequestRow): Promise<z.output<typeof TeamView> | null> => {
    const { from, to } = row.values;
    if (row.typeId !== "timeoff" || !from || !to) return null;
    const teamId = (await directory.find(row.byId))?.teams?.[0];
    if (teamId === undefined) return null;
    const [members, teams] = await Promise.all([
      directory.search("", { team: teamId, limit: 50 }),
      directory.teams(),
    ]);
    const days = nextWorkdays(from, 10);
    const mates = members.map((m) => m.id).filter((id) => id !== row.byId);
    const asked: RequestRow[] = await requests.list({
      where: {
        typeId: "timeoff",
        byId: { in: mates },
        status: { in: ["waiting", "doing", "approved"] },
      },
      orderBy: { sentAt: "desc" },
      limit: 200,
    });
    const awayOf = (id: string) =>
      days.filter((d) => asked.some((r) => r.byId === id && within(d, r.values.from, r.values.to)));
    const rows = mates
      .map((id) => ({ id, away: awayOf(id), asks: false }))
      .sort((a, b) => b.away.length - a.away.length)
      .slice(0, SHOWN);
    const mine = days.filter((d) => within(d, from, to));
    const name = teams.find((t) => t.id === teamId)?.name ?? "Team";
    return { name, days, rows: [{ id: row.byId, away: mine, asks: true }, ...rows] };
  };

  return {
    async of(row: RequestRow) {
      const warn: string[] = [];
      const ok: string[] = [];
      const twin = await similar(row);
      if (twin) warn.push(twin);
      else if (row.amount !== null) ok.push("No similar request in the last 30 days");
      if (row.typeId === "purchase" && (row.amount ?? 0) > QUOTES_OVER) {
        const count = row.files.length;
        if (count >= 2) ok.push(`${count} files joined, two quotes are asked`);
        else
          warn.push(
            `Two quotes are asked over ${euro(QUOTES_OVER)}: ${count === 0 ? "none is" : "one is"} joined.`,
          );
      }
      const { from, to } = row.values;
      const today = (row.sentAt ?? clock.now()).toISOString().slice(0, 10);
      if (from && to && from < today) warn.push("The first day was already over when it was sent.");
      const strip = await team(row);
      if (strip && from && to) {
        const same = strip.rows.filter((r) => !r.asks && r.away.some((d) => within(d, from, to)));
        const names = await (modules.types as TypesApi).people(same.map((r) => r.id));
        const alone = same.length === 1 ? same[0]!.away.filter((d) => within(d, from, to)) : [];
        if (same.length > 0)
          warn.push(
            `${names.map((p) => p.name).join(", ")} also asked for ${alone.length > 0 ? period(alone[0]!, alone.at(-1)!) : "some of these days"}.`,
          );
        else if (strip.rows.length > 1)
          ok.push(`Nobody else in ${strip.name} asked for these days`);
      }
      return { warn, ok, team: strip };
    },
  };
});
