/**
 * The pages of the sign-in address (`<org>.<domain>`): an address, a code by mail, a
 * passkey. Plain HTML that works without script, except the passkey, which needs WebAuthn. Every
 * page is one column of the kit's components, rendered on the server, served with a strict Content
 * Security Policy: its one script and style carry a nonce.
 */
import { Alert } from "@stackforge/ui/alert";
import { Button } from "@stackforge/ui/button";
import { Field, Input } from "@stackforge/ui/form";
import { Logo } from "@stackforge/ui/logo";
import { Table, TableBody, TableCell, TableRow } from "@stackforge/ui/table";
import type { ComponentProps, ReactNode } from "react";
import { CONSOLE_CSS } from "./console-css.ts";
import { KIT_CSS } from "./kit-css.ts";
import { ARRIVAL_LAYOUT } from "./console-layout.ts";
import { doc } from "./console-ui.tsx";
import { FORGERON_ICON } from "./icon.ts";
import type { AskedApproval, SignInMethods } from "./org.ts";

/** Where the person was going: kept through every form. */
export interface Continue {
  app: string | null;
  return: string;
}

const Hidden = ({ go }: { go: Continue }) => (
  <>
    {go.app === null ? null : <input type="hidden" name="app" value={go.app} />}
    <input type="hidden" name="return" value={go.return} />
  </>
);

/**
 * Whether a page of this address waits for the sign-in: the consent screen of the MCP address, an
 * approval to sign, or the notifications of this device and what they open.
 */
export const comesBack = (go: Continue): boolean =>
  /^\/(?:(?:authorize|approve)\?|_sf\/push(?:\?|$|\/open\/\d+$))/.test(go.return);

/** The address to go on to once signed in. */
export const continueUrl = (go: Continue): string => {
  // Whichever way the person signed in.
  if (go.app === null)
    return comesBack(go) ? `/?${new URLSearchParams({ return: go.return }).toString()}` : "/";
  const params = new URLSearchParams({ app: go.app, return: go.return });
  return `/?${params.toString()}`;
};

/** A field of a form: the kit's `Field` (label above, hint under) around its `Input`. */
export function TextField({
  label,
  hint,
  ...input
}: { label: ReactNode; hint?: ReactNode } & ComponentProps<"input">) {
  return (
    <Field label={label} {...(hint === undefined ? {} : { hint })}>
      {(control) => <Input {...control} {...input} />}
    </Field>
  );
}

/** A key of the kit, full width: `primary` for the one way on, `secondary` else. */
export function Key({
  kind = "primary",
  children,
  ...rest
}: { kind?: "primary" | "secondary" } & Omit<ComponentProps<"button">, "className">) {
  return (
    <Button type="submit" size="lg" variant={kind} {...rest}>
      {children}
    </Button>
  );
}

/** A link drawn as a secondary key, for the way on from a page. */
export const KeyLink = ({
  href,
  children,
  kind = "secondary",
  id,
}: {
  href: string;
  children: ReactNode;
  kind?: "primary" | "secondary";
  id?: string;
}) => (
  <Button href={href} size="lg" variant={kind} {...(id === undefined ? {} : { id })}>
    {children}
  </Button>
);

/** A line under the title. */
export const Lead = ({ children }: { children: ReactNode }) => (
  <p className="fg-muted">{children}</p>
);

/** The small print at the foot of the page. */
export const Hint = ({ children }: { children: ReactNode }) => (
  <p className="fg-auth-hint">{children}</p>
);

/** The word between two ways in. */
export const Or = ({ text = "or" }: { text?: string }) => <div className="fg-or">{text}</div>;

/** What went wrong, above the form, as the kit's alert. */
export const Problem = ({ message }: { message: string | undefined }) =>
  message === undefined ? null : <Alert tone="danger">{message}</Alert>;

/** Where the passkey script tells what went wrong: hidden until then, then the kit's alert. */
export const PasskeyError = () => <div role="alert" id="passkey-error" hidden />;

