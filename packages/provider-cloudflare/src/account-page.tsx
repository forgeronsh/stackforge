/**
 * The pages of `console.<domain>` before the console, one step each: sign in with a passkey,
 * create an account (name, mail address, then a passkey), prove the mail address by its code; and
 * the device steps of `stackforge login`. The same column and policy as the sign-in.
 */
import { FingerPrintIcon } from "@forgeron/icons";
import type { ReactNode } from "react";
import type { AskedAgreement } from "./accounts.ts";
import { CONSOLE_CSS } from "./console-css.ts";
import { THEME_SCRIPT } from "./console-shell.tsx";
import { Ic } from "./console-ui.tsx";
import {
  Hint,
  Key,
  Lead,
  Or,
  PasskeyError,
  Problem,
  TextField,
  page,
  type Rendered,
} from "./sign-in-page.tsx";

/**
 * The script of the account pages: the passkey keys (create an account, sign in), and the live
 * previews under the fields that name an address (`data-preview`, `data-slug`).
 */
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
const next = JSON.parse(document.getElementById("continue")?.textContent ?? "{}").return ?? "/";
for (const input of document.querySelectorAll("[data-preview]")) {
  const out = document.getElementById(input.dataset.preview);
  const show = () => { out.textContent = input.value.trim().toLowerCase() || input.placeholder; };
  input.addEventListener("input", show);
  show();
}
for (const input of document.querySelectorAll("[data-slug]")) {
  const target = document.querySelector("[name=" + input.dataset.slug + "]");
  let typed = target.value !== "";
  target.addEventListener("input", () => { typed = target.value !== ""; });
  input.addEventListener("input", () => {
    if (typed) return;
    target.value = input.value.normalize("NFD").replace(/[^A-Za-z0-9]/g, "").toLowerCase()
      .replace(/^[0-9]+/, "").slice(0, 39);
    target.dispatchEvent(new Event("input"));
    typed = false;
  });
}
const username = document.getElementById("handle-field");
const REFUSED = { handle_taken: "This username is taken.", bad_handle: "Check the username.",
  bad_name: "Check your full name.", bad_email: "Check the mail address.",
  email_taken: "An account already uses this mail address." };
