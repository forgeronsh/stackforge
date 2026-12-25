// The parts of the settings of a team: a line, a switch, its members, its names, its deadlines.
import { UserGroupIcon } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { Switch } from "@stackforge/ui/controls";
import { Dialog } from "@stackforge/ui/dialog";
import { Checkbox, Input } from "@stackforge/ui/form";
import { PriorityGlyph, StatusGlyph } from "@stackforge/ui/glyphs";
import { Icon } from "@stackforge/ui/icon";
import { OptionPicker } from "@stackforge/ui/pickers";
import { Popover } from "@stackforge/ui/popover";
import { useAction, type InputOf } from "@stackforge/sdk/pages";
import { useContext, useState, type CSSProperties, type ReactNode } from "react";
import { CatalogContext, type Catalog, type TeamInfo } from "./catalog.ts";
import { level } from "./issues.tsx";
import { glyphOf, PRIORITIES } from "./model.ts";
import { PeopleContext, Who } from "./people.tsx";
import { useTools } from "./use-tools.ts";
import type {
  addLabel,
  addStatus,
  editLabel,
  editStatus,
  joinTeam,
  leaveTeam,
  updateTeam,
} from "../../modules/teams/index.ts";

type Family = InputOf<typeof addStatus>["family"];
export type Change = Omit<InputOf<typeof updateTeam>, "teamId">;

/** The kinds of statuses a team adds to, with the colour a new one starts with. */
const FAMILIES: { value: Family; label: string; color: string }[] = [
  { value: "backlog", label: "Backlog", color: "#95a2b3" },
  { value: "unstarted", label: "To do", color: "#e2e2e2" },
  { value: "started", label: "In progress", color: "#f2c94c" },
  { value: "completed", label: "Done", color: "#5e6ad2" },
  { value: "canceled", label: "Canceled", color: "#95a2b3" },
];
const COLORS = [
  { value: "#95a2b3", label: "Grey" },
  { value: "#5e6ad2", label: "Violet" },
  { value: "#26b5ce", label: "Blue" },
  { value: "#4cb782", label: "Green" },
  { value: "#f2c94c", label: "Yellow" },
  { value: "#e2701c", label: "Orange" },
  { value: "#eb5757", label: "Red" },
];
export const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export const swatch = (color: string) => (
  <i className="tk-swatch" style={{ "--c": color } as CSSProperties} />
);

export function Line(props: { name: string; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="fg-ap-set">
      <div>
        <b>{props.name}</b>
        {props.hint ? <small>{props.hint}</small> : null}
      </div>
      {props.children}
    </div>
  );
}

/** A setting that is on or off: it moves at once, and back if the server refuses. */
export function Toggle(props: {
  label: string;
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => Promise<boolean>;
}) {
  const [wanted, setWanted] = useState<boolean | null>(null);
  return (
    <Switch
      aria-label={props.label}
      checked={wanted ?? props.on}
      disabled={props.disabled}
      onCheckedChange={(on: boolean) => {
        setWanted(on);
        void props.onChange(on).then((done) => {
          if (!done) setWanted(null);
        });
      }}
    />
  );
}

/** A text saved when the person leaves it. */
export function Saved(props: {
  label: string;
  value: string;
  max: number;
  className: string;
  clean?: (text: string) => string;
  onSave: (value: string) => Promise<boolean>;
}) {
  const [text, setText] = useState(props.value);
  return (
    <Input
      className={props.className}
      aria-label={props.label}
      maxLength={props.max}
      value={text}
      onChange={(event) => setText(props.clean?.(event.target.value) ?? event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
      }}
      onBlur={() => {
        const next = text.trim();
        if (!next) return setText(props.value);
        if (next === props.value) return;
        void props.onSave(next).then((done) => {
          if (!done) setText(props.value);
        });
      }}
    />
  );
}

