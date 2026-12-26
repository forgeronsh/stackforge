/**
 * A new Organization: its name and its address (`/orgs/new`), then what its creation does not ask
 * (`/orgs/<handle>/setup`): its icon, its first apps, its people, each one can skip. The step is
 * on the left; on the right, the Organization takes shape in a browser window. The script only
 * draws that preview: the forms work without it.
 */
import { Alert } from "@stackforge/ui/alert";
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import { Checkbox, Field, Input, Textarea } from "@stackforge/ui/form";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@stackforge/ui/input-group";
import { Logo } from "@stackforge/ui/logo";
import { Select } from "@stackforge/ui/select";
import type { ReactNode } from "react";

import { CONSOLE_CSS } from "./console-css.ts";
import { ARRIVAL_LAYOUT, CONSOLE_LAYOUT } from "./console-layout.ts";
import { Head } from "./console-shell.tsx";
import { Post, doc } from "./console-ui.tsx";
import type { Rendered } from "./sign-in-page.tsx";
import { Stamp, type StampName } from "./stamps.tsx";

/** The steps, in order, as the `step` of the address names them. */
export const SETUP_STEPS = ["icon", "apps", "people", "ready"] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

/** Forgeron's apps an Organization starts with; the ones not released yet are left out. */
export const STARTERS: readonly {
  id: string;
  name: string;
  summary: string;
  stamp: StampName;
}[] = [
  { id: "forgeron.tasks", name: "Tasks", summary: "Issues, cycles and projects", stamp: "tasks" },
  {
    id: "forgeron.knowledge",
    name: "Knowledge",
    summary: "Pages and wikis of the team",
    stamp: "knowledge",
  },
  {
    id: "forgeron.people",
    name: "People",
    summary: "Who is who, time off, org chart",
    stamp: "people",
  },
  {
    id: "forgeron.requests",
    name: "Requests",
    summary: "Requests and approvals",
    stamp: "requests",
  },
  {
    id: "forgeron.helpdesk",
    name: "Helpdesk",
    summary: "Customers' questions, answered in time",
    stamp: "helpdesk",
  },
];

/** One Organization as its setup shows it. */
export interface SetupView {
  handle: string;
  name: string;
  /** Whether it set an icon of its own. */
  icon: boolean;
  /** Where its members sign in: `https://<handle>.<domain>`. */
  signIn: string;
  /** Whether the account's own address is a member of it already. */
  joined: boolean;
  account: { name: string };
  /** The starters: `available` when released, `installed` when it has it. */
  apps: { id: string; available: boolean; installed: boolean }[];
  /** Its members, the account's own included, and the addresses invited and not yet in. */
  members: string[];
  invited: string[];
}

/** What the window on the right shows of the Organization. */
interface Shape {
  name: string;
  host: string;
  /** Its own icon, when it has one. */
  src?: string;
  first: string;
  apps: { id: string; name: string; stamp: StampName; hidden?: boolean }[];
  people: string[];
  invited: number;
}

/** Its icon, or its letters: both are there, so the script swaps them when a file is chosen. */
const Mark = ({ name, src, size }: { name: string; src?: string | undefined; size: number }) => (
  <span className="fc-org">
    <img
      alt=""
      width={size}
      height={size}
      data-org-img
      {...(src === undefined ? { hidden: true } : { src })}
    />
    <Avatar
      name={name}
      size={size}
      variant="ink"
      data-org-letters
      {...(src === undefined ? {} : { hidden: true })}
    />
  </span>
);