document.getElementById("account-create")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  try {
    const o = await post("/passkey/create/options", { handle: form.get("handle"),
      name: form.get("name"), email: form.get("email") });
    if (o.ok === false) {
      if (o.reason === "handle_taken" || o.reason === "bad_handle") username.hidden = false;
      return fail(REFUSED[o.reason] ?? "The account could not be created.");
    }
    const c = await navigator.credentials.create({ publicKey: { challenge: bytes(o.challenge),
      rp: { id: o.rpId, name: "Forgeron Cloud" }, user: { id: bytes(o.user.id), name: o.user.name,
        displayName: o.user.displayName },
      pubKeyCredParams: o.algorithms.map((alg) => ({ type: "public-key", alg })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      attestation: "none", timeout: 120000 } });
    const r = await post("/passkey/create", { credential: { id: c.id, type: c.type,
      response: { clientDataJSON: b64(c.response.clientDataJSON),
        attestationObject: b64(c.response.attestationObject) } } });
    if (r.ok) location.assign(r.next ?? "/"); else fail(REFUSED[r.reason] ?? "The account could not be created.");
  } catch { fail("No passkey was made. Try again: your browser asks for your face, fingerprint or PIN."); }
});
document.getElementById("passkey-sign-in")?.addEventListener("click", async () => {
  try {
    const o = await post("/passkey/sign-in/options");
    const c = await navigator.credentials.get({ publicKey: { challenge: bytes(o.challenge),
      rpId: o.rpId, userVerification: "required", timeout: 120000 } });
    const r = await post("/passkey/sign-in", { credential: { id: c.id, type: c.type,
      response: { clientDataJSON: b64(c.response.clientDataJSON),
        authenticatorData: b64(c.response.authenticatorData), signature: b64(c.response.signature),
        userHandle: c.response.userHandle ? b64(c.response.userHandle) : null } } });
    if (r.ok) location.assign(next); else fail("This passkey did not sign you in.");
  } catch { fail("No passkey was used."); }
});
document.getElementById("agreement-sign")?.addEventListener("click", async (event) => {
  try {
    const o = await post("/agree/options", { request: event.currentTarget.dataset.request });
    if (!o.challenge) return fail("This request is over. Run the command again.");
    const c = await navigator.credentials.get({ publicKey: { challenge: bytes(o.challenge),
      rpId: o.rpId, userVerification: "required", timeout: 120000,
      allowCredentials: o.allow.map((id) => ({ type: "public-key", id: bytes(id) })) } });
    const r = await post("/agree/sign", { credential: { id: c.id, type: c.type,
      response: { clientDataJSON: b64(c.response.clientDataJSON),
        authenticatorData: b64(c.response.authenticatorData), signature: b64(c.response.signature) } } });
    if (r.ok) location.assign("/agree?done"); else fail("Nothing was agreed. Run the command again.");
  } catch { fail("No passkey was used."); }
});
`;

const frame = (title: string, children: ReactNode, nonce: string, back = "/", heading = title) =>
  page({
    title,
    children,
    go: { app: null, return: back },
    nonce,
    script: SCRIPT,
    first: THEME_SCRIPT,
    heading,
    css: CONSOLE_CSS,
  });

/** Not signed in: a passkey, or a new account. `back` is where to go once in. */
export const welcomePage = (nonce: string, back: string): Rendered => ({
  status: 200,
  html: frame(
    "Sign in to Forgeron Cloud",
    <>
      <Key type="button" id="passkey-sign-in">
        <Ic icon={FingerPrintIcon} />
        Sign in with a passkey
      </Key>
      <PasskeyError />
      <Hint>
        New here? <a href="/sign-up">Create an account</a>
      </Hint>
    </>,
    nonce,
    back,
  ),
});

/**
 * A new account: who you are, then a passkey. The username comes from the name; its field shows
 * only when that one cannot be used.
 */
export const signUpPage = (nonce: string): Rendered => ({
  status: 200,
  html: frame(
    "Create your account",
    <>
      <Lead>Yours, whatever company you work with.</Lead>
      <form id="account-create">
        <TextField
          label="Your name"
          name="name"
          maxLength={120}
          autoComplete="name"
          placeholder="Camille Roy"
          data-slug="handle"
          required
          autoFocus
          hint={
            <>
              You will be @<span id="handle-preview">camilleroy</span>
            </>
          }
        />
        <TextField
          label="Work email"
          name="email"
          type="email"
          maxLength={255}
          autoComplete="email"
          placeholder="name@company.com"
          required
          hint="We send a code to check it."
        />
        <div id="handle-field" hidden>
          <TextField
            label="Username"
            name="handle"
            pattern="[a-z][a-z0-9\-]{0,38}"
            maxLength={39}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="camilleroy"
            data-preview="handle-preview"
            hint="Lowercase letters, digits and hyphens, starting with a letter."
          />
        </div>
        <PasskeyError />
        <Key>Create a passkey and continue</Key>
      </form>
      <Hint>
        Already have an account? <a href="/">Sign in</a>
      </Hint>
    </>,
    nonce,
  ),
});

const EmailField = ({ label, focus = false }: { label: string; focus?: boolean }) => (
  <TextField
    label={label}
    name="email"
    type="email"
    maxLength={255}
    autoComplete="email"
    placeholder="name@company.com"
    required
    {...(focus ? { autoFocus: true } : {})}
  />
);

/** The code sent to the account's mail address, or the address to send one to. */
export const verifyEmailPage = (
  who: { email: string | null },
  nonce: string,
  message?: { error?: string; sent?: boolean },
): Rendered => ({
  status: message?.error === undefined ? 200 : 400,
  html: frame(
    "Check your mail",
    who.email === null ? (
      <>
        <Problem message={message?.error} />
        <Lead>We send a code to your work email, to know it is yours.</Lead>
        <form method="post" action="/email/send">
          <EmailField label="Work email" focus />
          <Key>Send me a code</Key>
        </form>
      </>
    ) : (
      <>
        <Problem message={message?.error} />
        <Lead>
          {message?.sent === false ? "A code was sent" : "We sent a 6-digit code"} to{" "}
          <b>{who.email}</b>.
        </Lead>
        <form method="post" action="/email/verify">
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
            hint="It works once, for 10 minutes."
          />
          <Key>Continue</Key>
        </form>
        <details>
          <summary>Nothing after a minute?</summary>
          <form method="post" action="/email/send">
            <input type="hidden" name="email" value={who.email} />
            <Key kind="secondary">Send a new code</Key>
          </form>
          <Or />
          <form method="post" action="/email/send">
            <EmailField label="Use another address" />
            <Key kind="secondary">Send the code there</Key>
          </form>
        </details>
      </>
    ),
    nonce,
  ),
});

/** The code `stackforge login` printed, typed here. */
export const deviceCodePage = (nonce: string, typed = "", error?: string): Rendered => ({
  status: error === undefined ? 200 : 400,
  html: frame(
    "Sign in a device",
    <>
      <Problem message={error} />
      <Lead>Type the code your terminal shows.</Lead>
      <form method="post" action="/device">
        <TextField
          label="Code"
          name="code"
          defaultValue={typed}
          autoComplete="off"
          autoCapitalize="characters"
          maxLength={9}
          placeholder="XXXX-XXXX"
          required
          autoFocus
        />
        <Key>Continue</Key>
      </form>
    </>,
    nonce,
  ),
});

/** What an app would open of its closed fields, for the owner's passkey to sign. */
export const agreementPage = (
  id: string,
  asked: AskedAgreement | null,
  nonce: string,
): Rendered => {
  if (asked === null)
    return {
      status: 404,
      html: frame(
        "Nothing to sign",
        <Lead>
          This request is over, or another account made it. Run{" "}
          <code className="fg-mono">stackforge org agree</code> again.
        </Lead>,
        nonce,
      ),
    };
  const { org, app, mode, fields, why, days, perDay } = asked;
  return {
    status: 200,
    html: frame(
      "Open protected fields",
      <>
        <PasskeyError />
        <Lead>
          In {org}, {app} asks to {mode === "write" ? "open and change" : "open"}{" "}
          <strong>{fields.join(", ")}</strong>.
        </Lead>
        <Hint>Why: {why}</Hint>
        <Hint>
          {days === null ? "Until you end it" : days === 1 ? "For 1 day" : `For ${days} days`}
          {perDay === null ? "." : `, ${perDay} ${perDay === 1 ? "row" : "rows"} a day at most.`}
        </Hint>
        <Key type="button" id="agreement-sign" data-request={id}>
          Agree with a passkey
        </Key>
      </>,
      nonce,
      "/",
      `Let ${app} open protected fields?`,
    ),
  };
};

export const agreedPage = (nonce: string): Rendered => ({
  status: 200,
  html: frame("Agreed", <Lead>Go back to your terminal: it goes on by itself.</Lead>, nonce),
});

/** The device asking: its name and code, to approve or deny. */
export const deviceConfirmPage = (
  request: { name: string; userCode: string },
  nonce: string,
): Rendered => ({
  status: 200,
  html: frame(
    "Sign in a device",
    <>
      <Lead>
        Only if you ran <code className="fg-mono">stackforge login</code> and it shows{" "}
        <strong>{`${request.userCode.slice(0, 4)}-${request.userCode.slice(4)}`}</strong>. It will
        deploy and seal apps as you.
      </Lead>
      <form method="post" action="/device/answer">
        <input type="hidden" name="code" value={request.userCode} />
        <Key name="answer" value="approve">
          Sign it in
        </Key>
        <Key kind="secondary" name="answer" value="deny">
          Deny
        </Key>
      </form>
    </>,
    nonce,
    "/",
    `Sign in ${request.name}?`,
  ),
});

export const deviceDonePage = (approved: boolean, nonce: string): Rendered => ({
  status: 200,
  html: frame(
    approved ? "Device signed in" : "Device denied",
    approved ? (
      <>
        <Lead>Go back to your terminal: it goes on by itself.</Lead>
        <Hint>
          You can sign this device out from <a href="/developer/keys">your keys</a> at any time.
        </Hint>
      </>
    ) : (
      <Lead>The device was not signed in.</Lead>
    ),
    nonce,
  ),
});

/**
 * Sign in with Forgeron, the first time for an Organization: what it will know of the account,
 * and the choice. Never asked again for this Organization once given.
 */
export const authorizePage = (
  who: { name: string; handle: string; email: string },
  org: { handle: string; name: string },
  request: { state: string; challenge: string },
  nonce: string,
): Rendered => ({
  status: 200,
  html: frame(
    `Sign in to ${org.name}`,
    <>
      <Lead>
        <strong>{org.name}</strong> ({org.handle}) will know your name and your proven address.
        Nothing else: not your other organizations, not your apps.
      </Lead>
      <p className="fg-muted">
        {who.name} · @{who.handle} · {who.email}
      </p>
      <form method="post" action="/authorize">
        <input type="hidden" name="org" value={org.handle} />
        <input type="hidden" name="state" value={request.state} />
        <input type="hidden" name="challenge" value={request.challenge} />
        <Key name="answer" value="approve">
          Continue as {who.name}
        </Key>
        <Key kind="secondary" name="answer" value="deny">
          Cancel
        </Key>
      </form>
      <Hint>
        Only its members get in: being a Forgeron account opens no Organization by itself.
      </Hint>
    </>,
    nonce,
    "/",
    `Sign in to ${org.name} with Forgeron?`,
  ),
});
