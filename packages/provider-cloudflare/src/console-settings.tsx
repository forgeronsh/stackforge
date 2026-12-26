/**
 * The settings of an Organization: its face, its address, how people sign in, the addresses its
 * mail no longer reaches. Then its people and what their AI clients may do, until Administration
 * has a page for each.
 */
import { Avatar } from "@stackforge/ui/avatar";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { Input } from "@stackforge/ui/form";
import { Select } from "@stackforge/ui/select";

import type { BlockedAddress } from "./admin.ts";
import { HUB_APP, appName, hostOf, plural } from "./console-facts.ts";
import type { Message, OrgHere } from "./console-model.ts";
import { adminUrl } from "./console-overview.tsx";
import { shell } from "./console-shell.tsx";
import {
  Copy,
  Empty,
  Line,
  List,
  Mono,
  OrgAvatar,
  Out,
  Page,
  Post,
  Rows,
  Said,
  Sect,
  Setting,
  When,
} from "./console-ui.tsx";
import type { Rendered } from "./sign-in-page.tsx";

const status = (message: Message | undefined) => (message?.error === undefined ? 200 : 400);

export function settingsPage(
  here: OrgHere,
  blocked: BlockedAddress[],
  message?: Message,
): Rendered {
  const { org, now } = here;
  const base = `/orgs/${org.handle}`;
  const admin = adminUrl(org);
  return shell(here, org, {
    at: `${base}/settings`,
    title: "Settings",
    status: status(message),
    children: (
      <Page narrow>
        <Said message={message} />
        <Sect title="Identity">
          <List>
            <Setting label="Icon" help="Browser tab, Hub and mail. Square, 256 KB at most.">
              <OrgAvatar org={org} size={32} />
              <form
                method="post"
                action={`${base}/icon`}
                encType="multipart/form-data"
                data-send-on-change=""
              >
                <label className="fg-btn fg-btn-secondary fg-btn-sm" data-slot="button">
                  {org.icon === true ? "Change" : "Add"}
                  <input
                    className="fg-sr"
                    type="file"
                    name="icon"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    aria-label="Icon"
                    required
                  />
                </label>
                <noscript>
                  <Button type="submit" size="sm">
                    Send
                  </Button>
                </noscript>
              </form>
              {org.icon === true ? (
                <Post action={`${base}/icon/remove`} variant="ghost">
                  Remove
                </Post>
              ) : null}
            </Setting>
            <Setting label="Name">{org.name}</Setting>
            <Setting label="Address" help="Cannot change: links and mail depend on it.">
              <Copy value={`${org.signIn}/`} text={hostOf(org.signIn)} />
            </Setting>
            <Setting label="First page" help="What members see at the address.">
              <form method="post" action={`${base}/default-app`}>
                <Select
                  name="app"
                  aria-label="First page"
                  defaultValue={org.defaultApp ?? ""}
                  options={[
                    { value: "", label: "Hub" },
                    ...org.apps
                      .filter((a) => a.live && a.app !== HUB_APP)
                      .map((a) => ({ value: a.slug, label: appName(a.app, a.slug) })),
                  ]}
                />
                <Button type="submit" size="sm">
                  Save
                </Button>
              </form>
            </Setting>
          </List>
        </Sect>
        <Sect title="Sign-in" line="Passkeys and codes by mail always work.">
          <List>
            <Setting
              label="With a Forgeron account"
              help="Members use the account of this console. Only members and people invited get in."
            >
              <span className="fg-muted">{org.forgeron ? "On" : "Off"}</span>
              <Post
                action={`${base}/methods/forgeron`}
                fields={{ on: org.forgeron ? "off" : "on" }}
              >
                {org.forgeron ? "Turn off" : "Turn on"}
              </Post>
            </Setting>
          </List>
        </Sect>
        {blocked.length === 0 ? null : (
          <Sect
            title="Mail that does not arrive"
            line="These addresses refused a mail: the apps no longer write to them."
          >
            <List>
              {blocked.map((b) => (
                <Line
                  key={b.email}
                  title={b.email}
                  sub={
                    <>
                      {b.why === "complained" ? "Marked as spam" : (b.reason ?? "Came back")},{" "}
                      {appName(b.app)}, <When at={b.at} now={now} />
                    </>
                  }
                  end={
                    <Post action={`${base}/mail/unblock`} fields={{ email: b.email }}>
                      Write again
                    </Post>
                  }
                />
              ))}
            </List>
          </Sect>
        )}
        {admin === undefined ? null : (
          <Sect title="See also">
            <div className="fc-links">
              <Out href={admin}>People, teams and access</Out>
              <Out href={`${admin}audit`}>Audit log</Out>
            </div>
          </Sect>
        )}
      </Page>
    ),
  });
}

