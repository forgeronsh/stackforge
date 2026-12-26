interface Placed {
  kind: string;
  side: { id: string } | null;
}

/** The messages in order, each side chat as one group, where its last message is. */
export function grouped<M extends Placed>(messages: readonly M[]): Array<M | M[]> {
  const chats = new Map<string, M[]>();
  const chatOf = (m: M) => (m.kind === "side" ? m.side?.id : undefined);
  for (const m of messages) {
    const id = chatOf(m);
    if (id !== undefined) chats.set(id, [...(chats.get(id) ?? []), m]);
  }
  return messages.flatMap((m): Array<M | M[]> => {
    const chat = chats.get(chatOf(m) ?? "");
    if (chat === undefined) return [m];
    return chat.at(-1) === m ? [chat] : [];
  });
}
