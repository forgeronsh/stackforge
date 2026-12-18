/**
 * The pages of `account.<domain>`: create a developer account or sign in with a passkey, then
 * approve the device of a `stackforge login`. Same page frame and policy as the sign-in.
 */
import {
  PASSKEY_ERROR,
  alert,
  escape,
  field,
  hint,
  key,
  lead,
  or,
  page,
  type Rendered,
} from "./sign-in-page.ts";

/** The passkey buttons of the account pages: create, or sign in. */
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
document.getElementById("account-create")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  try {
    const o = await post("/passkey/create/options", { handle: form.get("handle"), name: form.get("name") });
    if (o.ok === false) return fail(o.reason === "handle_taken" ? "This handle is taken." : "Check your name.");
    const c = await navigator.credentials.create({ publicKey: { challenge: bytes(o.challenge),
      rp: { id: o.rpId, name: "Forgeron Cloud" }, user: { id: bytes(o.user.id), name: o.user.name,
        displayName: o.user.displayName },
      pubKeyCredParams: o.algorithms.map((alg) => ({ type: "public-key", alg })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      attestation: "none", timeout: 120000 } });
    const r = await post("/passkey/create", { credential: { id: c.id, type: c.type,
      response: { clientDataJSON: b64(c.response.clientDataJSON),
        attestationObject: b64(c.response.attestationObject) } } });
    if (r.ok) location.assign(next); else fail("The account could not be created.");
  } catch { fail("No passkey was made."); }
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
`;

const frame = (title: string, body: string, nonce: string, back = "/", heading = title) =>
  page(title, body, { app: null, return: back }, nonce, SCRIPT, heading);

/** Not signed in: a passkey, or a new account. `back` is where to go once in. */
export const welcomePage = (nonce: string, back: string): Rendered => ({
  status: 200,
  html: frame(
    "Forgeron Cloud",
    `${lead("Your developer account. A passkey is all it takes: no password.")}
${key("Sign in with a passkey", "primary", 'type="button" id="passkey-sign-in"')}
${PASSKEY_ERROR}
${or("or create an account")}
<form id="account-create">
${field("handle", "Handle", 'name="handle" pattern="[a-z][a-z0-9\\-]{0,38}" maxlength="39" autocomplete="username" required')}
${field("name", "Name", 'name="name" maxlength="120" autocomplete="name" required')}
${key("Create an account", "secondary")}</form>`,
    nonce,
    back,
  ),
});

export const accountPage = (
  who: { handle: string; name: string; devices: { id: string; name: string }[] },
  nonce: string,
): Rendered => ({
  status: 200,
  html: frame(
    "Forgeron Cloud",
    `${lead(`@${escape(who.handle)} · ${who.devices.length === 0 ? "No device signed in yet: run <code>stackforge login</code>." : `${who.devices.length} device${who.devices.length === 1 ? "" : "s"}.`}`)}
${who.devices
  .map(
    (
      d,
    ) => `<form method="post" action="/devices/revoke"><input type="hidden" name="device" value="${escape(d.id)}">
<p>${escape(d.name)}</p>${key("Sign this device out", "secondary")}</form>`,
  )
  .join("\n")}
<form method="post" action="/sign-out">${key("Sign out")}</form>`,
    nonce,
    "/",
    who.name,
  ),
});

/** The code `stackforge login` printed, typed here. */
export const deviceCodePage = (nonce: string, typed = "", error?: string): Rendered => ({
  status: error === undefined ? 200 : 400,
  html: frame(
    "Sign in a device",
    `${alert(error)}
${lead("Type the code your terminal shows.")}
<form method="post" action="/device">
${field("code", "Code", `name="code" value="${escape(typed)}" autocomplete="off" autocapitalize="characters" maxlength="9" placeholder="XXXX-XXXX" required autofocus`)}
${key("Continue")}</form>`,
    nonce,
  ),
});

/** The device asking: its name and code, to approve or deny. */
export const deviceConfirmPage = (
  request: { name: string; userCode: string },
  nonce: string,
): Rendered => ({
  status: 200,
  html: frame(
    "Sign in a device",
    `${lead(
      `Only if you ran <code>stackforge login</code> and it shows <strong>${escape(
        `${request.userCode.slice(0, 4)}-${request.userCode.slice(4)}`,
      )}</strong>. It will deploy and seal apps as you.`,
    )}
<form method="post" action="/device/answer"><input type="hidden" name="code" value="${escape(request.userCode)}">
${key("Sign it in", "primary", 'type="submit" name="answer" value="approve"')}
${key("Deny", "secondary", 'type="submit" name="answer" value="deny"')}</form>`,
    nonce,
    "/",
    `Sign in ${request.name}?`,
  ),
});

export const deviceDonePage = (approved: boolean, nonce: string): Rendered => ({
  status: 200,
  html: frame(
    approved ? "Device signed in" : "Device denied",
    approved
      ? `${lead("Go back to your terminal: it goes on by itself.")}${hint("You can sign this device out from your account at any time.")}`
      : lead("The device was not signed in."),
    nonce,
  ),
});
