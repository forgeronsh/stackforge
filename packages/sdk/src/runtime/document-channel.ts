// What the app and its pages agree on about the channel of a document.

/** What is said on the channel of a document: by the app (`edit`, `moved`), by a page (`cursor`). */
export const DOCUMENT_EVENTS = { edit: "edit", moved: "moved", cursor: "cursor" } as const;

/** `pages.body` is told on the channel `pages-body`. */
export function channelOf(name: string): string {
  if (!/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(name) || name.length > 40)
    throw new TypeError(
      `A document is named \`module.name\`, in lowercase and dashes, 40 characters at most: not \`${name}\`.`,
    );
  return name.replace(".", "-");
}

/** Who listens to an epoch was allowed to; the next one is asked again. */
export const topicKey = (id: string, epoch: number): string => `${epoch}.${id}`;
