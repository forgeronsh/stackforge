import { StackforgeError } from "../errors.ts";

/** The address of a page of the app: `path` under `origin`, never another site. */
export function ownAddress(origin: string | undefined, path: string): string {
  if (origin === undefined) {
    throw new StackforgeError(
      "UNAVAILABLE",
      "This host does not say the app's address: update it to use `app.url`.",
    );
  }
  const url = path.startsWith("/") && URL.canParse(path, origin) ? new URL(path, origin) : null;
  // `//other.example` starts with a slash too.
  if (url === null || url.origin !== new URL(origin).origin) {
    throw new StackforgeError(
      "INTERNAL",
      `\`app.url\` takes a path of the app, such as "/orders/12": not ${JSON.stringify(path)}.`,
    );
  }
  return url.href;
}
