import { StackforgeError } from "../errors.ts";

/*
 * Links to one page (`ctx.guests.link`): the host keeps the secret, and tells the app what the
 * one a caller holds opens.
 */

export interface HeldLink {
  id: string;
  page: string;
  params: Record<string, string>;
}

const DAY_SECONDS = 86_400;

/** What the host is asked for a link to a page of the app. */
export function linkTo({
  to,
  params = {},
  for: lasts,
}: {
  to: string;
  params?: Record<string, string>;
  for: string;
}) {
  const days = Number(/^([1-9]\d{0,2}) days$/.exec(lasts)?.[1]);
  if (!(days <= 366))
    throw new StackforgeError("INTERNAL", 'A link holds from 1 to 366 days: `for: "30 days"`.');
  const path = to.replace(/:(\w+)/g, (_, name: string) => {
    const value = params[name];
    if (value === undefined || value === "")
      throw new StackforgeError("INTERNAL", `The link to \`${to}\` lacks \`${name}\`.`);
    return encodeURIComponent(value);
  });
  return { page: to, path, params, seconds: days * DAY_SECONDS };
}

/** The parameters of `page` for whoever holds a link to it. */
export function openedBy(link: HeldLink | undefined, page: string) {
  if (link?.page !== page)
    throw new StackforgeError("UNAUTHENTICATED", "This needs a link that still holds.");
  return Object.freeze({ ...link.params });
}
