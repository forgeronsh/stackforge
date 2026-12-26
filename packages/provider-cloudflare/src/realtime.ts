/**
 * The realtime of an app on Forgeron Cloud (M03): the front door checks the session and hands
 * the WebSocket to the App Host, which keeps it with the hibernation API (no charge while the
 * socket waits). A socket carries who it belongs to in its attachment; the channels it joined
 * and the presence states live in the host's SQLite, since an attachment holds 2 KB at most and
 * the host may sleep between two messages.
 */
import type { Json } from "@stackforge/contracts/realtime";
import type {
  Assurance,
  Joined,
  RealtimePeer,
  RealtimePeers,
  RealtimePerson,
} from "@stackforge/host-core";

/** The header the door sets on the upgrade it hands to the App Host: who the socket is for. */
export const REALTIME_PERSON_HEADER = "x-stackforge-realtime";

/** What the door tells the App Host of the person (the ticket of an `authorize` needs it all). */
export interface SocketPerson extends RealtimePerson {
  session: string;
  assurance: Assurance;
}

/** What a socket keeps across the host's sleep. */
interface Attachment {
  id: string;
  person: SocketPerson;
}

export const JOINED_TABLE = `CREATE TABLE IF NOT EXISTS sf_rt_joined (conn TEXT NOT NULL,
  topic TEXT NOT NULL, ch TEXT NOT NULL, key TEXT, state TEXT NOT NULL,
  PRIMARY KEY (conn, topic))`;

/** A frame a page sends to keep the socket open, answered without waking the host. */
export const PING = '{"t":"ping"}';
export const PONG = '{"t":"pong"}';

export function attach(ws: WebSocket, person: SocketPerson): void {
  const attachment: Attachment = {
    id: crypto.randomUUID(),
    person: { ...person, name: person.name === null ? null : person.name.slice(0, 120) },
  };
  ws.serializeAttachment(attachment);
}

function attachmentOf(ws: WebSocket): Attachment | null {
  const a = ws.deserializeAttachment() as Attachment | null;
  return a !== null && typeof a === "object" && typeof a.id === "string" ? a : null;
}

export type SocketPeer = RealtimePeer & { readonly socket: WebSocket; person: SocketPerson };

/**
 * The open sockets of a host as the hub's peers. Their channels are read from SQLite once each
 * time the host wakes, then kept: a message to a hundred sockets reads no row. One of these per
 * host, since the channels of a socket change here alone; two joins of one socket at once change
 * the same record, so neither is lost.
 */
export function socketPeers(
  sockets: () => WebSocket[],
  sql: SqlStorage,
): RealtimePeers & { of(ws: WebSocket): SocketPeer | null; forget(ws: WebSocket): void } {
  let read: Map<string, Record<string, Joined>> | undefined;
  const joinedOf = (): Map<string, Record<string, Joined>> => {
    if (read !== undefined) return read;
    const byConn = new Map<string, Record<string, Joined>>();
    for (const row of sql.exec("SELECT conn, topic, ch, key, state FROM sf_rt_joined").raw()) {
      const [conn, topic, ch, key, state] = row as [string, string, string, string | null, string];
      const joined = byConn.get(conn) ?? {};
      joined[topic] = {
        ch,
        ...(key === null ? {} : { key }),
        state: JSON.parse(state) as Json,
      };
      byConn.set(conn, joined);
    }
    read = byConn;
    return byConn;
  };
  /** The record of a socket that speaks, the same for each of its messages. */
  const channelsOf = (conn: string): Record<string, Joined> => {
    const all = joinedOf();
    let joined = all.get(conn);
    if (joined === undefined) all.set(conn, (joined = {}));
    return joined;
  };
  const peer = (
    ws: WebSocket,
    channels: (conn: string) => Record<string, Joined>,
  ): SocketPeer | null => {
    const a = attachmentOf(ws);
    if (a === null) return null;
    return {
      id: a.id,
      person: a.person,
      socket: ws,
      joined: channels(a.id),
      send: (frame) => ws.send(JSON.stringify(frame)),
    };
  };
  return {
    all: () => {
      const joined = joinedOf();
      return sockets().flatMap((ws) => peer(ws, (conn) => joined.get(conn) ?? {}) ?? []);
    },
    save: (p) => {
      sql.exec("DELETE FROM sf_rt_joined WHERE conn = ?", p.id);
      for (const [topic, j] of Object.entries(p.joined))
        sql.exec(
          "INSERT INTO sf_rt_joined (conn, topic, ch, key, state) VALUES (?, ?, ?, ?, ?)",
          p.id,
          topic,
          j.ch,
          j.key ?? null,
          JSON.stringify(j.state ?? null),
        );
    },
    of: (ws) => peer(ws, channelsOf),
    forget: (ws) => {
      const a = attachmentOf(ws);
      if (a === null) return;
      joinedOf().delete(a.id);
      sql.exec("DELETE FROM sf_rt_joined WHERE conn = ?", a.id);
    },
  };
}

/** The person of an upgrade, as the door wrote it; null when the header is missing or wrong. */
export function personOf(request: Request): SocketPerson | null {
  try {
    const p = JSON.parse(request.headers.get(REALTIME_PERSON_HEADER) ?? "") as SocketPerson;
    if (
      typeof p.id !== "string" ||
      !Array.isArray(p.levels) ||
      typeof p.session !== "string" ||
      typeof p.assurance !== "object" ||
      p.assurance === null
    )
      return null;
    return {
      id: p.id,
      name: typeof p.name === "string" ? p.name : null,
      levels: p.levels.filter((l): l is string => typeof l === "string"),
      session: p.session,
      assurance: p.assurance,
    };
  } catch {
    return null;
  }
}

/** Whether an app's `authorize` action said yes: `true` or `{ allow: true }`. */
export function allowed(reply: unknown): boolean {
  if (typeof reply !== "object" || reply === null) return false;
  const r = reply as { ok?: unknown; result?: unknown };
  if (r.ok !== true) return false;
  return (
    r.result === true ||
    (typeof r.result === "object" &&
      r.result !== null &&
      (r.result as { allow?: unknown }).allow === true)
  );
}