export function membersPage(here: OrgHere, message?: Message): Rendered {
  const { org, account } = here;
  const base = `/orgs/${org.handle}`;
  return shell(here, org, {
    at: `${base}/settings/members`,
    title: "Members",
    status: status(message),
    children: (
      <Page>
        <Said message={message} />
        <Sect
          title="Invite someone"
          line="The link in their mail lets them in once, for seven days."
        >
          <form method="post" action={`${base}/invite`} className="fc-row">
            <Input
              name="email"
              type="email"
              maxLength={255}
              placeholder="name@company.com"
              aria-label="Address to invite"
              required
            />
            <Select
              name="role"
              aria-label="Role"
              options={[
                { value: "member", label: "Member" },
                { value: "admin", label: "Admin" },
              ]}
            />
            <Button type="submit" variant="primary">
              Invite
            </Button>
          </form>
        </Sect>
        {org.joined ? null : (
          <List>
            <Line
              title={`You are not a member of ${org.name} yet`}
              sub="Join it to use its apps and its Administration."
              end={<Post action={`${base}/join`}>Join as admin</Post>}
            />
          </List>
        )}
        {org.members.length === 0 ? (
          <Empty stamp="people" title="No member yet" text="Join it yourself, or invite someone." />
        ) : (
          <Sect title={plural(org.members.length, "member")}>
            <Rows
              label="Members"
              columns={[
                { label: "Member" },
                { label: "Email", wide: true },
                { label: "Role" },
                { label: "Forgeron account", wide: true },
                { label: "", end: true },
              ]}
              rows={org.members.map((m) => ({
                key: m.id,
                mark: <Avatar name={m.name === "" ? m.email : m.name} size={20} />,
                name: <b>{m.name === "" ? m.email : m.name}</b>,
                cells: [
                  <span key="e" className="fg-muted">
                    {m.email}
                  </span>,
                  m.disabled ? (
                    <Badge key="r" tone="danger" variant="plain">
                      Disabled
                    </Badge>
                  ) : (
                    <span key="r">{m.admin ? "Admin" : "Member"}</span>
                  ),
                  <span key="l" className={m.linked ? undefined : "fg-faint"}>
                    {m.linked ? "Linked" : "Not linked"}
                  </span>,
                  m.email === account.email ? (
                    <span key="y" className="fg-faint">
                      You
                    </span>
                  ) : (
                    <Post
                      key="p"
                      action={`${base}/members/${m.disabled ? "enable" : "disable"}`}
                      fields={{ person: m.id }}
                      variant="ghost"
                    >
                      {m.disabled ? "Enable" : "Disable"}
                    </Post>
                  ),
                ],
              }))}
            />
          </Sect>
        )}
        {org.invitations.length === 0 ? null : (
          <Sect title="Invitations waiting">
            <List>
              {org.invitations.map((i) => (
                <Line
                  key={i.id}
                  mark={<Avatar name={i.email} size={24} />}
                  title={i.email}
                  sub={
                    <>
                      {i.admin ? "Admin" : "Member"}, until <When at={i.expires * 1000} />
                    </>
                  }
                  end={
                    <Post
                      action={`${base}/invitations/revoke`}
                      fields={{ invitation: i.id }}
                      variant="ghost"
                    >
                      Withdraw
                    </Post>
                  }
                />
              ))}
            </List>
          </Sect>
        )}
      </Page>
    ),
  });
}

export function aiAccessPage(here: OrgHere): Rendered {
  const { org, now } = here;
  const base = `/orgs/${org.handle}`;
  const { classic, connections, log } = org.mcp;
  return shell(here, org, {
    at: `${base}/settings/mcp`,
    title: "AI access",
    children: (
      <Page narrow>
        <Sect
          title="Connect Claude or another client"
          line="It signs in as the member, with the member's rights."
        >
          <List>
            <Setting label="Address to give it">
              <Copy value={`${org.signIn}/mcp`} text={`${hostOf(org.signIn)}/mcp`} />
            </Setting>
            <Setting
              label="One tool per action"
              help="Off, the client gets two tools, search and execute, and keeps its context small."
            >
              <span className="fg-muted">{classic ? "On" : "Off"}</span>
              <Post action={`${base}/mcp/classic`} fields={{ on: classic ? "off" : "on" }}>
                {classic ? "Turn off" : "Turn on"}
              </Post>
            </Setting>
          </List>
        </Sect>
        <Sect title="Connected">
          {connections.length === 0 ? (
            <p className="fc-prose fg-muted">Nobody has connected a client yet.</p>
          ) : (
            <List>
              {connections.map((c) => (
                <Line
                  key={c.id}
                  mark={<Avatar name={c.who} size={24} />}
                  title={c.client}
                  sub={c.who}
                  meta={c.used === 0 ? "Never used" : <When at={c.used * 1000} now={now} />}
                  end={
                    <Post
                      action={`${base}/mcp/disconnect`}
                      fields={{ connection: c.id }}
                      variant="ghost"
                    >
                      Disconnect
                    </Post>
                  }
                />
              ))}
            </List>
          )}
        </Sect>
        {log.length === 0 ? null : (
          <Sect title="Lately">
            <Rows
              label="The last calls"
              columns={[
                { label: "What" },
                { label: "Detail", wide: true },
                { label: "Member" },
                { label: "When", end: true },
              ]}
              rows={log.map((l, i) => ({
                key: String(i),
                name: <Mono>{l.op}</Mono>,
                cells: [
                  <span key="d" className="fc-clip">
                    {l.detail}
                  </span>,
                  l.who,
                  <When key="w" at={l.at * 1000} now={now} />,
                ],
              }))}
            />
          </Sect>
        )}
      </Page>
    ),
  });
}
