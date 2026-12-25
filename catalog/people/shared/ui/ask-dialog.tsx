// Ask for time off: the days on the left, what they change on the right.
import { ArrowRight01Icon } from "@forgeron/icons";
import { Alert } from "@stackforge/ui/alert";
import { Button } from "@stackforge/ui/button";
import { Calendar } from "@stackforge/ui/calendar";
import { Dialog } from "@stackforge/ui/dialog";
import { FileInput } from "@stackforge/ui/file-input";
import { Checkbox, Field, Input } from "@stackforge/ui/form";
import { Icon } from "@stackforge/ui/icon";
import { SelectMenu } from "@stackforge/ui/overlays";
import { useAction } from "@stackforge/sdk/pages";
import { useState } from "react";

import type {
  addCertificate,
  ask,
  calendar,
  KindValue,
  ofPerson,
  tellSick,
} from "../../modules/timeoff/index.ts";
import { daysBetween, gap, holidayOn, workedDays } from "../days.ts";
import { about, FILES, MAX, send } from "./files.ts";
import { Face } from "./parts.tsx";
import { awayBetween, shortDay } from "./presence.ts";
import { useApp, useData } from "./store.tsx";
import { count, day, first, KIND, span } from "./words.ts";

export interface Wish {
  from: string | null;
  to: string | null;
  /** HR books it for someone else. */
  personId?: string;
}

