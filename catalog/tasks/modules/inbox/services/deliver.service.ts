// Turns what happened on an issue into inbox lines: one per person, never to the person who
// did it, the most telling kind kept.
import { service, type Context } from "@stackforge/sdk";

import {
  Notification,
  type NotificationKindValue,
  type NotificationRow,
} from "../domain/entities/notification.entity.ts";

interface Happening {
  issueId: string;
  key: string;
  title: string;
  actorId: string;
}

type Line = [personId: string, kind: NotificationKindValue, text: string];

export const deliver = service("deliver", ({ notifications, ids, clock }: Context) => {
  return async (happening: Happening, lines: readonly Line[]): Promise<NotificationRow[]> => {
    const best = new Map<string, NotificationRow>();
    for (const [personId, kind, text] of lines) {
      if (personId === happening.actorId) continue;
      const current = best.get(personId);
      if (current && Notification.outranks(current, kind)) continue;
      best.set(
        personId,
        Notification.create({
          id: current?.id ?? ids.next("nf"),
          personId,
          ...happening,
          kind,
          text: text.slice(0, 400),
          at: clock.now(),
          readAt: null,
          archivedAt: null,
          snoozedUntil: null,
        }),
      );
    }
    for (const row of best.values()) await notifications.insert(row);
    return [...best.values()];
  };
});
