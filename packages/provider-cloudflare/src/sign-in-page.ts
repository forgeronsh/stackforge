/**
 * The pages of the sign-in address (`<org>.<domain>`): an address, a code by mail, a
 * passkey. Plain HTML that works without script, except the passkey, which needs WebAuthn. Every
 * page is a card of @forgeron/ui's sign-in block, served with a strict Content Security Policy:
 * its one script and style carry a nonce.
 */
import { FORGERON_ICON } from "./icon.ts";
import { KIT_CSS } from "./kit-css.ts";

export const escape = (text: string): string =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

/** Where the person was going: kept through every form. */
export interface Continue {
  app: string | null;
  return: string;
}

const hidden = (go: Continue): string =>
  (go.app === null ? "" : `<input type="hidden" name="app" value="${escape(go.app)}">`) +
  `<input type="hidden" name="return" value="${escape(go.return)}">`;

/** The address to go on to once signed in. */
export const continueUrl = (go: Continue): string => {
  // Signing in for the MCP address goes back to its consent screen, whichever way the person signed in.
  if (go.app === null)
    return go.return.startsWith("/authorize?")
      ? `/?${new URLSearchParams({ return: go.return }).toString()}`
      : "/";
  const params = new URLSearchParams({ app: go.app, return: go.return });
  return `/?${params.toString()}`;
};

/**
 * A field of a form, as the kit's `Field` draws it: its label above its input, and a line of help
 * under it when `help` is given (HTML).
 */
export const field = (id: string, label: string, input: string, help?: string): string =>
  `<div class="fg-field"><label class="fg-field-label" for="${id}">${label}</label><input class="fg-input" id="${id}"${help === undefined ? "" : ` aria-describedby="${id}-hint"`} ${input}>${help === undefined ? "" : `<p class="fg-field-hint" id="${id}-hint">${help}</p>`}</div>`;

/** A key of the kit, full width in the card: `primary` for the one way on, `secondary` else. */
export const key = (
  label: string,
  kind: "primary" | "secondary" = "primary",
  attributes = 'type="submit"',
): string => `<button ${attributes} class="fg-btn fg-btn-${kind} fg-btn-lg">${label}</button>`;

/** A link drawn as a secondary key, for the way on from a page. */
const keyLink = (href: string, label: string): string =>
  `<a class="fg-btn fg-btn-secondary fg-btn-lg" href="${escape(href)}">${escape(label)}</a>`;

/** A line under the title. */
export const lead = (html: string): string => `<p class="fg-muted">${html}</p>`;

/** The small print at the foot of the card. */
export const hint = (html: string): string => `<p class="fg-auth-hint">${html}</p>`;

/** The dotted rule between two ways in. */
export const or = (text = "or"): string => `<div class="fg-or">${escape(text)}</div>`;

/** What went wrong, above the form, as the kit's alert. */
export const alert = (message: string | undefined): string =>
  message === undefined
    ? ""
    : `<div role="alert" class="fg-alert fg-c-red"><p class="fg-alert-body">${escape(message)}</p></div>`;

/** Where the passkey script tells what went wrong: hidden until then, then the kit's alert. */
export const PASSKEY_ERROR = '<div role="alert" id="passkey-error" hidden></div>';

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
    if (r.ok) location.assign(r.next); else fail("This passkey did not sign you in. Use a code by mail.");
  } catch { fail("No passkey was used. Use a code by mail."); }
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
 * A page of the sign-in, as a card of the kit's sign-in block in the middle of the page: the mark,
 * `heading`, then `body` (paragraphs, a form of fields and keys, links). The kit's stylesheet is
 * inline, under the page's nonce; its fonts are data: URLs.
 */