/** Everyone, those of the team ticked. */
export function Members({ team }: { team: TeamInfo }) {
  const people = useContext(PeopleContext);
  const { fail } = useTools();
  const join = useAction<typeof joinTeam>("teams.join").run;
  const leave = useAction<typeof leaveTeam>("teams.leave").run;
  const [words, setWords] = useState("");
  const [drawn, setDrawn] = useState<Record<string, boolean>>({});
  const found = people.list.filter((p) => p.name.toLowerCase().includes(words.toLowerCase()));
  const toggle = (personId: string, on: boolean) => {
    setDrawn((all) => ({ ...all, [personId]: on }));
    (on ? join : leave)({ teamId: team.id, personId }).catch((error: unknown) => {
      setDrawn((all) => ({ ...all, [personId]: !on }));
      fail(error);
    });
  };
  return (
    <Popover
      label="Members of the team"
      align="end"
      width={280}
      trigger={
        <Button size="sm">
          <Icon icon={UserGroupIcon} size={12} variant="mono" />
          Choose
        </Button>
      }
    >
      <div className="tk-people">
        <Input
          aria-label="Find someone"
          placeholder="Find someone"
          value={words}
          onChange={(event) => setWords(event.target.value)}
        />
        {found.map((p) => (
          <Checkbox
            key={p.id}
            label={
              <span className="fg-mline">
                <Who id={p.id} size={16} />
                {p.name}
              </span>
            }
            checked={drawn[p.id] ?? team.memberIds.includes(p.id)}
            onChange={(event) => toggle(p.id, event.currentTarget.checked)}
          />
        ))}
      </div>
    </Popover>
  );
}

export type Named =
  | { what: "status"; item?: Catalog["statuses"][number] }
  | { what: "label"; item?: Catalog["labels"][number] };

