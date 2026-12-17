import { vo, z } from "@stackforge/sdk";

import { ZonedDay } from "../../../planning/index.ts";
import type { SlaRuleValue } from "../../../teams/index.ts";

const HOUR_MS = 3_600_000;

/**
 * Which rule of a team holds for an issue, and when it breaches. A rule with a label goes
 * before a rule without one; the first that fits wins.
 */
export const ServiceLevel = vo(
  "ServiceLevel",
  z.object({ priority: z.int(), labelIds: z.array(z.string()) }),
  {
    ruleFor(issue, rules: readonly SlaRuleValue[]): SlaRuleValue | null {
      const ordered = [...rules].sort(
        (a, b) => Number(b.labelId !== null) - Number(a.labelId !== null),
      );
      return (
        ordered.find(
          (r) =>
            r.priority === issue.priority &&
            (r.labelId === null || issue.labelIds.includes(r.labelId)),
        ) ?? null
      );
    },
    /**
     * When a rule started at `start` breaches. Business days skip Saturday and Sunday in the
     * zone and keep the time of day; started on a weekend, the count starts Monday at midnight.
     */
    deadline(_issue, rule: SlaRuleValue, start: Date, timeZone: string): Date {
      if (rule.hours !== null) return new Date(start.getTime() + rule.hours * HOUR_MS);
      let day = ZonedDay.of("2000-01-01", start, timeZone);
      let at = start;
      while (ZonedDay.weekday(day) > 5) {
        day = ZonedDay.plusDays(day, 1);
        at = ZonedDay.midnight(day, timeZone);
      }
      const sinceMidnight = at.getTime() - ZonedDay.midnight(day, timeZone).getTime();
      for (let left = rule.businessDays ?? 0; left > 0;) {
        day = ZonedDay.plusDays(day, 1);
        if (ZonedDay.weekday(day) <= 5) left -= 1;
      }
      return new Date(ZonedDay.midnight(day, timeZone).getTime() + sinceMidnight);
    },
  },
);
