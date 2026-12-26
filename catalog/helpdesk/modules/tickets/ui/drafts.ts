// What a person was writing on each ticket: they can look at another one and come back.
export type Mode = "reply" | "note" | "side";

export interface SentFile {
  key: string;
  name: string;
}

export interface Draft {
  mode: Mode;
  text: string;
  files: SentFile[];
  savedReplyId?: string | undefined;
  /** Who a side chat is for: `side:<id>` goes on with one, `person:<id>`, or an address. */
  to: string | null;
}

export const EMPTY: Draft = { mode: "reply", text: "", files: [], to: null };

const drafts = new Map<number, Draft>();

export const draftOf = (number: number): Draft => drafts.get(number) ?? EMPTY;

export function keepDraft(number: number, draft: Draft): void {
  if (draft.text === "" && draft.files.length === 0) drafts.delete(number);
  else drafts.set(number, draft);
}

/** The word after the last @ before the caret, while a name is being typed; null otherwise. */
export function mentionAt(text: string, caret: number): string | null {
  const found = /(?:^|\s)@([\p{L}\p{M}'-]*(?: [\p{L}\p{M}'-]*)?)$/u.exec(text.slice(0, caret));
  return found?.[1] ?? null;
}

/** The text with the name in place of what was typed after the @, and where the caret goes. */
export function mention(text: string, caret: number, name: string): { text: string; at: number } {
  const start = text.slice(0, caret).lastIndexOf("@");
  const head = `${text.slice(0, start)}@${name} `;
  return { text: head + text.slice(caret), at: head.length };
}

/** The people a note calls in: those whose whole name follows an @. */
export const mentioned = <P extends { id: string; name: string }>(
  text: string,
  people: readonly P[],
): string[] => people.filter((p) => text.includes(`@${p.name}`)).map((p) => p.id);
