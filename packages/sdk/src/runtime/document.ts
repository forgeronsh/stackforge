import { limits } from "@stackforge/contracts/host-api";
import * as Y from "yjs";
import { z } from "zod";

import type { Context } from "../context.ts";
import type { HandlerDefinition } from "../declarations.ts";
import { DEFINITION, brand } from "../definition.ts";
import type { DocumentCode, DocumentOptions, DocumentRight } from "../document-options.ts";
import { StackforgeError } from "../errors.ts";
import { action, type OperationDefinition } from "../operations.ts";
import { fromBase64, toBase64 } from "./base64.ts";
import { select } from "./database.ts";
import { DOCUMENT_EVENTS, channelOf, topicKey } from "./document-channel.ts";
import { richTextOf, wordsOf, writeRichText, type RichText } from "./document-text.ts";
import { DOCUMENT_CARRIED } from "./shared-documents.ts";
import { insideOf } from "./inside.ts";

/*
 * What `document()` does. Pages send their changes to one action, which keeps them in the
 * database of the app and then tells them on a realtime channel: the access of the app is asked
 * at each change, and nothing is told that is not saved. Changes add up in any order (Yjs), so
 * two people who write at once never wait for each other: none of these reads is tracked.
 */

/** One change, and a whole document: a million characters, long worked over. */
const UPDATE_BYTES = 1_048_576;
const DOCUMENT_BYTES = 8_388_608;
/** The edits kept one by one before they are put together. */
const EDITS = 100;
const EDITS_BYTES = 262_144;
/** The largest value every database takes is 2 MB. */
const CHUNK_BYTES = 1_048_576;
/** `saved` runs once per slice of this time. */
const SAVED_MS = 10_000;

/**
 * A document with nothing in it, as Yjs writes it. Not made with `new Y.Doc()`, which draws a
 * random number: a host of the cloud refuses that while it loads the app.
 */
const EMPTY = new Uint8Array([0, 0]);

const Id = z.string().min(1).max(100);
const Bytes = z.string().max(Math.ceil(UPDATE_BYTES / 3) * 4);

const DocumentCall = z.union([
  /** The host asks it for a page that joins the channel of a document. */
  z.strictObject({ channel: z.string(), key: z.string().nullable() }),
  /** Reads it; `have` is what the page already has (a state vector of Yjs). */
  z.strictObject({ do: z.literal("open"), id: Id, have: Bytes.optional() }),
  z.strictObject({ do: z.literal("edit"), id: Id, update: Bytes }),
]);

const DocumentAnswer = z.union([
  z.boolean(),
  z.strictObject({
    write: z.boolean(),
    /** What the page misses, in the format of Yjs. */
    update: z.string(),
    /** Where the changes are told. */
    key: z.string(),
  }),
  z.strictObject({ saved: z.literal(true) }),
]);

export type DocumentDefinition = OperationDefinition<typeof DocumentCall, typeof DocumentAnswer> & {
  /** The document as the editor's JSON (ProseMirror, Tiptap); null when nobody wrote in it. */
  json(ctx: Context, id: string): Promise<RichText | null>;
  /** Its words, one line per block. */
  text(ctx: Context, id: string): Promise<string>;
  /**
   * Puts this content in its place, as one more change: those who have it open see it at once,
   * and what they are writing in the blocks that stay the same is kept.
   */
  write(ctx: Context, id: string, content: RichText): Promise<void>;
  /** Asks again who may open it: to call when the page is shared with others, or no longer. */
  recheck(ctx: Context, id: string): Promise<void>;
};

type Options = DocumentOptions<string>;

function read<T>(what: string, body: () => T): T {
  try {
    return body();
  } catch {
    throw new StackforgeError("INVALID_INPUT", `\`${what}\` is not in the format of Yjs.`);
  }
}

/** What a document holds, whatever the changes it is kept as; none when nobody wrote in it. */
async function load(ctx: Context, name: string, id: string): Promise<Uint8Array[]> {
  const rows = await select(
    insideOf(ctx).writes,
    "SELECT part, data FROM _sf_doc_update WHERE document = ? AND key = ? ORDER BY id",
    [name, id],
    { track: false },
  );
  const updates: Uint8Array[] = [];
  let chunks: Uint8Array[] = [];
  for (const { part, data } of rows) {
    chunks.push(data as Uint8Array);
    if (part === 1) continue;
    updates.push(joined(chunks));
    chunks = [];
  }
  return updates;
}