/** The script of the passkey buttons: WebAuthn, then the JSON calls of the sign-in. */
const SCRIPT = `
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
  .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const bytes = (s) => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const post = async (path, body) => {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}) });
  return r.json();
};
const error = document.getElementById("passkey-error");
const fail = (text) => {
  if (!error) return;
  const body = document.createElement("p");
  body.className = "fg-alert-body";
  body.textContent = text;
  error.className = "fg-alert fg-c-red";
  error.replaceChildren(body);
  error.hidden = false;
};
const go = JSON.parse(document.getElementById("continue")?.textContent ?? "{}");
document.getElementById("passkey-sign-in")?.addEventListener("click", async () => {
  try {
    const o = await post("/passkey/sign-in/options");
    const c = await navigator.credentials.get({ publicKey: { challenge: bytes(o.challenge),
      rpId: o.rpId, userVerification: "required", timeout: 120000 } });
    const r = await post("/passkey/sign-in", { ...go, credential: { id: c.id, type: c.type,
      response: { clientDataJSON: b64(c.response.clientDataJSON),
        authenticatorData: b64(c.response.authenticatorData), signature: b64(c.response.signature),
        userHandle: c.response.userHandle ? b64(c.response.userHandle) : null } } });
    if (r.ok) location.assign(r.next); else fail(r.reason === "company_only"
      ? "Sign in with your company account: passkeys are for admins here."
      : "This passkey did not sign you in. Use another way.");
  } catch { fail("No passkey was used. Use another way."); }
});
for (const key of document.querySelectorAll("[data-answer]")) key.addEventListener("click", async () => {
  try {
    const o = await post("/approve/options", { ...go.approval, approved: key.dataset.answer === "yes" });
    const c = await navigator.credentials.get({ publicKey: { challenge: bytes(o.challenge),
      rpId: o.rpId, userVerification: "required", timeout: 120000,
      allowCredentials: o.allow.map((id) => ({ type: "public-key", id: bytes(id) })) } });
    const r = await post("/approve/sign", { credential: { id: c.id, type: c.type,
      response: { clientDataJSON: b64(c.response.clientDataJSON),
        authenticatorData: b64(c.response.authenticatorData), signature: b64(c.response.signature) } } });
    if (!r.ok) return fail("Your answer was not kept. Reload the page and try again.");
    document.getElementById("approval").remove();
    document.getElementById("approval-kept").hidden = false;
  } catch { fail("No passkey was used: nothing was answered."); }
});
document.getElementById("passkey-add")?.addEventListener("click", async () => {
  try {
    const o = await post("/passkey/register/options");
    const c = await navigator.credentials.create({ publicKey: { challenge: bytes(o.challenge),
      rp: { id: o.rpId, name: o.rpName }, user: { id: bytes(o.user.id), name: o.user.name,
        displayName: o.user.displayName },
      pubKeyCredParams: o.algorithms.map((alg) => ({ type: "public-key", alg })),
      excludeCredentials: o.exclude.map((id) => ({ type: "public-key", id: bytes(id) })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      attestation: "none", timeout: 120000 } });
    const r = await post("/passkey/register", { credential: { id: c.id, type: c.type,
      response: { clientDataJSON: b64(c.response.clientDataJSON),
        attestationObject: b64(c.response.attestationObject) } } });
    if (r.ok) location.assign(go.next ?? "/"); else fail("This passkey could not be added.");
  } catch { fail("No passkey was added."); }
});
`;

/**
 * A page before the console or the Hub: one column in the middle, the logo above, `heading`, then
 * `children` (a line, a form of fields and keys, links). The kit's stylesheet is inline, under the
 * page's nonce; its fonts are data: URLs.
 */
export function page(options: {
  title: string;
  children: ReactNode;
  go: Continue | null;
  nonce: string;
  script?: string;
  /** Runs before the first paint. */
  first?: string;
  /** The approval its keys answer. */
  approval?: Pick<AskedApproval, "app" | "run" | "step">;
  heading?: string;
  css?: string;
  /** Room for a table. */
  wide?: boolean;
  /** Where the manifest of a page that a phone keeps on its home screen is. */
  manifest?: string;
}): string {
  const { title, children, go, nonce, first } = options;
  const data =
    go === null
      ? "{}"
      : JSON.stringify({ ...go, next: continueUrl(go), approval: options.approval }).replaceAll(
          "<",
          "\\u003c",
        );
  const script = options.script ?? SCRIPT;
  return doc(
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="referrer" content="same-origin" />
        <link rel="icon" href={FORGERON_ICON} />
        {options.manifest === undefined ? null : <link rel="manifest" href={options.manifest} />}
        <title>{title}</title>
        <style
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: (options.css ?? KIT_CSS) + ARRIVAL_LAYOUT }}
        />
        {first === undefined ? null : (
          <script nonce={nonce} dangerouslySetInnerHTML={{ __html: first }} />
        )}
      </head>
      <body className="fc-arrive">
        <header>
          <Logo size={18} />
        </header>
        <main>
          <div className={options.wide === true ? "fc-form fc-wide" : "fc-form"}>
            <h1>{options.heading ?? title}</h1>
            {children}
          </div>
        </main>
        <script type="application/json" id="continue" dangerouslySetInnerHTML={{ __html: data }} />
        {script === "" ? null : (
          <script nonce={nonce} dangerouslySetInnerHTML={{ __html: script }} />
        )}
      </body>
    </html>,
  );
}