const Preview = ({ shape }: { shape: Shape }) => (
  <aside className="fc-right" aria-label="Preview">
    <div className="fc-win">
      <header>
        <span className="fc-tab">
          <Mark name={shape.name || "?"} src={shape.src} size={16} />
          <span data-org-name>{shape.name || "Your organization"}</span>
        </span>
      </header>
      <div className="fc-url" data-org-host>
        {shape.host}
      </div>
      <div className="fc-win-b">
        <h2>Hello, {shape.first}</h2>
        <div className="fc-win-apps">
          <span>
            <Stamp name="administration" size={36} />
            Admin
          </span>
          {shape.apps.map((a) => (
            <span key={a.id} data-app-tile={a.id} {...(a.hidden === true ? { hidden: true } : {})}>
              <Stamp name={a.stamp} size={36} />
              {a.name}
            </span>
          ))}
        </div>
        {shape.people.length < 2 ? null : (
          <span className="fc-cell">
            {shape.people.slice(0, 6).map((p) => (
              <Avatar key={p} name={p} size={24} />
            ))}
            {shape.invited === 0 ? null : <span className="fg-muted">{shape.invited} invited</span>}
          </span>
        )}
      </div>
    </div>
  </aside>
);

/** The step on the left, the Organization on the right. */
function duo(options: {
  title: string;
  nonce: string;
  icon?: string;
  error?: string | undefined;
  shape: Shape;
  children: ReactNode;
}): Rendered {
  const { title, nonce, icon, error, shape, children } = options;
  return {
    status: error === undefined ? 200 : 400,
    html: doc(
      <html lang="en">
        <Head
          title={`${title} · Forgeron Cloud`}
          nonce={nonce}
          css={CONSOLE_CSS + CONSOLE_LAYOUT + ARRIVAL_LAYOUT}
          {...(icon === undefined ? {} : { icon })}
        />
        <body>
          <main className="fc-duo">
            <div className="fc-left">
              <header>
                <a href="/" aria-label="Forgeron Cloud">
                  <Logo size={18} />
                </a>
              </header>
              {children}
            </div>
            <Preview shape={shape} />
          </main>
          <script nonce={nonce} type="module" dangerouslySetInnerHTML={{ __html: SCRIPT }} />
        </body>
      </html>,
    ),
  };
}

const Top = ({ title, text }: { title: string; text: string }) => (
  <div className="fc-form-h">
    <h1>{title}</h1>
    <p>{text}</p>
  </div>
);

const Wrong = ({ error }: { error: string | undefined }) =>
  error === undefined ? null : <Alert tone="danger">{error}</Alert>;

/** A new Organization: its name, and the address its members sign in at. */
export function newOrganizationPage(
  domain: string,
  nonce: string,
  options: { account: string; values?: { name: string; handle: string }; error?: string },
): Rendered {
  const { account, values = { name: "", handle: "" }, error } = options;
  return duo({
    title: "New organization",
    nonce,
    error,
    shape: {
      name: values.name,
      host: `${values.handle || "address"}.${domain}`,
      first: firstOf(account),
      apps: [],
      people: [],
      invited: 0,
    },
    children: (
      <form className="fc-form" method="post" action="/orgs/new" data-new={domain}>
        <Top title="Name your organization" text="Your company, or the team that will use it." />
        <Wrong error={error} />
        <Field label="Name">
          {(control) => (
            <Input
              {...control}
              name="name"
              maxLength={100}
              autoComplete="organization"
              placeholder="Studio Kern"
              defaultValue={values.name}
              required
              autoFocus
            />
          )}
        </Field>
        <Field label="Address" hint="Lowercase letters and digits. It cannot change later.">
          {(control) => (
            <InputGroup>
              <InputGroupInput
                {...control}
                name="handle"
                pattern="[a-z][a-z0-9]{0,38}"
                maxLength={39}
                autoCapitalize="none"
                spellCheck={false}
                placeholder="studiokern"
                defaultValue={values.handle}
                required
              />
              <InputGroupAddon align="inline-end">
                <span className="fg-input-group-text">.{domain}</span>
              </InputGroupAddon>
            </InputGroup>
          )}
        </Field>
        <Button type="submit" size="lg" variant="primary">
          Create the organization
        </Button>
        <p className="fg-muted">Hosted in Europe, with a backup every night.</p>
      </form>
    ),
  });
}

const firstOf = (name: string) => name.split(" ")[0] ?? name;

