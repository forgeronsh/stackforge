// What is known of a person, in two columns. HR changes a value where it stands.
import { navigate } from "@stackforge/sdk/pages";
import { SelectMenu } from "@stackforge/ui/overlays";
import type { ReactNode } from "react";

import { Face, Facts } from "../../../shared/ui/parts.tsx";
import { useApp, useData, useRun, type Entry } from "../../../shared/ui/store.tsx";
import { CONTRACT, day, long, since } from "../../../shared/ui/words.ts";
import type { linkAccount } from "../actions/link-account.action.ts";
import type { ChangeFieldValue } from "../domain/entities/change.entity.ts";
import type { freeAccounts } from "../queries/free-accounts.query.ts";

export function PersonFacts(props: {
  of: Entry;
  /** Beside a list: a manager opens in the same panel, and what they are good at shows too. */
  onSee?: (id: string) => void;
}) {
  const app = useApp();
  const { of, onSee } = props;
  const text = (label: string, value: string): [string, ReactNode] | null =>
    value ? [label, <span key={label}>{value}</span>] : null;
  const edit = (label: string, field: ChangeFieldValue, value: string) =>
    app.hr
      ? ([
          label,
          <button
            key={label}
            type="button"
            className="pp-edit"
            title={`Change: ${label.toLowerCase()}`}
            onClick={() => app.change({ personId: of.id, field })}
          >
            {value || <span className="fg-ap-none">Add</span>}
          </button>,
        ] as [string, ReactNode])
      : text(label, value);
  const boss = app.people.get(of.managerId ?? "");
  const contract = of.contract
    ? `${CONTRACT[of.contract]}${of.contractEndOn ? `, until ${long(of.contractEndOn)}` : ""}`
    : "";
  return (
    <Facts
      items={[
        text("Email", of.email),
        text("Phone", of.phone),
        edit("Place", "site", of.site),
        text("Pronouns", of.pronouns),
        app.hr ? edit("Job title", "title", of.title) : null,
        app.hr ? edit("Team", "teamId", app.team(of.teamId)) : null,
        boss
          ? [
              "Reports to",
              <button
                key="boss"
                type="button"
                onClick={() => (onSee ? onSee(boss.id) : navigate(`/people/${boss.id}`))}
              >
                <Face id={boss.id} />
                {boss.name}
              </button>,
            ]
          : app.hr
            ? edit("Reports to", "managerId", "")
            : null,
        app.close(of.id) ? edit("Contract", "contract", contract) : null,
        app.close(of.id) ? edit("Work time", "workTime", of.workTime ?? "") : null,
        of.startOn > app.today
          ? text("Starts", day(of.startOn, app.today))
          : text("Here for", since(of.startOn, app.today)),
        of.leaveOn ? text("Last day", long(of.leaveOn)) : null,
        onSee ? text("Ask about", of.skills.join(", ")) : null,
        app.hr && of.memberId === null ? ["Account", <Account key="account" of={of} />] : null,
      ]}
    />
  );
}

/** The account an admin opened for this person: until then, they see nothing of People. */
function Account({ of }: { of: Entry }) {
  const app = useApp();
  const free = useData<typeof freeAccounts>("directory.accounts", {}).data ?? [];
  const { run } = useRun<typeof linkAccount>("directory.linkAccount");
  if (free.length === 0) return <span className="fg-ap-none">Not opened yet</span>;
  return (
    <SelectMenu
      label="Account"
      placeholder="Link an account"
      value={null}
      onChange={(memberId) =>
        run({ personId: of.id, memberId }, () => app.say("Account linked", of.name))
      }
      options={free.map((account) => ({ value: account.id, label: account.name }))}
    />
  );
}
