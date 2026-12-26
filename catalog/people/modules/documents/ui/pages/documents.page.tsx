// The documents of the company with who read them, and one's own papers.
import { Doc01Icon, Download01Icon, Tick02Icon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { navigate, useLocation } from "@stackforge/sdk/pages";
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { IconButton } from "@stackforge/ui/identity";
import { Pills } from "@stackforge/ui/trame-marks";
import { useState } from "react";

import { openFile } from "../../../../shared/ui/files.ts";
import { Group, Ico, Row } from "../../../../shared/ui/parts.tsx";
import { Page } from "../../../../shared/ui/shell.tsx";
import { inPeople } from "../../../../shared/ui/in-people.tsx";
import { useApp, useData } from "../../../../shared/ui/store.tsx";
import { day } from "../../../../shared/ui/words.ts";
import type { listPapers } from "../../queries/list-papers.query.ts";
import { DocumentDialog } from "../document-dialog.tsx";
import { open, Reader, type Shown } from "../document-reader.tsx";

function Documents() {
  const app = useApp();
  const { search } = useLocation();
  const [adding, setAdding] = useState(false);
  const mine = search.get("view") === "mine";
  const list = app.documents?.documents ?? [];
  const seen = mine ? undefined : list.find((d) => d.id === search.get("see"));
  const move = (step: 1 | -1) => {
    const next = list[list.indexOf(seen!) + step];
    if (next) open(next.id);
  };
  return (
    <Page
      title="Documents"
      views={
        app.me ? (
          <Pills
            label="Whose"
            value={mine ? "mine" : "all"}
            onChange={(view) => navigate(view === "mine" ? "/documents?view=mine" : "/documents")}
            options={[
              { value: "all", label: "Company" },
              { value: "mine", label: "Mine" },
            ]}
          />
        ) : undefined
      }
      actions={
        app.hr && !mine ? (
          <Button size="sm" variant="primary" onClick={() => setAdding(true)}>
            Add<span className="fg-ap-word">a document</span>
          </Button>
        ) : undefined
      }
    >
      <div className="fg-ap-fill fg-ap-main">
        {mine ? (
          <Papers />
        ) : list.length === 0 ? (
          <EmptyView
            scene="tray"
            title="No document yet"
            text="The rules of the company, the agreements and the guides show here."
          />
        ) : (
          <div className="fg-ap-scroll">
            <Group>
              {list.map((doc) => (
                <Row
                  key={doc.id}
                  open={seen?.id === doc.id}
                  lead={<Ico icon={Doc01Icon} />}
                  title={doc.name}
                  onClick={() => open(seen?.id === doc.id ? null : doc.id)}
                  end={
                    <>
                      <ReadMark of={doc} />
                      <span className="pp-w pp-date">{day(doc.publishedOn, app.today)}</span>
                    </>
                  }
                />
              ))}
            </Group>
          </div>
        )}
      </div>
      {seen ? <Reader key={seen.id} of={seen} onMove={move} /> : null}
      {adding ? (
        <DocumentDialog
          onClose={() => setAdding(false)}
          onDone={(id) => {
            setAdding(false);
            open(id);
          }}
        />
      ) : null}
    </Page>
  );
}

function ReadMark({ of }: { of: Shown }) {
  const { documents, me } = useApp();
  if (!of.must) return null;
  const readers = documents?.readers;
  if (of.missing && readers)
    return (
      <span className="pp-num">
        {readers - of.missing.length} of {readers} read
      </span>
    );
  if (me === null) return null;
  return of.read ? (
    <span className="fg-mline">
      <Ico icon={Tick02Icon} size={12} />
      Read
    </span>
  ) : (
    <b className="pp-ask1">To read</b>
  );
}

function Papers() {
  const app = useApp();
  const papers = useData<typeof listPapers>("documents.papers", {}).data;
  if (!papers) return null;
  if (papers.length === 0)
    return (
      <EmptyView
        scene="tray"
        title="No document yet"
        text="Your contract and your certificates land here. Only you and HR open them."
      />
    );
  return (
    <div className="fg-ap-scroll">
      <Group>
        {papers.map((paper) => (
          <Row
            key={paper.id}
            lead={<Ico icon={Doc01Icon} />}
            title={paper.name}
            end={
              <>
                <span>{day(paper.on, app.today)}</span>
                <IconButton
                  icon={Download01Icon}
                  size="sm"
                  label={`Open ${paper.name}`}
                  onClick={() => openFile("documents.openPaper", paper.id, app.refused)}
                />
              </>
            }
          />
        ))}
      </Group>
    </div>
  );
}

export const documentsPage = page(
  { name: "documents", path: "/documents", title: "Documents", access: "read" },
  inPeople(Documents),
);
