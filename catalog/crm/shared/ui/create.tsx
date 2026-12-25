// One dialog creates everything: a name, and under it what the CRM can already know.
import { Calendar01Icon } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { MoneyInput, OptionPicker } from "@stackforge/ui/pickers";
import { useState } from "react";

import { COMPANY_TYPES } from "../domain/choices.ts";
import type { Company } from "./api.ts";
import { CompanyPick, type NamedCompany } from "./company-pick.tsx";
import { DayPick, OwnerPick, StagePick } from "./fields.tsx";
import { TypeDot } from "./parts.tsx";
import { BASE, go, useCrm, type Creating } from "./store.tsx";

const WORDS: Record<Creating["kind"], [title: string, hint: string, button: string]> = {
  deal: ["New deal", "Lyon depot 2027", "Create the deal"],
  company: ["New company", "Name of the company", "Create the company"],
  person: ["New person", "First and last name", "Create the person"],
  list: ["New list", "Renewals, partners, an event", "Create the list"],
};

export function Create({ what }: { what: Creating }) {
  const { act, say, setup, setCreating } = useCrm();
  const { kind } = what;
  const { currency } = setup.settings;
  const given = "company" in what ? (what.company ?? null) : null;
  const [name, setName] = useState("");
  const [sub, setSub] = useState("");
  const [company, setCompany] = useState<NamedCompany | null>(given);
  const [stageId, setStageId] = useState(
    (kind === "deal" ? what.stageId : undefined) ?? setup.stages[0]!.id,
  );
  const [value, setValue] = useState<number | null>(null);
  const [closeOn, setCloseOn] = useState<string | null>(null);
  const [ownerId, setOwnerId] = useState<string | null>(setup.me.id);
  const [type, setType] = useState<Company["type"]>("Prospect");
  const [busy, setBusy] = useState(false);
  const linked = kind === "deal" || kind === "person";
  const ready = name.trim() !== "" && (!linked || company !== null) && !busy;

  const make = async (): Promise<string | undefined> => {
    const title = name.trim();
    const extra = sub.trim() || null;
    if (kind === "company") {
      const input = { name: title, website: extra, type, ownerId };
      const made = await act("records.createCompany", input);
      return made && `${BASE.company}/${made.id}`;
    }
    if (kind === "list") {
      const made = await act("lists.save", { name: title });
      return made && `/lists/${made.id}`;
    }
    const companyId = company!.id;
    if (kind === "deal") {
      const input = { name: title, companyId, value: value ?? 0, stageId, closeOn, ownerId };
      const made = await act("records.createDeal", input);
      return made && `${BASE.deal}/${made.id}`;
    }
    const made = await act("records.createPerson", { name: title, companyId, email: extra });
    if (made && what.deal) {
      const personIds = [...what.deal.personIds, made.id];
      await act("records.editDeals", { ids: [what.deal.id], set: { personIds } });
      return `${BASE.deal}/${what.deal.id}`;
    }
    return made && `${BASE.person}/${made.id}`;
  };
  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    const to = await make();
    setBusy(false);
    if (to === undefined) return;
    setCreating(null);
    say(`${name.trim()} created`);
    go(to);
  };

  const [title, hint, button] = WORDS[kind];
  const subName = kind === "company" ? "Website" : kind === "person" ? "Email" : null;
  return (
    <Dialog
      title={title}
      className="c-new"
      onClose={() => setCreating(null)}
      footer={
        <>
          <Button onClick={() => setCreating(null)}>Cancel</Button>
          <Button variant="primary" disabled={!ready} onClick={() => void submit()}>
            {button}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <input
          className="c-new-t"
          autoFocus
          aria-label="Name"
          placeholder={hint}
          maxLength={kind === "list" ? 100 : 200}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        {subName ? (
          <input
            className="c-new-s"
            aria-label={subName}
            placeholder={subName}
            maxLength={200}
            value={sub}
            onChange={(event) => setSub(event.target.value)}
          />
        ) : null}
        {kind === "list" ? (
          <p className="fg-faint">
            A list follows companies through its own steps, apart from the deals.
          </p>
        ) : null}
        <button type="submit" hidden />
      </form>
      <div className="fg-bar c-new-p">
        {linked ? <CompanyPick value={company} onChange={setCompany} /> : null}
        {kind === "deal" ? (
          <>
            <MoneyInput
              label="Value"
              currencies={[currency]}
              value={{ amount: value, currency }}
              onChange={(money) => setValue(money.amount)}
            />
            <StagePick open value={stageId} onChange={setStageId} />
            <DayPick
              label="Expected close"
              icon={Calendar01Icon}
              none="Close"
              value={closeOn}
              onChange={setCloseOn}
            />
          </>
        ) : null}
        {kind === "company" ? (
          <OptionPicker
            label="Type"
            value={type}
            onChange={setType}
            options={COMPANY_TYPES.map((t) => ({
              value: t,
              label: t,
              glyph: <TypeDot type={t} />,
            }))}
          />
        ) : null}
        {kind === "deal" || kind === "company" ? (
          <OwnerPick value={ownerId} onChange={setOwnerId} />
        ) : null}
      </div>
    </Dialog>
  );
}
