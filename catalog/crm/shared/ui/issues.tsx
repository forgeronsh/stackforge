// The issues of Tasks filed from a record, and the dialog that files one. None of it shows in an
// Organization without Tasks.
import { useLauncher } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { OptionPicker } from "@stackforge/ui/pickers";
import { useState } from "react";

import type { listIssues } from "../../modules/records/index.ts";
import { useCached, type Target } from "./api.ts";
import { useCrm } from "./store.tsx";

const LAST_TEAM = "crm.tasks-team";

/** What Tasks says about a record; nothing until it answers. */
export function useIssues(on: Target) {
  const { data, stale } = useCached<typeof listIssues>("records.issues", { on });
  return stale || !data ? { teams: [], issues: [] } : data;
}
type Teams = ReturnType<typeof useIssues>["teams"];

export function IssuesOf({ on }: { on: Target }) {
  const { issues } = useIssues(on);
  const tasks = useLauncher()?.apps.find((app) => app.id === "tasks")?.url;
  if (!issues.length) return null;
  return (
    <section className="c-sec">
      <h3>Issues in Tasks</h3>
      {issues.map(({ id, key, title, status, closed }) => {
        const line = (
          <>
            <span className="fg-faint">{key}</span>
            <b className={closed ? "fg-faint" : undefined}>{title}</b>
            {status ? <span className="fg-faint">{status}</span> : null}
          </>
        );
        return tasks ? (
          <a key={id} className="c-dealline" href={new URL(`/issues/${key}`, tasks).href}>
            {line}
          </a>
        ) : (
          <div key={id} className="c-dealline c-dealline-still">
            {line}
          </div>
        );
      })}
    </section>
  );
}

export function NewIssue(props: { on: Target; teams: Teams; onClose: () => void }) {
  const { act, say } = useCrm();
  const { on, teams, onClose } = props;
  const [team, setTeam] = useState(() => {
    const last = localStorage.getItem(LAST_TEAM);
    return (teams.find((t) => t.key === last) ?? teams[0]!).key;
  });
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const ready = title.trim() !== "" && !busy;
  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    const made = await act("records.createIssue", { on, team, title, text });
    setBusy(false);
    if (!made) return;
    localStorage.setItem(LAST_TEAM, team);
    onClose();
    say(`${made.key} created in Tasks`);
  };
  return (
    <Dialog
      title="New issue in Tasks"
      className="c-new"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!ready} onClick={() => void submit()}>
            Create the issue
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
          aria-label="Title"
          placeholder="What should they do?"
          maxLength={200}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
        <textarea
          className="c-new-s"
          aria-label="Details"
          placeholder="Details, if they need some"
          rows={3}
          maxLength={10_000}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" hidden />
      </form>
      <div className="fg-bar c-new-p">
        <OptionPicker
          label="Team"
          value={team}
          onChange={setTeam}
          options={teams.map(({ key, name }) => ({ value: key, label: name }))}
        />
      </div>
    </Dialog>
  );
}
