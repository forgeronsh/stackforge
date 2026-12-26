/** An id for a question or a step added here, that no other one of the type has. */
export const freshId = (prefix: string): string =>
  `${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