export interface Rendered {
  status: number;
  html: string;
}

const back = (go: Continue): string =>
  `/?${new URLSearchParams({ ...(go.app === null ? {} : { app: go.app }), return: go.return }).toString()}`;

/** Where a sign-in made elsewhere starts, keeping where the person was going. */
const startOf = (where: "forgeron" | "company", go: Continue): string =>
  `/${where}/start?${new URLSearchParams({ ...(go.app === null ? {} : { app: go.app }), return: go.return }).toString()}`;

/**
 * The first page: the company's account, a Forgeron account, a passkey or a code, as the
 * Organization allows. Where only the company's account signs in, admins keep the passkey and
 * Forgeron.
 */
export const signInPage = (
  org: string,
  go: Continue,
  nonce: string,
  error?: string,
  ways: SignInMethods = { forgeron: false, company: null },
): Rendered => ({
  status: error === undefined ? 200 : 400,
  html: page({
    title: `Sign in to ${org}`,
    go,
    nonce,
    children: (
      <>
        <Problem message={error} />
        {ways.company === null ? null : (
          <>
            <KeyLink href={startOf("company", go)} kind="primary" id="company-sign-in">
              Continue with {ways.company.name}
            </KeyLink>
            <Or text={ways.company.only ? "for admins" : "or"} />
          </>
        )}
        {ways.forgeron ? (
          <>
            <KeyLink
              href={startOf("forgeron", go)}
              kind={ways.company === null ? "primary" : "secondary"}
              id="forgeron-sign-in"
            >
              Continue with Forgeron
            </KeyLink>
            <Or />
          </>
        ) : null}
        <Key kind="secondary" type="button" id="passkey-sign-in">
          Sign in with a passkey
        </Key>
        <PasskeyError />
        {ways.company?.only ? null : (
          <>
            <Or />
            <form method="post" action="/code">
              <Hidden go={go} />
              <TextField
                label="Work email"
                id="email"
                name="email"
                type="email"
                placeholder="name@company.com"
                autoComplete="username webauthn"
                required
              />
              <Key>Send me a code</Key>
            </form>
            <Hint>
              No password: a passkey or the code we mail you signs you in to every app of {org}.
            </Hint>
          </>
        )}
      </>
    ),
  }),
});

/** The field of the code sent by mail. */
const CodeField = () => (
  <TextField
    label="Code"
    name="code"
    inputMode="numeric"
    autoComplete="one-time-code"
    pattern="[0-9]{6}"
    maxLength={6}
    placeholder="6 digits"
    required
    autoFocus
  />
);

/** After an address: the code, which reads the same whether the address is a member or not. */
export const codePage = (email: string, go: Continue, nonce: string, error?: string): Rendered => ({
  status: error === undefined ? 200 : 400,
  html: page({
    title: "Check your mail",
    go,
    nonce,
    children: (
      <>
        <Problem message={error} />
        <Lead>If {email} belongs to a member, a 6-digit code is on its way.</Lead>
        <form method="post" action="/verify">
          <Hidden go={go} />
          <input type="hidden" name="email" value={email} />
          <CodeField />
          <Key>Sign in</Key>
        </form>
        <Hint>
          It works once, for 10 minutes. <a href={back(go)}>Use another address</a>.
        </Hint>
      </>
    ),
  }),
});

