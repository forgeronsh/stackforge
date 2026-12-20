// Members: everyone of the Organization with their teams, the invitations still waiting, and an
// invitation sent from here. Turning a person off ends their sessions at once.
import { Avatar } from "@stackforge/ui/avatar";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { Checkbox, Field, Input } from "@stackforge/ui/form";
import { Count } from "@stackforge/ui/trame-marks";
import { Dialog } from "@stackforge/ui/dialog";
import { Table } from "@stackforge/ui/table";
import { page } from "@stackforge/sdk";
import { useAction, useQuery } from "@stackforge/sdk/pages";
import { useState } from "react";

import { Empty, Head, Loading, Shell, failure, when } from "../../../../shared/ui/shell.tsx";
import type { inviteMember } from "../../actions/invite-member.action.ts";
import type { setMemberDisabled } from "../../actions/set-member-disabled.action.ts";
import type { listMembers } from "../../queries/list-members.query.ts";
import type { listTeams } from "../../queries/list-teams.query.ts";

function Invite(props: { onClose: () => void }) {
  const teams = useQuery<typeof listTeams>("people.teams", {});
  const invite = useAction<typeof inviteMember>("people.invite");
  const [email, setEmail] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const send = () =>
    invite
      .run({ email, teams: chosen })
      .then(props.onClose)
      .catch((e: unknown) => setError(failure(e)));
  return (
    <Dialog
      title="Invite a member"
      description="They get a link by mail, valid 7 days."
      onClose={props.onClose}
      footer={
        <>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={invite.pending || email === ""} onClick={send}>
            Send the invitation
          </Button>
        </>
      }
    >
      <div className="fg-ws-stack" style={{ padding: 0 }}>
        <Field label="Email" error={error ?? undefined}>
          {(control) => (
            <Input
              {...control}
              type="email"
              value={email}
              autoFocus
              onChange={(e) => setEmail(e.currentTarget.value)}
            />
          )}
        </Field>
        <div className="fg-ws-line">
          {(teams.data?.teams ?? []).map((team) => (
            <Checkbox
              key={team.id}
              label={team.name}
              checked={chosen.includes(team.id)}
              onChange={(e) =>
                setChosen((list) =>
                  e.currentTarget.checked
                    ? [...list, team.id]
                    : list.filter((id) => id !== team.id),
                )
              }
            />
          ))}
        </div>
      </div>
    </Dialog>
  );
}

function Members() {
  const members = useQuery<typeof listMembers>("people.members", {});
  const teams = useQuery<typeof listTeams>("people.teams", {});
  const disable = useAction<typeof setMemberDisabled>("people.setDisabled");
  const [inviting, setInviting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const teamName = (id: string) => teams.data?.teams.find((t) => t.id === id)?.name ?? id;
  const people = members.data?.people ?? [];
  const invitations = members.data?.invitations ?? [];
  return (
    <Shell
      title="Members"
      tools={
        <Button size="sm" variant="primary" onClick={() => setInviting(true)}>
          Invite
        </Button>
      }
    >
      <Head title="Members" sub="Everyone in the Organization, and the teams they are in." />
      <Loading error={members.error} loading={members.loading && !members.data} />
      {error ? <p className="fg-ws-error">{error}</p> : null}
      {members.data && people.length === 0 ? (
        <Empty
          scene="parts"
          title="No member yet"
          description="Invite the first people of the Organization."
        />
      ) : null}
      {people.length > 0 ? (
        <Table
          label="Members"
          rows={people}
          rowKey={(p) => p.id}
          columns={[
            {
              key: "name",
              header: "Name",
              render: (p) => (
                <span className="fg-b-row">
                  <Avatar name={p.name ?? p.email} size={22} />
                  <span className="fg-ws-row-t">
                    <b>{p.name ?? p.email}</b>
                    {p.name ? <span className="fg-faint">{p.email}</span> : null}
                  </span>
                </span>
              ),
            },
            {
              key: "teams",
              header: "Teams",
              render: (p) => (
                <span className="fg-ws-line">
                  {p.teams.map((t) => (
                    <Badge key={t} tone={t === "admin" ? "strong" : "neutral"}>
                      {teamName(t)}
                    </Badge>
                  ))}
                </span>
              ),
            },
            {
              key: "status",
              header: "Status",
              render: (p) =>
                p.disabled ? (
                  <Badge tone="danger" dot>
                    Off
                  </Badge>
                ) : (
                  <Badge tone="success" dot>
                    Active
                  </Badge>
                ),
            },
            {
              key: "actions",
              header: "",
              align: "end",
              render: (p) => (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={disable.pending}
                  onClick={() =>
                    void disable
                      .run({ person: p.id, disabled: !p.disabled })
                      .then(() => setError(null))
                      .catch((e: unknown) => setError(failure(e)))
                  }
                >
                  {p.disabled ? "Turn on" : "Turn off"}
                </Button>
              ),
            },
          ]}
        />
      ) : null}
      {invitations.length > 0 ? (
        <>
          <div className="fg-ws-sec">
            Invitations <Count value={invitations.length} />
          </div>
          <Table
            label="Invitations"
            rows={invitations}
            rowKey={(i) => i.id}
            columns={[
              { key: "email", header: "Email" },
              {
                key: "teams",
                header: "Teams",
                render: (i) => i.teams.map(teamName).join(", ") || "—",
              },
              {
                key: "expires_at",
                header: "Expires",
                render: (i) => <span className="fg-faint">{when(i.expires_at)}</span>,
              },
            ]}
          />
        </>
      ) : null}
      {inviting ? <Invite onClose={() => setInviting(false)} /> : null}
    </Shell>
  );
}

export const membersPage = page(
  { name: "members", path: "/members", title: "Members", access: "read" },
  Members,
);
