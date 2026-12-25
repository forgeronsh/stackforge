// The places of the menu and their addresses. An inbox is reached by its name: /support.
export interface Named {
  id: string;
  name: string;
}

/** The addresses the app keeps for itself: an inbox of that name is reached by its id. */
const TAKEN = new Set(["my", "unassigned", "all", "customers", "reports", "settings"]);

export const slug = (text: string): string =>
  text
    .normalize("NFD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** The address of each inbox: its name, or its id when the name is taken or says nothing. */
export function inboxPlaces<T extends Named>(inboxes: readonly T[]): Array<T & { place: string }> {
  const used = new Set(TAKEN);
  return inboxes.map((inbox) => {
    const name = slug(inbox.name);
    const place = name === "" || used.has(name) ? inbox.id : name;
    used.add(place);
    return { ...inbox, place };
  });
}
