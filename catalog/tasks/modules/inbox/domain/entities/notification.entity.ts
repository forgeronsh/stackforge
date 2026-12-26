import { entity, z } from "@stackforge/sdk";

export const NotificationKind = z.enum([
  "slaAtRisk",
  "assigned",
  "unassigned",
  "mentioned",
  "commented",
  "statusChanged",
  "priorityRaised",
  "created",
]);
export type NotificationKindValue = z.output<typeof NotificationKind>;

const NotificationSchema = z.object({
  id: z.string(),
  personId: z.string(),
  issueId: z.string(),
  /** Key and title when it happened, to show without asking the issues module. */
  key: z.string(),
  title: z.string(),
  kind: NotificationKind,
  actorId: z.string(),
  text: z.string().max(400),
  at: z.date(),
  readAt: z.date().nullable(),
  archivedAt: z.date().nullable(),
  snoozedUntil: z.date().nullable(),
});

export type NotificationRow = Readonly<z.output<typeof NotificationSchema>>;

const make = (values: z.input<typeof NotificationSchema>): NotificationRow =>
  Object.freeze(NotificationSchema.parse(values));

/** One per change and person: the most telling kind wins (a mention over a comment). */
const WEIGHT: Record<NotificationKindValue, number> = {
  slaAtRisk: 7,
  assigned: 6,
  mentioned: 5,
  unassigned: 4,
  priorityRaised: 3,
  statusChanged: 2,
  commented: 1,
  created: 0,
};

export const Notification = entity("Notification", NotificationSchema, {
  read(notification, now: Date): NotificationRow {
    return notification.readAt ? notification : make({ ...notification, readAt: now });
  },
  unread(notification): NotificationRow {
    return make({ ...notification, readAt: null });
  },
  archive(notification, now: Date): NotificationRow {
    return make({
      ...notification,
      archivedAt: notification.archivedAt ?? now,
      readAt: notification.readAt ?? now,
    });
  },
  /** Out of the inbox until then, back as unread. */
  snooze(notification, until: Date): NotificationRow {
    return make({ ...notification, snoozedUntil: until, readAt: null });
  },
  /** Back in the inbox before its time. */
  wake(notification): NotificationRow {
    return make({ ...notification, snoozedUntil: null });
  },
  /** Back in the inbox after it was cleared. */
  restore(notification): NotificationRow {
    return make({ ...notification, archivedAt: null });
  },
  /** Whether this notification says more than another kind would (a mention over a comment). */
  outranks(notification, kind: NotificationKindValue): boolean {
    return WEIGHT[notification.kind] >= WEIGHT[kind];
  },
});