/** The first page of the guests of an app: their address, for a code. */
export const guestSignInPage = (app: string, back: string, nonce: string): Rendered => ({
  status: 200,
  html: page({
    title: `Sign in to ${app}`,
    go: null,
    nonce,
    script: "",
    children: (
      <>
        <form method="post" action="/_sf/guest/code">
          <input type="hidden" name="return" value={back} />
          <TextField
            label="Email"
            name="email"
            type="email"
            autoComplete="email"
            maxLength={254}
            required
            autoFocus
          />
          <Key>Send me a code</Key>
        </form>
        <Hint>No password: the code we mail you signs you in.</Hint>
      </>
    ),
  }),
});

/** After a guest's address: the code, which reads the same whether they are a guest or not. */
export const guestCodePage = (
  email: string,
  back: string,
  nonce: string,
  error?: string,
): Rendered => ({
  status: error === undefined ? 200 : 400,
  html: page({
    title: "Check your mail",
    go: null,
    nonce,
    script: "",
    children: (
      <>
        <Problem message={error} />
        <Lead>If {email} may sign in here, a 6-digit code is on its way.</Lead>
        <form method="post" action="/_sf/guest/verify">
          <input type="hidden" name="return" value={back} />
          <input type="hidden" name="email" value={email} />
          <CodeField />
          <Key>Sign in</Key>
        </form>
        <Hint>
          It works once, for 10 minutes.{" "}
          <a href={`/_sf/guest?${new URLSearchParams({ return: back }).toString()}`}>
            Use another address
          </a>
          .
        </Hint>
      </>
    ),
  }),
});

/** Signed in by a code, without a passkey yet: one is offered, never required. */
export const offerPasskeyPage = (name: string, go: Continue, nonce: string): Rendered => ({
  status: 200,
  html: page({
    title: "Add a passkey",
    heading: `Welcome, ${name}`,
    go,
    nonce,
    children: (
      <>
        <Lead>
          Next time, sign in with your face, your fingerprint or your device's PIN: add a passkey.
        </Lead>
        <Key type="button" id="passkey-add">
          Add a passkey
        </Key>
        <PasskeyError />
        <form method="get" action="/">
          <Hidden go={go} />
          <Key kind="secondary">Not now</Key>
        </form>
      </>
    ),
  }),
});

/** A value as a person reads it: its text, or the JSON of anything else. */
const shown = (json: string): string => {
  const value: unknown = JSON.parse(json);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return typeof value === "string" ? value : json;
};