/** The window that names a status or a label: a new one, or one that exists. */
export function Naming(props: { team: TeamInfo; named: Named; onClose: () => void }) {
  const { named, onClose, team } = props;
  const { item, what } = named;
  const tools = useTools();
  const newStatus = useAction<typeof addStatus>("teams.addStatus");
  const newLabel = useAction<typeof addLabel>("teams.addLabel");
  const status = useAction<typeof editStatus>("teams.editStatus");
  const label = useAction<typeof editLabel>("teams.editLabel");
  const [name, setName] = useState(item?.name ?? "");
  const [family, setFamily] = useState<Family>("started");
  const [color, setColor] = useState(item?.color ?? COLORS[0]!.value);
  const used = what === "status" ? (item ? status : newStatus) : item ? label : newLabel;
  const ready = name.trim() !== "" && !used.pending;
  const send = async () => {
    if (!ready) return;
    const fields = { name: name.trim(), color };
    const kind = FAMILIES.find((f) => f.value === family)!;
    const done = await (
      what === "status"
        ? item
          ? status.run({ statusId: item.id, name: fields.name })
          : newStatus.run({ teamId: team.id, name: fields.name, family, color: kind.color })
        : item
          ? label.run({ labelId: item.id, ...fields })
          : newLabel.run({ teamId: team.id, ...fields })
    ).catch(() => null); // Said in the window.
    if (done) onClose();
  };
  const remove = (labelId: string) => {
    label
      .run({ labelId, archived: true })
      .then(() => {
        onClose();
        tools.say(`Label ${item?.name} removed`, () => {
          label.run({ labelId, archived: false }).catch(tools.fail);
        });
      })
      .catch(() => {}); // Said in the window.
  };
  return (
    <Dialog
      title={item ? item.name : what === "status" ? "New status" : "New label"}
      onClose={onClose}
      footer={
        <>
          {what === "label" && item ? (
            <Button className="tk-first" variant="ghost" onClick={() => remove(item.id)}>
              Remove
            </Button>
          ) : null}
          <Button variant="primary" disabled={!ready} onClick={() => void send()}>
            {item ? "Save" : "Add"}
          </Button>
        </>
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
          placeholder={what === "status" ? "Waiting for a part" : "Name of the label"}
          maxLength={40}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        {what === "label" ? (
          <div className="tk-line">
            <span>Colour</span>
            <OptionPicker
              label="Colour"
              value={color}
              onChange={setColor}
              options={[
                ...COLORS,
                ...(COLORS.some((c) => c.value === color) ? [] : [{ value: color, label: color }]),
              ].map((c) => ({ ...c, glyph: swatch(c.value) }))}
            />
          </div>
        ) : item ? null : (
          <div className="tk-line">
            <span>Counts as</span>
            <OptionPicker
              label="Counts as"
              value={family}
              onChange={setFamily}
              options={FAMILIES.map((f) => ({
                value: f.value,
                label: f.label,
                glyph: <StatusGlyph status={glyphOf(f.value)} size={12} />,
              }))}
            />
          </div>
        )}
        <button type="submit" hidden />
        {used.error ? <p className="fg-ws-error">{used.error.message}</p> : null}
      </form>
    </Dialog>
  );
}

/** The delays offered to solve an issue; a rule set otherwise (by Claude, by the API) is kept. */
const DELAYS = [
  { hours: 4, businessDays: null, label: "4 hours" },
  { hours: 24, businessDays: null, label: "24 hours" },
  { hours: null, businessDays: 2, label: "2 working days" },
  { hours: null, businessDays: 5, label: "5 working days" },
  { hours: 168, businessDays: null, label: "7 days" },
  { hours: 720, businessDays: null, label: "30 days" },
];
type Rule = TeamInfo["settings"]["sla"]["rules"][number];
const delayKey = (rule: Pick<Rule, "hours" | "businessDays">) =>
  rule.hours === null ? `d${rule.businessDays}` : `h${rule.hours}`;
const delayName = ({ hours, businessDays }: Pick<Rule, "hours" | "businessDays">) =>
  DELAYS.find((d) => d.hours === hours && d.businessDays === businessDays)?.label ??
  (hours === null ? `${businessDays} working days` : `${hours} hours`);

export function Delays(props: {
  team: TeamInfo;
  disabled: boolean;
  save: (change: Change) => Promise<boolean>;
}) {
  const { disabled, save, team } = props;
  const catalog = useContext(CatalogContext);
  const { enabled, rules } = team.settings.sla;
  const plain = (priority: number) =>
    rules.find((r) => r.priority === priority && r.labelId === null);
  const set = (priority: number, key: string) => {
    const others = rules.filter((r) => r !== plain(priority));
    const delay = DELAYS.find((d) => delayKey(d) === key);
    const rule = delay && {
      priority,
      labelId: null,
      hours: delay.hours,
      businessDays: delay.businessDays,
    };
    void save({ settings: { sla: { rules: [...others, ...(rule ? [rule] : [])] } } });
  };
  return (
    <section>
      <h2 className="fg-ap-sec-h">Time to solve</h2>
      <Line name="Count the time" hint="An issue shows the time left, and warns before it is late.">
        <Toggle
          label="Count the time"
          on={enabled}
          disabled={disabled}
          onChange={(on) => save({ settings: { sla: { enabled: on } } })}
        />
      </Line>
      {enabled
        ? [1, 2, 3, 4].map((priority) => {
            const rule = plain(priority);
            const options = [
              { value: "none", label: "No limit" },
              ...DELAYS.map((d) => ({ value: delayKey(d), label: d.label })),
            ];
            const value = rule ? delayKey(rule) : "none";
            if (rule && !options.some((o) => o.value === value))
              options.push({ value, label: delayName(rule) });
            return (
              <div className="fg-ap-set" key={priority}>
                <div>
                  <span className="fg-mline">
                    <PriorityGlyph level={level(priority)} size={12} />
                    {PRIORITIES[priority]}
                  </span>
                </div>
                {disabled ? (
                  <span>{rule ? delayName(rule) : "No limit"}</span>
                ) : (
                  <OptionPicker
                    label={`Time to solve, ${PRIORITIES[priority]}`}
                    value={value}
                    onChange={(key) => set(priority, key)}
                    options={options}
                  />
                )}
              </div>
            );
          })
        : null}
      {enabled
        ? rules
            .filter((r) => r.labelId !== null)
            .map((r) => (
              <Line
                key={`${r.priority} ${r.labelId}`}
                name={`${PRIORITIES[r.priority]}, ${catalog.labels.find((l) => l.id === r.labelId)?.name ?? "removed label"}`}
              >
                <span className="fg-ap-none">{delayName(r)}</span>
              </Line>
            ))
        : null}
    </section>
  );
}