/** The foot of a step: skip it, where one is, go on. */
function Foot({ base, step, go = "Continue" }: { base: string; step: SetupStep; go?: string }) {
  const at = SETUP_STEPS.indexOf(step);
  return (
    <div className="fc-steps-foot">
      <Button href={`${base}/setup?step=${SETUP_STEPS[at + 1] ?? "ready"}`} variant="ghost">
        Skip
      </Button>
      <span className="fc-end fg-muted">{`${at + 1} of ${SETUP_STEPS.length - 1}`}</span>
      <Button type="submit" variant="primary">
        {go}
      </Button>
    </div>
  );
}

interface StepProps {
  view: SetupView;
  base: string;
  error: string | undefined;
}

const iconOf = (view: SetupView) => (view.icon ? `/orgs/${view.handle}/icon` : undefined);

const IconStep = ({ view, base, error }: StepProps) => (
  <form
    className="fc-form"
    method="post"
    action={`${base}/setup/icon`}
    encType="multipart/form-data"
  >
    <Top title="Add your icon" text="It shows in the browser tab, the Hub and your mail." />
    <Wrong error={error} />
    <div className="fc-iconrow">
      <Mark name={view.name} src={iconOf(view)} size={56} />
      {view.icon ? (
        <Button
          type="submit"
          size="sm"
          variant="ghost"
          formAction={`${base}/setup/icon/remove`}
          formEncType="application/x-www-form-urlencoded"
        >
          Remove
        </Button>
      ) : (
        <span className="fg-muted">Without one, we use your initials.</span>
      )}
    </div>
    <label data-slot="drop-zone" className="fg-dropzone" data-drop>
      <p className="fg-dropzone-title">Drop a square image</p>
      <p className="fg-dropzone-text">Or choose one: PNG, JPEG, WebP or SVG, 256 KB at most.</p>
      <input
        type="file"
        name="icon"
        className="fg-sr"
        accept="image/png,image/jpeg,image/webp,image/svg+xml"
        data-icon-input
      />
    </label>
    <Foot base={base} step="icon" />
  </form>
);

const offered = (view: SetupView) =>
  STARTERS.flatMap((s) => {
    const state = view.apps.find((a) => a.id === s.id);
    return state?.installed === true || state?.available === true
      ? [{ ...s, installed: state.installed }]
      : [];
  });

function AppsStep({ view, base, error }: StepProps) {
  const apps = offered(view);
  return (
    <form className="fc-form" method="post" action={`${base}/setup/apps`}>
      <Top title="Choose the first apps" text="Add or remove any of them later." />
      <Wrong error={error} />
      {apps.length === 0 ? (
        <p className="fg-muted">None is ready to install right now.</p>
      ) : (
        <div className="fc-picks" role="group" aria-label="Apps to start with">
          {apps.map((a) => (
            <label key={a.id} className="fc-pick">
              <Stamp name={a.stamp} size={28} />
              <span>
                <b>{a.name}</b>
                <span className="fg-muted">{a.installed ? "Installed" : a.summary}</span>
              </span>
              <Checkbox
                label=""
                aria-label={a.name}
                name="app"
                value={a.id}
                data-app-box
                defaultChecked
                {...(a.installed ? { disabled: true } : {})}
              />
            </label>
          ))}
        </div>
      )}
      <Foot base={base} step="apps" />
    </form>
  );
}

const PeopleStep = ({ view, base, error }: StepProps) => (
  <form className="fc-form" method="post" action={`${base}/setup/people`}>
    <Top title="Invite people" text="They receive a link, good for seven days." />
    <Wrong error={error} />
    <Field
      label="Email addresses"
      hint={
        view.invited.length === 0
          ? "One or many, with commas, spaces or new lines."
          : `Invited already: ${view.invited.join(", ")}.`
      }
    >
      {(control) => (
        <Textarea
          {...control}
          name="emails"
          rows={4}
          placeholder="name@company.com"
          autoCapitalize="none"
          spellCheck={false}
        />
      )}
    </Field>
    <Field label="They join as">
      {(control) => (
        <Select
          {...control}
          name="role"
          options={[
            { value: "member", label: "Member" },
            { value: "admin", label: "Admin" },
          ]}
        />
      )}
    </Field>
    <Foot base={base} step="people" go="Send invitations" />
  </form>
);

