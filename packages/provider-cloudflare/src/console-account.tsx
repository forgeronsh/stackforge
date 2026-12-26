/** The pages of the account itself: its Organizations, what it pays, who it is. */
import { PlusSignIcon } from "@forgeron/icons";
import { Avatar } from "@stackforge/ui/avatar";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";

import { REGIONS } from "./region.ts";
import type { Here } from "./console-model.ts";
import { shell } from "./console-shell.tsx";
import {
  Empty,
  Ic,
  Line,
  LinkKey,
  List,
  Mono,
  OrgAvatar,
  Page,
  Post,
  Sect,
  Setting,
} from "./console-ui.tsx";
import type { Rendered } from "./sign-in-page.tsx";
import { Stamp } from "./stamps.tsx";

/** The first page of the console: the Organizations of the account, or how to make the first. */
export function organizationsPage(here: Here, domain: string): Rendered {
  const { organizations } = here;
  const none = organizations.length === 0;
  return shell(here, undefined, {
    at: "/",
    title: "Organizations",
    ...(none
      ? {}
      : {
          actions: (
            <LinkKey href="/orgs/new" variant="primary">
              <Ic icon={PlusSignIcon} />
              New organization
            </LinkKey>
          ),
        }),
    children: (
      <Page narrow>
        {none ? (
          <Empty
            stamp="welcome"
            title="No organization yet"
            text="Your company or your team: its people sign in at its own address, and its apps live beside it."
            action={
              <Button href="/orgs/new" variant="primary">
                New organization
              </Button>
            }
          />
        ) : (
          <List>
            {organizations.map((o) => (
              <Line
                key={o.handle}
                href={`/orgs/${o.handle}`}
                mark={<OrgAvatar org={o} size={24} />}
                title={o.name}
                sub={`Hosted in ${REGIONS[o.region ?? "eu"].label}`}
                end={<span className="fg-mono fg-muted">{`${o.handle}.${domain}`}</span>}
              />
            ))}
          </List>
        )}
      </Page>
    ),
  });
}

export function billingPage(here: Here): Rendered {
  return shell(here, undefined, {
    at: "/billing",
    title: "Billing",
    children: (
      <Page narrow>
        <div className="fc-hero">
          <Stamp name="billing" size={72} />
          <div>
            <h2>Nothing to pay</h2>
            <p>Forgeron Cloud is in preview. You will hear from us well before a first bill.</p>
          </div>
        </div>
        {here.organizations.length === 0 ? null : (
          <Sect title="By organization">
            <List>
              {here.organizations.map((o) => (
                <Line
                  key={o.handle}
                  href={`/orgs/${o.handle}/usage`}
                  mark={<OrgAvatar org={o} size={24} />}
                  title={o.name}
                  sub="What it used"
                  end={<Badge>Preview</Badge>}
                />
              ))}
            </List>
          </Sect>
        )}
      </Page>
    ),
  });
}

export function profilePage(here: Here): Rendered {
  const { account } = here;
  return shell(here, undefined, {
    at: "/account",
    title: "Profile",
    children: (
      <Page narrow>
        <div className="fc-hero">
          <Avatar name={account.name} size={48} />
          <div>
            <h2>{account.name}</h2>
            <p>
              <Mono>@{account.handle}</Mono>
            </p>
          </div>
        </div>
        <Sect title="You">
          <List>
            <Setting label="Username" help="On your public page and your apps.">
              <Mono>@{account.handle}</Mono>
            </Setting>
            <Setting label="Email" help="Codes and invitations are sent here.">
              {account.email}
            </Setting>
            <Setting label="Sign-in" help="Your face, your finger or your device. No password.">
              Passkey
            </Setting>
          </List>
        </Sect>
        <Sect title="This browser">
          <List>
            <Setting
              label="Signed in"
              help="Computers signed in with the command line are in Keys."
            >
              <LinkKey href="/developer/keys" variant="ghost">
                Keys
              </LinkKey>
              <Post action="/sign-out">Sign out</Post>
            </Setting>
          </List>
        </Sect>
      </Page>
    ),
  });
}
