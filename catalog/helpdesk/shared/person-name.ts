/** The directory writes the id of someone who gave no name yet: an id never reaches a reader. */
export const personName = (found: { id: string; name: string } | null, fallback: string): string =>
  found === null || found.name === found.id ? fallback : found.name;
