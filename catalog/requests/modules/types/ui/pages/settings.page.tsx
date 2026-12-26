// Settings: who holds each role, the manager of each team, and the time to answer.
import { page } from "@stackforge/sdk";
import { useAction, type ResultOf } from "@stackforge/sdk/pages";
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@stackforge/ui/dropdown-menu";
import { SelectMenu } from "@stackforge/ui/overlays";
import { personOptions } from "@stackforge/ui/pickers";

import { ROLES, WHO, type Role } from "../../../../shared/flow/flow.ts";
import { Frame } from "../../../../shared/ui/frame.tsx";
import { useKept } from "../../../../shared/ui/kept.ts";
import { sayError } from "../../../../shared/ui/notices.ts";
import { Setting, Waiting } from "../../../../shared/ui/waiting.tsx";
import type { saveSetup } from "../../actions/save-setup.action.ts";
import type { getSetup } from "../../queries/get-setup.query.ts";
import { peopleOptions } from "../people-options.ts";

type Data = ResultOf<typeof getSetup>;
type Holders = Data["setup"]["roles"][Role];

const FOR: Readonly<Record<Role, string>> = {
  direction: "Also answers when another role has nobody.",
  finance: "Amounts, invoices, advances.",
  it: "Accesses, licences, equipment.",
  hr: "Long absences, arrivals, documents.",
  office: "Orders, keys, badges.",
};

/** A role goes to a team, to people, or both. */
function RolePicker(props: { role: Role; held: Holders; data: Data; save: (h: Holders) => void }) {
  const { role, held, data, save } = props;
  const team = data.teams.find((t) => t.id === held.teamId);
  const people = data.people.filter((p) => held.people.includes(p.id));
  const names = [...(team ? [`${team.name} team`] : []), ...people.map((p) => p.name)];
  const flip = (id: string) =>
    held.people.includes(id) ? held.people.filter((p) => p !== id) : [...held.people, id];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button size="sm" aria-label={`Who holds ${WHO[role].title}`}>
            {names.length === 0
              ? "Choose"
              : names.length > 2
                ? `${names[0]} and ${names.length - 1} more`
                : names.join(" and ")}
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="rq-pick">
        {data.teams.length > 0 ? (
          <DropdownMenuGroup>
            <DropdownMenuLabel>A team</DropdownMenuLabel>
            {data.teams.map((t) => (
              <DropdownMenuCheckboxItem
                key={t.id}
                checked={t.id === held.teamId}
                closeOnClick={false}
                onCheckedChange={(on: boolean) => save({ ...held, teamId: on ? t.id : null })}
              >
                {t.name}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuGroup>
        ) : null}
        <DropdownMenuGroup>
          <DropdownMenuLabel>People</DropdownMenuLabel>
          {data.people.map((p) => (
            <DropdownMenuCheckboxItem
              key={p.id}
              className="fg-ap-mi"
              checked={held.people.includes(p.id)}
              closeOnClick={false}
              onCheckedChange={() => save({ ...held, people: flip(p.id) })}
            >
              <Avatar name={p.name} size={16} {...(p.avatar ? { src: p.avatar } : {})} />
              <span>{p.name}</span>
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A team without a manager: Direction answers. */
const NOBODY = "_";

const ANSWER_IN = [
  { value: "4h", label: "4 hours" },
  { value: "1d", label: "1 working day" },
  { value: "2d", label: "2 working days" },
  { value: "5d", label: "5 working days" },
] as const;

function Sections({ data }: { data: Data }) {
  const { run } = useAction<typeof saveSetup>("types.saveSetup");
  const { setup, teams, people } = data;
  const managers = personOptions(peopleOptions(people));
  const save = (changes: Parameters<typeof run>[0]) => void run(changes).catch(sayError);
  return (
    <div className="fg-ap-scroll">
      <div className="fg-ap-col">
        <section>
          <h2 className="rq-h2">Who approves</h2>
          {ROLES.map((role) => (
            <Setting key={role} title={WHO[role].title} text={FOR[role]}>
              <RolePicker
                role={role}
                held={setup.roles[role]}
                data={data}
                save={(held) => save({ roles: { ...setup.roles, [role]: held } })}
              />
            </Setting>
          ))}
        </section>
        <section>
          <h2 className="rq-h2">Managers</h2>
          {teams.length === 0 ? (
            <p className="rq-sub">
              Teams are made in Administration. Without one, Direction answers as the manager.
            </p>
          ) : (
            <p className="rq-sub">
              The manager someone has in People is asked first. These answer for everyone else.
            </p>
          )}
          {teams.map((t) => (
            <Setting
              key={t.id}
              title={t.name}
              text={t.members === 1 ? "1 person" : `${t.members} people`}
            >
              <SelectMenu
                label={`Manager of ${t.name}`}
                size="sm"
                value={setup.managers[t.id] ?? NOBODY}
                options={[{ value: NOBODY, label: "Direction" }, ...managers]}
                onChange={(id) => {
                  const { [t.id]: _, ...others } = setup.managers;
                  save({ managers: id && id !== NOBODY ? { ...others, [t.id]: id } : others });
                }}
              />
            </Setting>
          ))}
        </section>
        <section>
          <h2 className="rq-h2">Answers</h2>
          <Setting
            title="Time to answer"
            text="After it, the request is late and the person is reminded."
          >
            <SelectMenu
              label="Time to answer"
              size="sm"
              value={setup.answerIn}
              options={ANSWER_IN}
              onChange={(v) => {
                const chosen = ANSWER_IN.find((a) => a.value === v);
                if (chosen) save({ answerIn: chosen.value });
              }}
            />
          </Setting>
          <Setting
            title="Your own requests"
            text="Nobody approves what they asked for. Someone else does."
          >
            <span className="fg-faint">Always</span>
          </Setting>
          <Setting title="Claude decides" text="It finds and prepares requests. A person answers.">
            <span className="fg-faint">Never</span>
          </Setting>
        </section>
      </div>
    </div>
  );
}

function Settings() {
  const { data, error } = useKept<typeof getSetup>("types.setup", {});
  return (
    <Frame place="settings" title={<b>Settings</b>}>
      {data ? <Sections data={data} /> : <Waiting error={error} />}
    </Frame>
  );
}

export const settingsPage = page(
  { name: "settings", path: "/settings", title: "Settings", access: "admin" },
  Settings,
);