export function page(
  title: string,
  body: string,
  go: Continue | null,
  nonce: string,
  script: string = SCRIPT,
  heading: string = title,
  css: string = KIT_CSS,
): string {
  const data =
    go === null
      ? "{}"
      : JSON.stringify({ ...go, next: continueUrl(go) }).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<link rel="icon" href="${FORGERON_ICON}">
<title>${escape(title)}</title><style nonce="${nonce}">${css}</style></head>
<body class="fg-auth-page"><main class="fg-slab fg-auth">
<div class="fg-auth-head"><span class="fg-auth-mark" aria-hidden="true"></span><h1 class="fg-b-h2">${escape(heading)}</h1></div>
${body}</main>
<script type="application/json" id="continue">${data}</script>
<script nonce="${nonce}">${script}</script></body></html>`;
}

export interface Rendered {
  status: number;
  html: string;
}

const back = (go: Continue): string =>
  `/?${new URLSearchParams({ ...(go.app === null ? {} : { app: go.app }), return: go.return }).toString()}`;

/** Where Sign in with Forgeron starts, keeping where the person was going. */
const forgeronStart = (go: Continue): string =>
  `/forgeron/start?${new URLSearchParams({ ...(go.app === null ? {} : { app: go.app }), return: go.return }).toString()}`;

/** The first page: a Forgeron account where the Organization allows it, a passkey, or a code. */
export const signInPage = (
  org: string,
  go: Continue,
  nonce: string,
  error?: string,
  forgeron = false,
): Rendered => ({
  status: error === undefined ? 200 : 400,
  html: page(
    `Sign in to ${org}`,
    `${alert(error)}${
      forgeron
        ? `<a class="fg-btn fg-btn-primary fg-btn-lg" id="forgeron-sign-in" href="${escape(forgeronStart(go))}">Continue with Forgeron</a>\n${or()}\n`
        : ""
    }${key("Sign in with a passkey", "secondary", 'type="button" id="passkey-sign-in"')}
${PASSKEY_ERROR}
${or()}
<form method="post" action="/code">${hidden(go)}
${field("email", "Work email", 'name="email" type="email" placeholder="name@company.com" autocomplete="username webauthn" required')}
${key("Send me a code")}</form>
${hint(`No password: a passkey or the code we mail you signs you in to every app of ${escape(org)}.`)}`,
    go,
    nonce,
  ),
});

/** After an address: the code, which reads the same whether the address is a member or not. */
export const codePage = (email: string, go: Continue, nonce: string, error?: string): Rendered => ({
  status: error === undefined ? 200 : 400,
  html: page(
    "Check your mail",
    `${alert(error)}${lead(`If ${escape(email)} belongs to a member, a 6-digit code is on its way.`)}
<form method="post" action="/verify">${hidden(go)}
<input type="hidden" name="email" value="${escape(email)}">
${field("code", "Code", 'name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="6 digits" required autofocus')}
${key("Sign in")}</form>
${hint(`It works once, for 10 minutes. <a href="${escape(back(go))}">Use another address</a>.`)}`,
    go,
    nonce,
  ),
});

/** Signed in by a code, without a passkey yet: one is offered, never required. */
export const offerPasskeyPage = (name: string, go: Continue, nonce: string): Rendered => ({
  status: 200,
  html: page(
    "Add a passkey",
    `${lead("Next time, sign in with your face, your fingerprint or your device's PIN: add a passkey.")}
${key("Add a passkey", "primary", 'type="button" id="passkey-add"')}
${PASSKEY_ERROR}
<form method="get" action="/">${hidden(go)}${key("Not now", "secondary")}</form>`,
    go,
    nonce,
    undefined,
    `Welcome, ${name}`,
  ),
});

/** The sign-in address, opened while signed in and going nowhere. */
export const signedInPage = (
  who: { name: string; email: string; passkeys: number },
  nonce: string,
  console?: string,
): Rendered => ({
  status: 200,
  html: page(
    "Signed in",
    `${lead(`Signed in as ${escape(who.email)}. ${who.passkeys === 0 ? "No passkey yet." : `${who.passkeys} passkey${who.passkeys === 1 ? "" : "s"}.`}`)}
${key("Add a passkey", "secondary", 'type="button" id="passkey-add"')}
${PASSKEY_ERROR}
${console === undefined ? "" : keyLink(console, "Manage it in the console")}
<form method="post" action="/sign-out">${key("Sign out")}</form>
${hint("This Organization has no hub yet: once it has one, signing in here opens it.")}`,
    { app: null, return: "/" },
    nonce,
    undefined,
    who.name,
  ),
});

/** An invitation's link: the invited address, and a name to give. */
export const invitePage = (
  org: string,
  invitation: { email: string; token: string },
  nonce: string,
  name = "",
): Rendered => ({
  status: 200,
  html: page(
    `Join ${org}`,
    `${lead(`You are invited as ${escape(invitation.email)}.`)}
<form method="post" action="/invite">
<input type="hidden" name="token" value="${escape(invitation.token)}">
${field("name", "Your name", `name="name" value="${escape(name)}" autocomplete="name" maxlength="100" required autofocus`)}
${key("Join")}</form>`,
    null,
    nonce,
  ),
});

/** A link that is not, or no longer, an invitation: it reads the same whatever the reason. */
export const inviteGonePage = (nonce: string): Rendered => ({
  status: 410,
  html: page(
    "This invitation cannot be used",
    `${lead("It was already used, withdrawn, or is more than seven days old. Ask the person who invited you for a new one.")}
${keyLink("/", "Sign in")}`,
    null,
    nonce,
  ),
});

export const signedOutPage = (nonce: string): Rendered => ({
  status: 200,
  html: page(
    "Signed out",
    `${lead("You are signed out of every app of this Organization.")}
${keyLink("/", "Sign in again")}`,
    null,
    nonce,
  ),
});