/** What an app asks a person to approve: read here, and answered with their passkey. */
export const approvalPage = (asked: AskedApproval, nonce: string): Rendered => {
  const { app, run, step } = asked;
  return {
    status: 200,
    html: page({
      title: "Your approval",
      heading: asked.title,
      go: { app: null, return: "/" },
      approval: { app, run, step },
      // The whole kit: its tables.
      css: CONSOLE_CSS,
      nonce,
      children: (
        <>
          <form id="approval">
            <Lead>{asked.appName} asks for your answer.</Lead>
            <Table>
              <TableBody>
                {asked.show.map(({ label, value }) => (
                  <TableRow key={label}>
                    <TableCell>{label}</TableCell>
                    <TableCell>{shown(value)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Key type="button" data-answer="yes">
              Approve with my passkey
            </Key>
            <Key type="button" kind="secondary" data-answer="no">
              Decline
            </Key>
            <PasskeyError />
          </form>
          <div id="approval-kept" hidden>
            <Lead>Your answer is kept. You can close this page.</Lead>
          </div>
        </>
      ),
    }),
  };
};

/** An approval that is over, answered, or somebody else's: nothing says which. */
export const approvalGonePage = (nonce: string): Rendered => ({
  status: 404,
  html: page({
    title: "Nothing to approve",
    go: null,
    nonce,
    script: "",
    children: <Lead>This approval is over, already answered, or not for you.</Lead>,
  }),
});

/** The sign-in address, opened while signed in and going nowhere. */
export const signedInPage = (
  who: { name: string; email: string; passkeys: number },
  nonce: string,
  console?: string,
): Rendered => ({
  status: 200,
  html: page({
    title: "Signed in",
    heading: who.name,
    go: { app: null, return: "/" },
    nonce,
    children: (
      <>
        <Lead>
          Signed in as {who.email}.{" "}
          {who.passkeys === 0
            ? "No passkey yet."
            : `${who.passkeys} passkey${who.passkeys === 1 ? "" : "s"}.`}
        </Lead>
        <Key kind="secondary" type="button" id="passkey-add">
          Add a passkey
        </Key>
        <PasskeyError />
        {console === undefined ? null : <KeyLink href={console}>Manage it in the console</KeyLink>}
        <form method="post" action="/sign-out">
          <Key>Sign out</Key>
        </form>
        <Hint>This Organization has no hub yet: once it has one, signing in here opens it.</Hint>
      </>
    ),
  }),
});

/** An invitation's link: the invited address, and a name to give. */
export const invitePage = (
  org: string,
  invitation: { email: string; token: string },
  nonce: string,
  name = "",
  company: SignInMethods["company"] = null,
): Rendered => ({
  status: 200,
  html: page({
    title: `Join ${org}`,
    go: null,
    nonce,
    children: (
      <>
        <Lead>You are invited as {invitation.email}.</Lead>
        {company === null ? null : (
          <KeyLink
            href={`/company/start?${new URLSearchParams({ invitation: invitation.token }).toString()}`}
            kind="primary"
            id="company-sign-in"
          >
            Continue with {company.name}
          </KeyLink>
        )}
        {company === null || company.only ? null : <Or />}
        {company?.only ? null : (
          <form method="post" action="/invite">
            <input type="hidden" name="token" value={invitation.token} />
            <TextField
              label="Your name"
              name="name"
              defaultValue={name}
              autoComplete="name"
              maxLength={100}
              required
              autoFocus
            />
            <Key>Join</Key>
          </form>
        )}
      </>
    ),
  }),
});

/** A link that is not, or no longer, an invitation: it reads the same whatever the reason. */
export const inviteGonePage = (nonce: string): Rendered => ({
  status: 410,
  html: page({
    title: "This invitation cannot be used",
    go: null,
    nonce,
    children: (
      <>
        <Lead>
          It was already used, withdrawn, or is more than seven days old. Ask the person who invited
          you for a new one.
        </Lead>
        <KeyLink href="/">Sign in</KeyLink>
      </>
    ),
  }),
});

export const signedOutPage = (nonce: string): Rendered => ({
  status: 200,
  html: page({
    title: "Signed out",
    go: null,
    nonce,
    children: (
      <>
        <Lead>You are signed out of every app of this Organization.</Lead>
        <KeyLink href="/">Sign in again</KeyLink>
      </>
    ),
  }),
});

/** What the members of an app read while it is paused. */
export const pausedPage = (text: string, since: string, org: string, nonce: string): Rendered => ({
  status: 503,
  html: page({
    title: "This app is paused",
    go: null,
    nonce,
    script: "",
    children: (
      <>
        <Lead>{text}</Lead>
        <p>
          Since {since.slice(0, 10)}. Its data is kept. An admin of {org} can say when it is back.
        </p>
      </>
    ),
  }),
});

/** What the MCP address says when it cannot go back to the client: a refusal. */
export const refusedPage = (text: string, nonce: string): Rendered => ({
  status: 400,
  html: page({
    title: "This app cannot connect",
    go: null,
    nonce,
    script: "",
    children: <Lead>{text}</Lead>,
  }),
});

/** The consent of an AI client to use the apps of an Organization, as the member. */
export const consentPage = (
  client: { name: string; from: string; to: string },
  organization: string,
  apps: string[],
  hidden: Record<string, string>,
  csrf: string,
  nonce: string,
): Rendered => ({
  status: 200,
  html: page({
    title: `Connect ${client.name}`,
    go: null,
    nonce,
    script: "",
    children: (
      <>
        <p>
          <strong>{client.name}</strong>
          {client.from === "" ? "" : ` (${client.from})`} asks to use your apps of {organization},
          as you: it will see and do what you can, nothing more.
        </p>
        <p>
          If you allow it, you go back to <strong>{client.to}</strong>. Cancel if you did not start
          this yourself.
        </p>
        {apps.length === 0 ? (
          <p>You have no app it could use yet.</p>
        ) : (
          <ul>
            {apps.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        )}
        <p className="fg-muted">You can end this connection at any time.</p>
        <form method="post" action="/authorize">
          {Object.entries(hidden).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <input type="hidden" name="csrf" value={csrf} />
          <Key name="decision" value="allow">
            Allow
          </Key>
          <Key kind="secondary" name="decision" value="deny">
            Cancel
          </Key>
        </form>
      </>
    ),
  }),
});