function joined(chunks: readonly Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const all = new Uint8Array(chunks.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}

function docOf(updates: readonly Uint8Array[]): Y.Doc {
  const doc = new Y.Doc();
  doc.transact(() => {
    for (const update of updates) Y.applyUpdate(doc, update);
  });
  return doc;
}

const add = (ctx: Context, sql: string, params: readonly unknown[]): void => {
  const { writes } = insideOf(ctx);
  writes.add({ sql, params: params.map((p) => (p instanceof Uint8Array ? blob(p) : p)) as never });
};
const blob = (bytes: Uint8Array) => ({ $blob: toBase64(bytes) });

async function epochOf(ctx: Context, name: string, id: string): Promise<number> {
  const [row] = await select(
    insideOf(ctx).writes,
    "SELECT epoch FROM _sf_doc WHERE document = ? AND key = ?",
    [name, id],
    { track: false },
  );
  return Number(row?.["epoch"] ?? 0);
}

/** Keeps a change of `writer`, and puts all of them together when they are many. */
async function keep(
  ctx: Context,
  options: Options,
  id: string,
  update: Uint8Array,
  writer: string | null,
) {
  const { name, table } = options;
  const at = ctx.clock.now().toISOString();
  add(
    ctx,
    `INSERT INTO _sf_doc (document, key, "table", edited_at, people) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (document, key) DO UPDATE SET edited_at = excluded.edited_at,
       people = json_patch(people, excluded.people)`,
    [name, id, table, at, JSON.stringify(writer === null ? {} : { [writer]: 1 })],
  );
  const [kept] = await select(
    insideOf(ctx).writes,
    `SELECT max(id) AS last, sum(part IS NULL) AS edits, sum(length(data)) AS bytes,
       sum(CASE WHEN part IS NULL THEN length(data) ELSE 0 END) AS fresh
     FROM _sf_doc_update WHERE document = ? AND key = ?`,
    [name, id],
    { track: false },
  );
  const [edits, bytes, fresh] = ["edits", "bytes", "fresh"].map((k) => Number(kept?.[k] ?? 0));
  const insert = (part: 0 | 1 | null, data: Uint8Array) =>
    add(ctx, "INSERT INTO _sf_doc_update (document, key, part, data) VALUES (?, ?, ?, ?)", [
      name,
      id,
      part,
      data,
    ]);
  const full = bytes! + update.length > DOCUMENT_BYTES;
  if (edits! < EDITS && fresh! < EDITS_BYTES && !full) {
    insert(null, update);
    return;
  }
  // Another change may be saved meanwhile: it has a later id, and stays. Two who do this at once
  // write the same thing twice, which Yjs reads as once.
  const whole = Y.encodeStateAsUpdate(docOf([...(await load(ctx, name, id)), update]));
  if (whole.length > DOCUMENT_BYTES)
    throw new StackforgeError("TOO_LARGE", "This document is too long: start another one.");
  add(ctx, "DELETE FROM _sf_doc_update WHERE document = ? AND key = ? AND id <= ?", [
    name,
    id,
    Number(kept?.["last"] ?? 0),
  ]);
  for (let from = 0; from < whole.length; from += CHUNK_BYTES) {
    const to = from + CHUNK_BYTES;
    insert(to < whole.length ? 1 : 0, whole.subarray(from, to));
  }
}

/** Tells the pages that have it open, once it is saved. */
async function tell(ctx: Context, name: string, id: string, update: Uint8Array) {
  const text = toBase64(update);
  const fits = text.length < limits.realtime_message_bytes - 100;
  // Too big for a message: the pages come and read it.
  await ctx.realtime.publish(channelOf(name), DOCUMENT_EVENTS.edit, fits ? { update: text } : {}, {
    key: topicKey(id, await epochOf(ctx, name, id)),
  });
}

export function documentOperation(options: Options, code: DocumentCode): DocumentDefinition {
  const { name, description, access, table } = options;
  const channel = channelOf(name);

  const rightOf = async (ctx: Context, id: string): Promise<DocumentRight> => {
    if ((await ctx[table].find(id)) === null)
      throw new StackforgeError("NOT_FOUND", `No row \`${id}\` in \`${table}\`.`);
    const right = code.open === undefined ? "write" : await code.open({ id }, ctx);
    if (right !== "write") return right;
    // The rights of the table too: who may not change the row does not change its text.
    const row = (await ctx[table].rights([id]))[id];
    return row?.write === true && ctx.person.has(options.write) ? "write" : "read";
  };

  /** The first to open it writes what it starts with; two at once would write it twice. */
  const begin = async (ctx: Context, id: string): Promise<Uint8Array[]> => {
    const there = await select(
      insideOf(ctx).writes,
      "SELECT 1 FROM _sf_doc_update WHERE document = ? AND key = ? LIMIT 1",
      [name, id],
    );
    if (there.length > 0) return load(ctx, name, id);
    const content = await code.start?.({ id }, ctx);
    if (content === null || content === undefined) return [];
    const doc = new Y.Doc();
    writeRichText(doc, content);
    const update = Y.encodeStateAsUpdate(doc);
    // Who opens it first did not write it.
    await keep(ctx, options, id, update, null);
    return [update];
  };

  const later = (ctx: Context, id: string) => {
    if (code.saved === undefined) return;
    const slice = Math.floor(ctx.clock.now().getTime() / SAVED_MS) + 1;
    insideOf(ctx).writes.start({
      id: `doc_${crypto.randomUUID()}`,
      kind: "event",
      name,
      key: `${id}/${slice}`,
      at: new Date(slice * SAVED_MS).toISOString(),
      // For everyone who wrote, so for nobody in particular: the rights of one do not hold it.
      input: { id },
    });
  };

  const change = async (ctx: Context, id: string, update: Uint8Array) => {
    await keep(ctx, options, id, update, ctx.person.id);
    later(ctx, id);
    await tell(ctx, name, id, update);
  };

  const operation = action(
    { name, description, access, interfaces: [], input: DocumentCall, output: DocumentAnswer },
    async (call, ctx) => {
      if ("channel" in call) {
        const [, epoch, id] = /^(\d+)\.(.+)$/.exec(call.key ?? "") ?? [];
        if (call.channel !== channel || id === undefined) return false;
        return (
          (await rightOf(ctx, id)) !== false && Number(epoch) === (await epochOf(ctx, name, id))
        );
      }
      const { id } = call;
      const right = await rightOf(ctx, id);
      if (right === false)
        throw new StackforgeError("FORBIDDEN", "This document is not shared with you.");
      if (call.do === "edit") {
        if (right !== "write")
          throw new StackforgeError("FORBIDDEN", "You may read this document, not write in it.");
        const update = read("update", () => {
          const bytes = fromBase64(call.update);
          Y.decodeUpdate(bytes);
          return bytes;
        });
        await change(ctx, id, update);
        return { saved: true as const };
      }
      let updates = await load(ctx, name, id);
      if (updates.length === 0 && code.start !== undefined) updates = await begin(ctx, id);
      const all = updates.length === 0 ? EMPTY : Y.mergeUpdates(updates);
      const { have } = call;
      const missing =
        have === undefined || updates.length === 0
          ? all
          : read("have", () => Y.diffUpdate(all, fromBase64(have)));
      return {
        write: right === "write",
        update: toBase64(missing),
        key: topicKey(id, await epochOf(ctx, name, id)),
      };
    },
  );

  const json = async (ctx: Context, id: string): Promise<RichText | null> => {
    const updates = await load(ctx, name, id);
    return updates.length === 0 ? null : richTextOf(docOf(updates));
  };

  const saved: HandlerDefinition["run"] = async ({ id }: { id: string }, ctx) => {
    const [row] = await select(
      insideOf(ctx).writes,
      "SELECT people FROM _sf_doc WHERE document = ? AND key = ?",
      [name, id],
      { track: false },
    );
    // Its row was deleted in between.
    if (row === undefined || (await ctx[table].find(id)) === null) return;
    const people = JSON.parse(String(row["people"])) as Record<string, 1>;
    const gone = Object.fromEntries(Object.keys(people).map((person) => [person, null]));
    // Those who wrote since this read stay for the next time.
    add(ctx, "UPDATE _sf_doc SET people = json_patch(people, ?) WHERE document = ? AND key = ?", [
      JSON.stringify(gone),
      name,
      id,
    ]);
    await code.saved?.({ id, people: Object.keys(people) }, ctx);
  };

  const definition = {
    ...operation,
    json,
    text: async (ctx: Context, id: string) => {
      const content = await json(ctx, id);
      return content === null ? "" : wordsOf(content);
    },
    write: async (ctx: Context, id: string, content: RichText) => {
      const doc = docOf(await load(ctx, name, id));
      const before = Y.encodeStateVector(doc);
      let changed = false;
      doc.on("update", () => {
        changed = true;
      });
      writeRichText(doc, content);
      if (changed) await change(ctx, id, Y.encodeStateAsUpdate(doc, before));
    },
    recheck: async (ctx: Context, id: string) => {
      const key = topicKey(id, await epochOf(ctx, name, id));
      add(
        ctx,
        `INSERT INTO _sf_doc (document, key, "table", epoch) VALUES (?, ?, ?, 1)
         ON CONFLICT (document, key) DO UPDATE SET epoch = epoch + 1`,
        [name, id, table],
      );
      // Said where they listen now; what follows is told where only those who may open it are.
      await ctx.realtime.publish(channel, DOCUMENT_EVENTS.moved, {}, { key });
    },
    [DOCUMENT_CARRIED]: {
      channel,
      rule: { access, send: access, presence: true, authorize: name },
      table,
      saved: code.saved === undefined ? undefined : saved,
    },
  };
  const info = operation[DEFINITION];
  return brand(Object.freeze(definition), {
    ...info,
    options: { ...info.options, document: channel, write: options.write, table },
  }) as unknown as DocumentDefinition;
}
