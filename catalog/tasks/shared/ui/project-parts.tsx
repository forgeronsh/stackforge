// The parts of the page of a project: its properties, and the windows that add to it.
import { Calendar01Icon, PlusIcon } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Input, Textarea } from "@stackforge/ui/form";
import { Icon } from "@stackforge/ui/icon";
import { DatePicker } from "@stackforge/ui/overlays";
import { OptionPicker, PersonPicker } from "@stackforge/ui/pickers";
import { Popover } from "@stackforge/ui/popover";
import { Checkbox } from "@stackforge/ui/form";
import { Pills } from "@stackforge/ui/trame-marks";
import { useAction, useLauncher, type InputOf, type ResultOf } from "@stackforge/sdk/pages";
import { useContext, useState } from "react";
import { CatalogContext } from "./catalog.ts";
import { pickable } from "./fields.tsx";
import { shortDay } from "./model.ts";
import { PeopleContext } from "./people.tsx";
import { Health, HEALTH, PROJECT_STATUSES, ProjectMark, type HealthName } from "./project.tsx";
import { useRead } from "./read.ts";
import type {
  getProject,
  listInitiatives,
  postUpdate,
  saveInitiative,
  updateProject,
} from "../../modules/planning/index.ts";

export type Found = ResultOf<typeof getProject>;
export type Change = Omit<InputOf<typeof updateProject>, "projectId">;

/** Says how the project goes: its health, and why. */
export function WriteUpdate(props: { projectId: string; health: HealthName; onClose: () => void }) {
  const post = useAction<typeof postUpdate>("planning.postUpdate");
  const [health, setHealth] = useState(props.health);
  const [body, setBody] = useState("");
  const send = async () => {
    if (!body.trim() || post.pending) return;
    const done = await post
      .run({ projectId: props.projectId, health, body: body.trim() })
      .catch(() => null); // Said in the window.
    if (done) props.onClose();
  };
  return (
    <Dialog
      title="Write an update"
      onClose={props.onClose}
      footer={
        <Button
          variant="primary"
          disabled={!body.trim() || post.pending}
          onClick={() => void send()}
        >
          Post
        </Button>
      }
    >
      <div className="tk-form">
        <Pills
          label="Health"
          value={health}
          onChange={setHealth}
          options={(Object.keys(HEALTH) as HealthName[]).map((h) => ({
            value: h,
            label: HEALTH[h].label,
          }))}
        />
        <Textarea
          data-autofocus
          aria-label="Update"
          rows={4}
          placeholder="What moved, what is next, what is in the way?"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void send();
          }}
        />
        {post.error ? <p className="fg-ws-error">{post.error.message}</p> : null}
      </div>
    </Dialog>
  );
}

/** One field and a button: a milestone, a goal. */
export function NameIt(props: {
  title: string;
  placeholder: string;
  onSave: (name: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await props.onSave(name.trim());
      props.onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={props.title}
      onClose={props.onClose}
      footer={
        <Button variant="primary" disabled={!name.trim() || busy} onClick={() => void send()}>
          Add
        </Button>
      }
    >
      <form
        className="tk-form"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <Input
          data-autofocus
          aria-label="Name"
          placeholder={props.placeholder}
          maxLength={80}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <button type="submit" hidden />
        {error ? <p className="fg-ws-error">{error}</p> : null}
      </form>
    </Dialog>
  );
}

export function Day(props: {
  label: string;
  value: string | null;
  onChange: (day: string | null) => void;
}) {
  return (
    <DatePicker
      label={props.label}
      clearable
      presets={[]}
      value={props.value}
      onChange={props.onChange}
    >
      <Icon icon={Calendar01Icon} size={12} variant="mono" />
      {props.value ? shortDay(props.value) : <span className="fg-ap-none">No date</span>}
    </DatePicker>
  );
}

export function Properties(props: {
  project: Found["project"];
  done: { completed: number; total: number } | undefined;
  save: (change: Change) => Promise<void>;
}) {
  const { done, project, save } = props;
  const catalog = useContext(CatalogContext);
  const people = useContext(PeopleContext);
  const me = useLauncher()?.person.id;
  const goals = useRead<typeof listInitiatives>("planning.initiatives", {}).data ?? [];
  const create = useAction<typeof saveInitiative>("planning.saveInitiative").run;
  const [naming, setNaming] = useState(false);
  const teams = catalog.teams.filter((t) => project.teamIds.includes(t.id));
  return (
    <aside className="fg-ap-props" aria-label="Properties">
      <dl className="fg-ap-propc">
        <dt>Status</dt>
        <dd>
          <OptionPicker
            label="Status"
            value={project.status}
            onChange={(status) => void save({ status })}
            options={PROJECT_STATUSES.map((s) => ({
              ...s,
              glyph: <ProjectMark status={s.value} />,
            }))}
          />
        </dd>
        <dt>Health</dt>
        <dd className="tk-plain">
          <Health health={project.health} />
        </dd>
        <dt>Progress</dt>
        <dd className="tk-plain">{done ? `${done.completed} of ${done.total}` : ""}</dd>
        <dt>Lead</dt>
        <dd>
          <PersonPicker
            people={pickable(people)}
            {...(me ? { me } : {})}
            noneLabel="Nobody"
            value={project.leadId}
            onChange={(leadId) => void save({ leadId })}
          />
        </dd>
        <dt>Start</dt>
        <dd>
          <Day
            label="Start date"
            value={project.startDate}
            onChange={(startDate) => void save({ startDate })}
          />
        </dd>
        <dt>Target</dt>
        <dd>
          <Day
            label="Target date"
            value={project.targetDate}
            onChange={(targetDate) => void save({ targetDate })}
          />
        </dd>
        <dt>Teams</dt>
        <dd>
          <Popover
            label="Teams"
            trigger={
              <Button size="sm" variant="ghost">
                <span className="fg-selm-value">{teams.map((t) => t.name).join(", ")}</span>
              </Button>
            }
          >
            <div className="tk-people">
              {catalog.teams.map((t) => {
                const on = project.teamIds.includes(t.id);
                return (
                  <Checkbox
                    key={t.id}
                    label={t.name}
                    checked={on}
                    // A project keeps one team at least.
                    disabled={on && project.teamIds.length === 1}
                    onChange={() =>
                      void save({
                        teamIds: on
                          ? project.teamIds.filter((id) => id !== t.id)
                          : [...project.teamIds, t.id],
                      })
                    }
                  />
                );
              })}
            </div>
          </Popover>
        </dd>
        <dt>Goal</dt>
        <dd>
          <OptionPicker
            label="Goal"
            value={goals.find((g) => project.initiativeIds.includes(g.id))?.id ?? null}
            onChange={(id) =>
              id === "new" ? setNaming(true) : void save({ initiativeIds: id ? [id] : [] })
            }
            options={[
              { value: null, label: "No goal" },
              ...goals.map((g) => ({ value: g.id, label: g.name })),
              {
                value: "new",
                label: "New goal",
                glyph: <Icon icon={PlusIcon} size={12} variant="mono" />,
              },
            ]}
          />
        </dd>
      </dl>
      {naming ? (
        <NameIt
          title="New goal"
          placeholder="What the company wants to reach"
          onClose={() => setNaming(false)}
          onSave={async (name) => {
            const goal = await create({ name, status: "active" });
            await save({ initiativeIds: [goal.id] });
          }}
        />
      ) : null}
    </aside>
  );
}
