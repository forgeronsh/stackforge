// The form that files an issue, from any page: the C key or the New issue button.
import { Button } from "@stackforge/ui/button";
import { Switch } from "@stackforge/ui/controls";
import { Dialog } from "@stackforge/ui/dialog";
import { Input, Textarea } from "@stackforge/ui/form";
import { PriorityGlyph, StatusGlyph, type PriorityLevel } from "@stackforge/ui/glyphs";
import { LabelPicker, OptionPicker, PersonPicker, PriorityPicker } from "@stackforge/ui/pickers";
import { navigate, useAction } from "@stackforge/sdk/pages";
import { useContext, useState } from "react";

import type { createIssue } from "../../modules/issues/actions/create-issue.action.ts";
import { CatalogContext } from "./catalog.ts";
import { glyphOf } from "./model.ts";
import { PeopleContext } from "./people.tsx";

export function NewIssue(props: { teamId?: string | undefined; onClose: () => void }) {
  const catalog = useContext(CatalogContext);
  const people = useContext(PeopleContext);
  const create = useAction<typeof createIssue>("issues.create");
  const [chosenTeam, setTeam] = useState(props.teamId ?? "");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [statusId, setStatus] = useState<string | null>(null);
  const [priority, setPriority] = useState<PriorityLevel>(0);
  const [assigneeId, setAssignee] = useState<string | null>(null);
  const [labelIds, setLabels] = useState<string[]>([]);
  const [projectId, setProject] = useState<string | null>(null);
  const [again, setAgain] = useState(false);
  const [filed, setFiled] = useState<string | null>(null);

  const team = catalog.teams.find((t) => t.id === chosenTeam) ?? catalog.teams[0];
  const statuses = catalog.statuses.filter(
    (s) => s.teamId === team?.id && !["triage", "duplicate"].includes(s.family),
  );
  const status = statuses.find((s) => s.id === statusId);
  const labels = catalog.labels.filter((l) => l.teamId === null || l.teamId === team?.id);
  const projects = catalog.projects.filter((p) => team && p.teamIds.includes(team.id));

  const submit = async (event?: { preventDefault(): void }) => {
    event?.preventDefault();
    if (!team || !title.trim() || create.pending) return;
    const issue = await create
      .run({
        teamId: team.id,
        title,
        description,
        priority,
        assigneeId,
        labelIds: labelIds.filter((id) => labels.some((l) => l.id === id)),
        ...(status ? { statusId: status.id } : {}),
        ...(projectId && projects.some((p) => p.id === projectId) ? { projectId } : {}),
      })
      .catch(() => null);
    if (!issue) return;
    if (!again) {
      props.onClose();
      navigate(`/issues/${issue.key}`);
      return;
    }
    setFiled(issue.key);
    setTitle("");
    setDescription("");
  };

  return (
    <Dialog title="New issue" onClose={props.onClose} className="tk-new">
      {catalog.ready && !team ? (
        <p className="fg-muted">
          There is no team yet. An admin of Tasks creates the first one; issues are filed in a team.
        </p>
      ) : (
        <form
          className="tk-form"
          onSubmit={submit}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void submit(event);
          }}
        >
          <Input
            autoFocus
            aria-label="Title"
            placeholder="Issue title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
          <Textarea
            aria-label="Description"
            placeholder="Add a description…"
            rows={4}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
          <div className="tk-chips tk-chips-flat">
            <OptionPicker
              label="Team"
              value={team?.id ?? ""}
              onChange={(id) => {
                setTeam(id);
                setStatus(null);
              }}
              options={catalog.teams.map((t) => ({ value: t.id, label: t.name }))}
            />
            <OptionPicker<string | null>
              label="Status"
              placeholder="Default status"
              value={statusId}
              onChange={setStatus}
              options={statuses.map((s) => ({
                value: s.id,
                label: s.name,
                glyph: <StatusGlyph status={glyphOf(s.family, s.name)} size={12} />,
              }))}
              fallback={null}
            />
            <PriorityPicker value={priority} onChange={setPriority}>
              {priority === 0 ? "Priority" : <PriorityGlyph level={priority} size={12} />}
            </PriorityPicker>
            <PersonPicker
              people={people.list.map((p) => ({
                id: p.id,
                name: p.name,
                ...(p.avatar ? { src: p.avatar } : {}),
              }))}
              noneLabel="No assignee"
              value={assigneeId}
              onChange={setAssignee}
            />
            {labels.length > 0 ? (
              <LabelPicker
                labels={labels.map((l) => ({ value: l.id, label: l.name, color: l.color }))}
                value={labelIds}
                onChange={setLabels}
              />
            ) : null}
            {projects.length > 0 ? (
              <OptionPicker<string | null>
                label="Project"
                placeholder="Project"
                value={projectId}
                onChange={setProject}
                options={[
                  { value: null, label: "No project" },
                  ...projects.map((p) => ({ value: p.id, label: p.name })),
                ]}
                fallback={null}
              />
            ) : null}
          </div>
          {create.error ? <p className="fg-ws-error">{create.error.message}</p> : null}
          <div className="tk-form-end">
            {filed ? <span className="fg-muted">{filed} created</span> : null}
            <Switch
              label="Create more"
              checked={again}
              onChange={(event) => setAgain(event.currentTarget.checked)}
            />
            <Button
              type="submit"
              variant="primary"
              kbd="⌘↵"
              disabled={create.pending || !title.trim()}
            >
              Create issue
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