export function AskDialog({ wish }: { wish: Wish }) {
  const app = useApp();
  const who = app.people.get(wish.personId ?? "") ?? app.me;
  const self = who?.id === app.me?.id;
  const theirs = useData<typeof ofPerson>(
    "timeoff.of",
    self || !who ? {} : { personId: who.id },
  ).data;
  const [kind, setKind] = useState<KindValue>("paid");
  const [from, setFrom] = useState(wish.from);
  const [to, setTo] = useState(wish.to);
  const [half, setHalf] = useState(false);
  const [note, setNote] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const asking = useAction<typeof ask>("timeoff.ask");
  const telling = useAction<typeof tellSick>("timeoff.tellSick");
  const attach = useAction<typeof addCertificate>("timeoff.addCertificate");
  const last = to ?? from;
  const near = useData<typeof calendar>("timeoff.calendar", {
    from: from ?? app.today,
    to: from && last && gap(from, last) <= 100 ? last : (from ?? app.today),
  }).data;
  if (!who || !theirs) return null;

  const region = theirs.rules.region;
  const one = from !== null && from === last;
  const worked = from && last ? workedDays(from, last, region).length : 0;
  const cost = half && one ? worked / 2 : worked;
  const counter = kind === "paid" || kind === "rtt" ? theirs.left?.[kind] : undefined;
  const after = counter === undefined ? 0 : Math.round((counter - cost) * 100) / 100;
  const decides =
    theirs.rules.decide === "manager" && who.managerId ? app.people.get(who.managerId) : undefined;
  const boss = decides ? first(decides.name) : "HR";
  const team = app.list.filter((p) => p.teamId === who.teamId && p.id !== who.id);
  const mates = who.teamId === null ? [] : team;
  const away = from && last && near ? awayBetween(mates, near.leaves, from, last) : [];
  const minimum = app.teams.find((t) => t.id === who.teamId)?.minimum;
  const low =
    from && last && near && minimum && kind !== "home"
      ? shortDay(mates, near.leaves, minimum, from, last, region)
      : undefined;
  const clash =
    from && last
      ? theirs.leaves.find((l) => l.state !== "declined" && l.from <= last && l.to >= from)
      : undefined;
  const skipped =
    from && last
      ? daysBetween(from, last).flatMap((d) => {
          const weekend = [0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay());
          return weekend ? [] : (holidayOn(d, region) ?? []);
        })
      : [];
  const kinds: KindValue[] = ["paid", "rtt", "sick", "family", "unpaid", "home"];
  if (who.contract === "apprenticeship") kinds.push("school");

  const shut = () => app.ask(null);
  const pick = (d: string) => {
    if (!from || to) {
      setFrom(d);
      setTo(null);
    } else if (d < from) setFrom(d);
    else setTo(d);
  };
  const submit = async () => {
    const days = {
      from: from!,
      to: last!,
      half: half && one,
      ...(self ? {} : { personId: who.id }),
    };
    setSending(true);
    try {
      if (kind === "sick") {
        const { id } = await telling.run(days);
        const file = files[0];
        if (file) await send(file, await attach.run({ id, ...about(file) }));
        app.say(
          self ? "HR is told" : "Sick leave booked",
          self ? "Get well soon. Your manager only sees that you are away." : who.name,
        );
      } else {
        await asking.run({ ...days, kind, note: note.trim() || null });
        app.say(
          self ? `Sent to ${boss}` : "Booked",
          `${count(cost, "day")}, ${span(days.from, days.to, app.today)}`,
        );
      }
      shut();
    } catch (error) {
      app.refused(error);
      setSending(false);
    }
  };

  return (
    <Dialog
      title={self ? "Ask for time off" : `Time off for ${who.name}`}
      className="pp-ask"
      onClose={shut}
      footer={
        <>
          <Button variant="ghost" onClick={shut}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!cost || after < 0 || clash !== undefined || sending}
            onClick={() => void submit()}
          >
            {!self ? "Book" : kind === "sick" ? "Tell HR" : `Send to ${boss}`}
          </Button>
        </>
      }
    >
      <div className="pp-ask-in">
        <div>
          <Field label="Type">
            {() => (
              <SelectMenu
                label="Type"
                value={kind}
                onChange={(value) => setKind((value ?? "paid") as KindValue)}
                options={kinds.map((value) => ({
                  value,
                  label: KIND[value],
                  ...(theirs.left && (value === "paid" || value === "rtt")
                    ? { hint: `${theirs.left[value]} left` }
                    : {}),
                }))}
              />
            )}
          </Field>
          <Calendar
            label="Days"
            today={app.today}
            {...(kind === "sick" || !self ? {} : { min: app.today })}
            defaultMonth={(from ?? app.today).slice(0, 7)}
            {...(from ? { value: from } : {})}
            range={{ from, to: last }}
            onChange={pick}
          />
        </div>
        <div className="pp-ask-r">
          {!from || !last ? (
            <p className="pp-quiet">Pick the first day, then the last one.</p>
          ) : (
            <>
              <div className="pp-sum">
                <b>{count(cost, "day")}</b>
                <span>{span(from, last, app.today)}</span>
              </div>
              {one ? (
                <Checkbox
                  label="Half a day"
                  checked={half}
                  onChange={(event) => setHalf(event.target.checked)}
                />
              ) : null}
              {counter === undefined ? null : (
                <p className="pp-after">
                  <span>{KIND[kind]}</span>
                  <span className="pp-num">
                    {counter}
                    <Icon icon={ArrowRight01Icon} size={12} variant="mono" />
                    <b className={after < 0 ? "pp-late" : ""}>{after}</b>
                  </span>
                </p>
              )}
              {skipped.length > 0 ? (
                <p className="fg-muted">
                  {skipped.join(" and ")} {skipped.length > 1 ? "are" : "is"} not counted.
                </p>
              ) : null}
              {clash ? (
                <Alert
                  tone="danger"
                  title={`Already off ${span(clash.from, clash.to, app.today)}.`}
                />
              ) : after < 0 ? (
                <Alert tone="danger" title={`${count(-after, "day")} too many for this counter.`} />
              ) : low ? (
                <Alert
                  tone="warning"
                  title={`${app.team(who.teamId)} would be ${low.here} on ${day(low.day, app.today)}, under its minimum of ${minimum}.`}
                />
              ) : null}
              {kind === "sick" ? (
                <FileInput
                  label="Certificate"
                  hint="Only HR can open it. Drop it here, or"
                  accept={FILES}
                  maxSize={MAX}
                  value={files}
                  onChange={setFiles}
                />
              ) : (
                <>
                  {away.length > 0 ? (
                    <div className="pp-with">
                      <span className="fg-muted">Also away</span>
                      {away.slice(0, 4).map((mate) => (
                        <span className="fg-mline" key={mate.id}>
                          <Face id={mate.id} />
                          {mate.name}
                        </span>
                      ))}
                      {away.length > 4 ? (
                        <span className="fg-muted">and {away.length - 4} more</span>
                      ) : null}
                    </div>
                  ) : mates.length > 0 ? (
                    <p className="fg-muted">Nobody else is away in {app.team(who.teamId)}.</p>
                  ) : null}
                  {self ? (
                    <Input
                      aria-label={`A word for ${boss}`}
                      placeholder={`A word for ${boss}`}
                      maxLength={500}
                      value={note}
                      onChange={(event) => setNote(event.target.value)}
                    />
                  ) : null}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}
