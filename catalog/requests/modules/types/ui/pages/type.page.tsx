// The editor of a request type: who approves, the form, what follows. "Try it" shows at once who
// a given request would go to; nothing changes for the others until it is published.
import { page, z } from "@stackforge/sdk";
import { navigate, useAction, useLocation, type PageProps } from "@stackforge/sdk/pages";
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { Field, Input } from "@stackforge/ui/form";
import { SelectMenu } from "@stackforge/ui/overlays";
import { MoneyInput, PersonPicker } from "@stackforge/ui/pickers";
import { Pills } from "@stackforge/ui/trame-marks";
import { useMemo, useState } from "react";

import { flowOf } from "../../../../shared/flow/flow.ts";
import { People, useApp, type TypeView } from "../../../../shared/ui/app.tsx";
import { Flow } from "../../../../shared/ui/flow-view.tsx";
import { FormFields } from "../../../../shared/ui/form-fields.tsx";
import { Crumbs, Frame } from "../../../../shared/ui/frame.tsx";
import { useKept } from "../../../../shared/ui/kept.ts";
import { say, sayError } from "../../../../shared/ui/notices.ts";
import { Waiting } from "../../../../shared/ui/waiting.tsx";
import type { saveType } from "../../actions/save-type.action.ts";
import type { findApprovers } from "../../queries/find-approvers.query.ts";
import type { getSetup } from "../../queries/get-setup.query.ts";
import type { PersonValue } from "../../services/directory-book.service.ts";
import { AfterEditor } from "../after-editor.tsx";
import { FormEditor } from "../form-editor.tsx";
import { peopleOptions } from "../people-options.ts";
import { RulesEditor } from "../rules-editor.tsx";

const PARTS = ["approval", "form", "after"] as const;
type Part = (typeof PARTS)[number];
const usePart = (): Part => {
  const asked = useLocation().search.get("part");
  return PARTS.find((p) => p === asked) ?? "approval";
};

type Draft = Pick<TypeView, "name" | "line" | "ownerId" | "fields" | "rules" | "after">;
const draftOf = ({ name, line, ownerId, fields, rules, after }: TypeView): Draft => ({
  name,
  line,
  ownerId,
  fields,
  rules,
  after,
});

const nothing = () => {};

/** A request nobody sent, to see where it would go. */
function TryIt({ type, draft, people }: { type: TypeView; draft: Draft; people: PersonValue[] }) {
  const { me } = useApp();
  const [who, setWho] = useState(me);
  const [amount, setAmount] = useState<number | null>(6000);
  const [days, setDays] = useState("12");
  const asked = useKept<typeof findApprovers>("types.approvers", {
    type: type.id,
    person: who,
  }).data;
  const money = draft.fields.some((f) => f.kind === "money");
  const period = draft.fields.some((f) => f.kind === "period");
  const facts = { amount: money ? amount : null, days: period ? Number(days) : null };
  return (
    <>
      <h3>Try it</h3>
      <div className="rq-try">
        <PersonPicker
          label="Asked by"
          people={peopleOptions(people)}
          me={me}
          value={who}
          onChange={(id) => id && setWho(id)}
        />
        {money ? (
          <MoneyInput
            label="Amount"
            locale="en-US"
            currencies={["EUR"]}
            value={{ amount, currency: "EUR" }}
            onChange={(m) => setAmount(m.amount)}
          />
        ) : null}
        {period ? (
          <SelectMenu
            label="Days"
            value={days}
            onChange={(d) => setDays(d ?? days)}
            options={["1", "3", "6", "12", "20"].map((d) => ({
              value: d,
              label: d === "1" ? "1 day" : `${d} days`,
            }))}
          />
        ) : null}
      </div>
      {asked ? (
        <People of={[...people, ...asked.people]}>
          <Flow
            steps={flowOf(draft.rules, draft.after, facts, asked.approvers)}
            after={draft.after}
          />
        </People>
      ) : null}
    </>
  );
}