const ReadyStep = ({ view, base }: StepProps) => (
  <div className="fc-form">
    <Stamp name="success" size={72} />
    <Top
      title={`${view.name} is online`}
      text={`Your people sign in at ${new URL(view.signIn).host}.`}
    />
    <Button href={base} size="lg" variant="primary">
      Open the console
    </Button>
    {view.joined ? (
      <Button href={`${view.signIn}/`} size="lg" variant="ghost">
        Open its Hub
      </Button>
    ) : (
      <Post action={`${base}/join`} variant="ghost" size="lg">
        Open its Hub
      </Post>
    )}
  </div>
);

const STEPS = { icon: IconStep, apps: AppsStep, people: PeopleStep, ready: ReadyStep };

/** The setup of one Organization at `step`. */
export function setupPage(
  view: SetupView,
  step: SetupStep,
  nonce: string,
  error?: string,
): Rendered {
  const Step = STEPS[step];
  const src = iconOf(view);
  return duo({
    title: `Set up ${view.name}`,
    nonce,
    error,
    ...(src === undefined ? {} : { icon: src }),
    shape: {
      name: view.name,
      host: new URL(view.signIn).host,
      ...(src === undefined ? {} : { src }),
      first: firstOf(view.account.name),
      apps: offered(view).map((a) => ({
        id: a.id,
        name: a.name,
        stamp: a.stamp,
        hidden: !a.installed && step !== "apps",
      })),
      people: [...view.members, ...view.invited],
      invited: view.invited.length,
    },
    children: <Step view={view} base={`/orgs/${view.handle}`} error={error} />,
  });
}

/** The preview: the name and the address as they are typed, the icon chosen, the apps ticked. */
const SCRIPT = `
const all = (s) => [...document.querySelectorAll(s)];
const form = document.querySelector("[data-new]");
if (form) {
  const { name, handle } = form.elements;
  let own = handle.value !== "";
  const show = () => {
    const words = name.value.trim().split(/[\\s._-]+/).filter(Boolean);
    const letters = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 2);
    for (const t of all("[data-org-letters]")) t.textContent = letters.toUpperCase();
    for (const t of all("[data-org-name]")) t.textContent = name.value.trim() || "Your organization";
    for (const t of all("[data-org-host]")) t.textContent = (handle.value.trim() || "address") + "." + form.dataset.new;
  };
  name.addEventListener("input", () => {
    if (!own) handle.value = name.value.normalize("NFD").replace(/[^A-Za-z0-9]/g, "").toLowerCase()
      .replace(/^[0-9]+/, "").slice(0, 39);
    show();
  });
  handle.addEventListener("input", () => { own = handle.value !== ""; show(); });
}
const input = document.querySelector("[data-icon-input]");
const drop = document.querySelector("[data-drop]");
if (input && drop) {
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      for (const img of all("[data-org-img]")) { img.src = String(reader.result); img.hidden = false; }
      for (const l of all("[data-org-letters]")) l.hidden = true;
      drop.querySelector(".fg-dropzone-title").textContent = file.name;
    });
    reader.readAsDataURL(file);
  });
  const over = (on) => drop.classList.toggle("fg-dropzone-active", on);
  drop.addEventListener("dragover", (e) => { e.preventDefault(); over(true); });
  drop.addEventListener("dragleave", () => over(false));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    over(false);
    if (!e.dataTransfer?.files.length) return;
    input.files = e.dataTransfer.files;
    input.dispatchEvent(new Event("change"));
  });
}
for (const box of all("[data-app-box]")) box.addEventListener("change", () => {
  const tile = document.querySelector('[data-app-tile="' + box.value + '"]');
  if (tile) tile.hidden = !box.checked;
});
`;
