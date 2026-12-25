// Inviting people: several addresses at once, their role and their teams, and what they will open.
import { useAction } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { Combobox } from "@stackforge/ui/combobox";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Textarea } from "@stackforge/ui/form";
import { SelectMenu } from "@stackforge/ui/overlays";
import { useState } from "react";

import { ADMIN_TEAM, appsOf, plural } from "../../../shared/ui/org.ts";
import { Mark } from "../../../shared/ui/parts.tsx";
import { failure, useChange, useHere } from "../../../shared/ui/shell.tsx";
import type { inviteMember } from "../actions/invite-member.action.ts";

export const ROLES = [
  { value: "admin", label: "Admin" },
  { value: "member", label: "Member" },
];

export function Invite({ onClose }: { onClose: () => void }) {
  const { org } = useHere();
  const change = useChange();
  const invite = useAction<typeof inviteMember>("people.invite");
  const [text, setText] = useState("");
  const [role, setRole] = useState("member");
  const [teams, setTeams] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const emails = [...new Set(text.split(/[\s,;]+/).filter((m) => /.+@.+\..+/.test(m)))];
  const into = role === "admin" ? [ADMIN_TEAM, ...teams] : teams;
  const opens = appsOf(org, { teams: into, disabled: false });
  const send = async () => {
    setSending(true);
    const refused: string[] = [];
    const why: string[] = [];
    for (const email of emails) {
      try {
        await invite.run({ email, teams: into });
      } catch (e) {
        refused.push(email);
        why.push(failure(e));
      }
    }
    setSending(false);
    const sent = emails.length - refused.length;
    if (sent > 0) await change(async () => {}, `${plural(sent, "invitation")} sent`);
    if (refused.length === 0) return onClose();
    // What was sent leaves the field: only the addresses to correct stay.
    setText(refused.join(", "));
    setError([...new Set(why)].join(" "));
  };
  return (
    <Dialog
      title="Invite people"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={emails.length === 0 || sending}
            onClick={() => void send()}
          >
            {emails.length > 1 ? `Send ${emails.length} invitations` : "Send invitation"}
          </Button>
        </>
      }
    >
      <div className="ad-form">
        <Field
          label="Email addresses"
          hint="Several at once: put a comma or a space between them."
          error={error}
        >
          {(control) => (
            <Textarea
              {...control}
              data-autofocus=""
              rows={2}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setError(null);
              }}
              placeholder="alex@company.com, robin@company.com"
            />
          )}
        </Field>
        <div className="ad-cols">
          <SelectMenu
            label="Role"
            showLabel
            options={ROLES}
            value={role}
            onChange={(v) => setRole(v ?? "member")}
          />
          <div className="fg-field">
            <span className="fg-field-label">Teams</span>
            <Combobox
              label="Teams"
              multiple
              placeholder="Choose teams"
              options={org.teams
                .filter((t) => t.id !== ADMIN_TEAM)
                .map((t) => ({ value: t.id, label: t.name }))}
              value={teams}
              onChange={setTeams}
            />
          </div>
        </div>
        <div className="ad-opens">
          <span>They will open</span>
          {opens.length ? (
            opens.map((app) => (
              <span key={app.id} className="ad-name">
                <Mark app={app} size={18} />
                {app.name}
              </span>
            ))
          ) : (
            <span>no app yet: choose a team</span>
          )}
        </div>
      </div>
    </Dialog>
  );
}
