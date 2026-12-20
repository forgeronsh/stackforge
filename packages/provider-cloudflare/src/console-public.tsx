/**
 * The pages anyone opens without signing in: a developer's profile (`/@handle`, their public
 * apps) and an app's install page (`/m/<app>`, what it does, what it asks for, the key that
 * installs it). Cards of the kit's sign-in block, like the console's account pages.
 */
import { Button } from "@stackforge/ui/button";
import { Select } from "@stackforge/ui/select";
import type { ReactNode } from "react";

import { CONSOLE_CSS } from "./console-css.ts";
import { CONSOLE_LAYOUT, Faint, Grid, Mono, Tag } from "./console-ui.tsx";
import type { About, Developer, Visibility } from "./developer.ts";
import { Hint, KeyLink, Lead, page, type Rendered } from "./sign-in-page.tsx";

const frame = (title: string, children: ReactNode, nonce: string): string =>
  page({
    title,
    children,
    go: null,
    nonce,
    script: "",
    heading: title,
    css: CONSOLE_CSS + CONSOLE_LAYOUT,
  });

/** What a profile lists of an app. */
export interface ProfileLine {
  app: string;
  version: string;
  visibility: Visibility;
  about: About;
}

export const profilePage = (
  profile: { developer: Developer; partner: boolean; apps: ProfileLine[] } | null,
  handle: string,
  nonce: string,
): Rendered => {
  if (profile === null)
    return {
      status: 404,
      html: frame(
        "No such developer",
        <Lead>{`@${handle} publishes nothing on Forgeron Cloud.`}</Lead>,
        nonce,
      ),
    };
  const { developer, apps } = profile;
  return {
    status: 200,
    html: frame(
      developer.name,
      <>
        <Lead>
          <Mono>{`@${developer.handle}`}</Mono> · {profile.partner ? "Partner" : "Developer"} ·
          since {developer.joined.slice(0, 10)}
        </Lead>
        {apps.length === 0 ? (
          <Lead>Nothing public yet.</Lead>
        ) : (
          <Grid
            head={["App", "Version", ""]}
            rows={apps.map((a) => [
              <div key="a" className="fg-b-col">
                <b>{a.about.name || a.app}</b>
                <Faint>{a.about.summary}</Faint>
              </div>,
              <Mono key="v">{a.version}</Mono>,
              <KeyLink key="o" href={`/m/${a.app}`}>
                Open
              </KeyLink>,
            ])}
          />
        )}
      </>,
      nonce,
    ),
  };
};

/** What the install page needs of the person opening it. */
export type Viewer =
  | { kind: "anonymous" }
  | { kind: "member"; organizations: { handle: string; name: string }[] };

export const installPage = (
  app: {
    app: string;
    version: string;
    visibility: Visibility;
    publisher: string;
    name: string;
    about: About;
    shared: boolean;
    partner: boolean;
  } | null,
  viewer: Viewer,
  share: string | null,
  nonce: string,
  error?: string,
  /** `view`: what the app is, one button. `choose`: the Organization to install it on. */
  step: "view" | "choose" = "view",
): Rendered => {
  if (app === null)
    return {
      status: 404,
      html: frame(
        "No such app",
        <Lead>This app does not exist, or its link is not valid any more.</Lead>,
        nonce,
      ),
    };
  const { about } = app;
  return {
    status: error === undefined ? 200 : 400,
    html: frame(
      about.name || app.app,
      <>
        <Lead>
          <Mono>{app.app}</Mono> {app.version} · by <a href={`/@${app.publisher}`}>{app.name}</a>{" "}
          {app.partner ? (
            <>
              <Tag tone="blue">Partner</Tag>{" "}
            </>
          ) : null}
          <Tag tone={app.visibility === "marketplace" ? "green" : "gray"}>
            {app.visibility === "marketplace"
              ? "In the Marketplace"
              : app.shared
                ? "Shared with you"
                : "Public"}
          </Tag>
        </Lead>
        {about.summary === "" ? null : <p>{about.summary}</p>}
        {error === undefined ? null : <p role="alert">{error}</p>}
        {about.permissions.length === 0 ? (
          <Lead>It asks for no permission beyond its own data.</Lead>
        ) : (
          <Grid
            head={["It asks for", "Why"]}
            rows={about.permissions.map((p) => [
              <span key="p" className="fg-b-col">
                <Mono>{p.permission}</Mono>
                <Faint>{p.level ?? "standard"}</Faint>
              </span>,
              p.why ?? <Faint>No reason given</Faint>,
            ])}
          />
        )}
        {step === "view" ? (
          <KeyLink
            href={`/m/${app.app}/install${share === null ? "" : `?share=${encodeURIComponent(share)}`}`}
            kind="primary"
          >
            Install on forgeron.sh
          </KeyLink>
        ) : viewer.kind === "anonymous" ? (
          <>
            <KeyLink href="/" kind="primary">
              Sign in to Forgeron Cloud to install it
            </KeyLink>
            <Hint>Then open this link again.</Hint>
          </>
        ) : viewer.organizations.length === 0 ? (
          <KeyLink href="/orgs/new" kind="primary">
            Create an Organization to install it
          </KeyLink>
        ) : (
          <form method="post" action={`/m/${app.app}/install`} className="fg-b-col">
            {share === null ? null : <input type="hidden" name="share" value={share} />}
            <Lead>Where do you want to install it?</Lead>
            <Select
              name="org"
              aria-label="Organization"
              options={viewer.organizations.map((o) => ({
                value: o.handle,
                label: `${o.name} (${o.handle})`,
              }))}
            />
            <Button type="submit" size="lg" variant="primary">
              Install
            </Button>
          </form>
        )}
        <Hint>
          You see what it asks for before installing; an Organization's admin can remove it later.
        </Hint>
      </>,
      nonce,
    ),
  };
};
