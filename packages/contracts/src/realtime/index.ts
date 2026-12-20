import { z } from "zod";

/*
 * realtime/1 (M03): what a page and its host say over the WebSocket at `/_sf/realtime`. One
 * connection per page carries every channel it joins. The host checks each join against the
 * channel the manifest declares (`resources.realtime`): the level that may listen (`access`),
 * the level that may send from a page (`send`, absent: only the app's actions publish, through
 * host-api/1 `realtime.publish`), whether people are shown present (`presence`), and the action
 * that decides for one instance (`authorize`). The host, never the page, says who sent a message.
 */

/** A JSON value, as a frame carries it. */
export type Json = z.infer<ReturnType<typeof z.json>>;

/** The path of the socket, on the app's own address (a base like `/admin` before it). */
export const REALTIME_PATH = "/_sf/realtime";

export const realtimeLimits = {
  /** A frame from a page, as text. */
  frame_bytes: 40_960,
  /** The data of a message (host-api/1 `realtime_message_bytes`). */
  message_bytes: 32_768,
  /** A person's presence state, as JSON. */
  presence_bytes: 1024,
  /** Channels one connection is in at once. */
  joined: 100,
} as const;

const ChannelName = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
/** One instance of a channel: an issue's key, a note's id. */
export const RealtimeKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const EventName = z.string().regex(/^[a-z][a-zA-Z0-9_.-]{0,63}$/);
const Where = { ch: ChannelName, key: RealtimeKey.optional() };

/** What a page sends. */
export const ClientFrame = z.discriminatedUnion("t", [
  /** Joins a channel; `presence` is the person's first state on a presence channel. */
  z.strictObject({ t: z.literal("join"), ...Where, presence: z.json().optional() }),
  z.strictObject({ t: z.literal("leave"), ...Where }),
  /** Replaces the person's state on a presence channel they joined. */
  z.strictObject({ t: z.literal("presence"), ...Where, state: z.json() }),
  /** A message to the others in the channel, where `send` allows it. */
  z.strictObject({
    t: z.literal("send"),
    ...Where,
    event: EventName,
    data: z.json().default(null),
  }),
  z.strictObject({ t: z.literal("ping") }),
]);
export type ClientFrame = z.infer<typeof ClientFrame>;

/** Who is present on a channel: one entry per person, whatever their number of tabs. */
export const PresenceMember = z.strictObject({
  id: z.string(),
  name: z.string().nullable(),
  state: z.json(),
});
export type PresenceMember = z.infer<typeof PresenceMember>;

/** The reasons a join, a send or a presence update is refused. */
export const RealtimeRefusal = z.enum([
  "not_declared",
  "forbidden",
  "malformed",
  "too_large",
  "too_many",
  "not_joined",
  "unavailable",
]);
export type RealtimeRefusal = z.infer<typeof RealtimeRefusal>;

/** What the host sends. */
export const ServerFrame = z.discriminatedUnion("t", [
  z.strictObject({ t: z.literal("joined"), ...Where, members: z.array(PresenceMember).optional() }),
  /** Everyone present, after any change. */
  z.strictObject({ t: z.literal("presence"), ...Where, members: z.array(PresenceMember) }),
  /** `from` is null for the app's own message (an action published it). */
  z.strictObject({
    t: z.literal("message"),
    ...Where,
    event: EventName,
    data: z.json(),
    from: z.strictObject({ id: z.string(), name: z.string().nullable() }).nullable(),
  }),
  z.strictObject({
    t: z.literal("error"),
    ch: z.string().optional(),
    key: z.string().optional(),
    code: RealtimeRefusal,
    message: z.string(),
  }),
  z.strictObject({ t: z.literal("pong") }),
]);
export type ServerFrame = z.infer<typeof ServerFrame>;

/** A channel as the manifest declares it (`resources.realtime.<name>`). */
export interface RealtimeChannelRule {
  access: string;
  send?: string;
  presence: boolean;
  authorize?: string;
}

/** The topic of a channel or of one of its instances: `issue` or `issue:OPS-1`. */
export const topicOf = (ch: string, key?: string): string =>
  key === undefined ? ch : `${ch}:${key}`;
