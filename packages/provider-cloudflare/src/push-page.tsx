/**
 * The page of an Organization's address where a person adds the browser they are in, so that it
 * shows the pushes of every app, and what goes with it: the service worker that shows them, and
 * the manifest that lets an iPhone keep the page on its home screen, which iOS asks for first.
 */
import { PUSH_MANIFEST_PATH, PUSH_PATH, PUSH_SCRIPT } from "@stackforge/host-core";

import { Hint, Key, KeyLink, Lead, page, type Rendered } from "./sign-in-page.tsx";

/** What a click on a push opens, with the id of its notification. */
export const PUSH_OPEN = /^\/_sf\/push\/open\/([0-9]{1,15})$/;

export const pushManifest = (name: string): object => ({
  name,
  short_name: name,
  start_url: PUSH_PATH,
  scope: "/",
  display: "standalone",
  icons: [{ src: "/_sf/org-icon", sizes: "any" }],
});

/** `back`: where the person came from, an address of the Organization. */
export const pushPage = (
  org: string,
  key: string,
  back: { url: string; name: string } | null,
  nonce: string,
): Rendered => ({
  status: 200,
  html: page({
    title: "Notifications on this device",
    go: null,
    nonce,
    script: PUSH_SCRIPT,
    manifest: PUSH_MANIFEST_PATH,
    children: (
      <>
        <script
          type="application/json"
          id="push"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({ key }).replaceAll("<", "\\u003c"),
          }}
        />
        <form data-part="ask">
          <Lead>Your apps of {org} can tell you here when something needs you.</Lead>
          <Key type="button" id="push-add">
            Turn on notifications
          </Key>
          <div role="alert" id="push-error" hidden />
          <Hint>
            Once for all your apps. On a device you share, sign out when you leave: it stops them.
          </Hint>
        </form>
        <form data-part="on" hidden>
          <Lead>This device now shows the notifications of your apps.</Lead>
          <KeyLink
            href={back?.url ?? "/"}
            kind="primary"
            {...(back === null ? {} : { id: "push-back" })}
          >
            {back === null ? "Open your apps" : `Back to ${back.name}`}
          </KeyLink>
        </form>
        <div data-part="denied" hidden>
          <Lead>
            This browser blocks the notifications of {org}. Allow them in its settings for this
            site, then open this page again.
          </Lead>
        </div>
        <div data-part="home" hidden>
          <Lead>
            On an iPhone or an iPad, tap Share, then Add to Home Screen, and open {org} from there
            to turn on its notifications.
          </Lead>
        </div>
        <div data-part="none" hidden>
          <Lead>This browser cannot show notifications. Try another one.</Lead>
        </div>
      </>
    ),
  }),
});

/** A push whose notification is gone, or is somebody else's: nothing says which. */
export const pushGonePage = (nonce: string): Rendered => ({
  status: 404,
  html: page({
    title: "Nothing to open",
    go: null,
    nonce,
    script: "",
    children: (
      <>
        <Lead>This notification is gone, or is for somebody else.</Lead>
        <KeyLink href="/">Open your apps</KeyLink>
      </>
    ),
  }),
});