function About(props: {
  draft: Draft;
  people: PersonValue[];
  edit: (part: Partial<Draft>) => void;
}) {
  const { draft, people, edit } = props;
  return (
    <div className="rq-stack">
      <Field label="Name">
        {(control) => (
          <Input
            {...control}
            maxLength={60}
            value={draft.name}
            onChange={(e) => edit({ name: e.currentTarget.value })}
          />
        )}
      </Field>
      <Field label="In a few words">
        {(control) => (
          <Input
            {...control}
            maxLength={120}
            value={draft.line}
            onChange={(e) => edit({ line: e.currentTarget.value })}
          />
        )}
      </Field>
      <Field label="Looked after by" hint="Approves where a step says “Owner of the type”.">
        {() => (
          <PersonPicker
            label="Looked after by"
            noneLabel="Nobody in particular"
            people={peopleOptions(people)}
            value={draft.ownerId}
            onChange={(ownerId) => edit({ ownerId })}
          />
        )}
      </Field>
    </div>
  );
}

function Editor({ type }: { type: TypeView }) {
  const part = usePart();
  const save = useAction<typeof saveType>("types.save");
  const setup = useKept<typeof getSetup>("types.setup", {}).data;
  const people = setup?.people ?? [];
  const saved = useMemo(() => draftOf(type), [type]);
  const [changes, setChanges] = useState<Partial<Draft>>({});
  const draft = { ...saved, ...changes };
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const edit = (more: Partial<Draft>) => setChanges((c) => ({ ...c, ...more }));

  const publish = async () => {
    // Empty choices come from a comma still being written.
    const fields = draft.fields.map((f) => ({ ...f, options: f.options.filter((o) => o.trim()) }));
    try {
      await save.run({ id: type.id, ...draft, fields });
      setChanges({});
      say(`${draft.name} is updated.`);
    } catch (error) {
      sayError(error);
    }
  };
  return (
    <div className="rq-box">
      <div className="rq-req rq-edit">
        <div className="rq-main">
          <div className="rq-form">
            {part === "approval" ? (
              <RulesEditor
                fields={draft.fields}
                rules={draft.rules}
                change={(rules) => edit({ rules })}
              />
            ) : null}
            {part === "form" ? (
              <>
                <FormEditor fields={draft.fields} change={(fields) => edit({ fields })} />
                <About draft={draft} people={people} edit={edit} />
              </>
            ) : null}
            {part === "after" ? (
              <AfterEditor after={draft.after} change={(after) => edit({ after })} />
            ) : null}
          </div>
          {dirty ? (
            <div className="fg-decide rq-decide">
              <span className="fg-grow rq-turn">
                <b>Not published</b>
                <span className="fg-faint">Requests already sent keep their steps</span>
              </span>
              <Button size="sm" variant="ghost" onClick={() => setChanges({})}>
                Undo changes
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={save.pending}
                onClick={() => void publish()}
              >
                Publish
              </Button>
            </div>
          ) : null}
        </div>
        <aside className="rq-side" aria-label={part === "form" ? "Preview" : "Try it"}>
          {part === "form" ? (
            <>
              <h3>Preview</h3>
              <div className="rq-preview" inert>
                <FormFields fields={draft.fields} values={{}} change={nothing} />
              </div>
            </>
          ) : (
            <TryIt type={type} draft={draft} people={people} />
          )}
        </aside>
      </div>
    </div>
  );
}

function Body({ id }: { id: string }) {
  const { types, me } = useApp();
  const type = types.find((t) => t.id === id);
  if (!me) return <Waiting error={undefined} />;
  if (!type)
    return (
      <EmptyView
        scene="lost"
        title="This request type does not exist"
        text="The link may be wrong."
        action={<Button onClick={() => navigate("/types")}>See the types</Button>}
      />
    );
  return <Editor key={id} type={type} />;
}

const Name = ({ id }: { id: string }) => useApp().types.find((t) => t.id === id)?.name ?? "";

function TypePage({ params: { id } }: PageProps<{ id: string }>) {
  const part = usePart();
  return (
    <Frame
      place="types"
      title={
        <>
          <Crumbs to="/types" parent="Request types">
            <Name id={id} />
          </Crumbs>
          <Pills<Part>
            label="Part"
            value={part}
            onChange={(p) => navigate(`/types/${id}?part=${p}`, { replace: true })}
            options={[
              { value: "approval", label: "Approval" },
              { value: "form", label: "Form" },
              { value: "after", label: "After" },
            ]}
          />
        </>
      }
    >
      <Body id={id} />
    </Frame>
  );
}

export const typePage = page(
  {
    name: "type",
    path: "/types/:id",
    title: "Request type",
    access: "admin",
    params: z.object({ id: z.string() }),
  },
  TypePage,
);
