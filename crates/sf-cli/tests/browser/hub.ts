// The hub in a real browser, driven by `hub_browser.rs` once `stackforge serve` is ready.
// Signs in with the code mailed to the outbox, then walks the hub, the shared bar of Tasks and
// the account page. Exits non-zero with the reason on the first thing that is not as expected.
//
// bun crates/sf-cli/tests/browser/hub.ts '<json>' where json is
// { chrome, hub, tasks, email, outbox, shots? }.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";

interface Input {
  chrome: string;
  hub: string;
  tasks: string;
  email: string;
  outbox: string;
  shots?: string;
}

const input = JSON.parse(process.argv[2] ?? "{}") as Input;

function check(ok: boolean, what: string): void {
  if (!ok) throw new Error(what);
}

/** The text of an `.eml` of the outbox, whose parts are base64. */
function mailText(eml: string): string {
  const parts = eml.split(/Content-Transfer-Encoding: base64\r?\n\r?\n/).slice(1);
  return parts
    .map((part) =>
      Buffer.from(part.split(/\r?\n\r?\n|\r?\n--/)[0] ?? "", "base64").toString("utf8"),
    )
    .join("\n");
}

/** The code of the newest mail in the outbox that holds one. */
async function signInCode(after: number): Promise<string> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const files = readdirSync(input.outbox)
      .map((name) => join(input.outbox, name))
      .filter((path) => statSync(path).mtimeMs >= after)
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    for (const file of files) {
      const code = /Your sign-in code: (\d{6})/.exec(mailText(readFileSync(file, "utf8")))?.[1];
      if (code) return code;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`no sign-in code in ${input.outbox}`);
}

async function iconsLoaded(page: Page, scope: string): Promise<string[]> {
  // The images may still be on their way: wait until each has loaded or failed.
  await page
    .waitForFunction(
      (selector) =>
        [...document.querySelectorAll(selector)].every(
          (image) => image instanceof HTMLImageElement && image.complete,
        ),
      `${scope} img[src^="/_sf/icons/"]`,
      { timeout: 5000 },
    )
    .catch(() => undefined);
  return page.$$eval(`${scope} img[src^="/_sf/icons/"]`, (images) =>
    images
      .filter((image) => image instanceof HTMLImageElement && image.naturalWidth > 0)
      .map((image) => image.getAttribute("src") ?? ""),
  );
}

async function shot(page: Page, name: string): Promise<void> {
  if (input.shots) await page.screenshot({ path: join(input.shots, `${name}.png`) });
}

const browser = await chromium.launch({
  executablePath: input.chrome,
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
  page.on("response", (response) => {
    // A front door without the waiting list answers 404, and the hub then draws no list.
    if (response.status() === 404 && new URL(response.url()).pathname === "/_sf/waiting") return;
    if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`);
  });

  // Signed out, the hub sends the browser to sign in; the code comes by mail.
  await page.goto(input.hub);
  check(new URL(page.url()).hostname.startsWith("sign-in."), `not at sign-in: ${page.url()}`);
  const asked = Date.now() - 1000;
  await page.fill('input[name="email"]', input.email);
  await Promise.all([page.waitForURL(/\/code/), page.click("button")]);
  await page.fill('input[name="code"]', await signInCode(asked));
  await Promise.all([page.waitForURL(`${input.hub}**`), page.click("button")]);

  // The hub: the apps she can open with their icons.
  await page.waitForSelector('nav[aria-label="Your apps"] a');
  const cards = await page.$$eval('nav[aria-label="Your apps"] a', (links) =>
    links.map((link) => link.textContent ?? ""),
  );
  check(
    cards.some((text) => text.includes("Notes")),
    `no Notes card: ${cards.join(" | ")}`,
  );
  check(
    cards.some((text) => text.includes("Tasks")),
    `no Tasks card: ${cards.join(" | ")}`,
  );
  check(!cards.some((text) => text.includes("Hub")), `the hub lists itself: ${cards.join(" | ")}`);
  const icons = await iconsLoaded(page, 'nav[aria-label="Your apps"]');
  check(icons.includes("/_sf/icons/tasks"), `Tasks icon not loaded: ${icons.join(", ")}`);
  await shot(page, "hub");

  // Tasks: the app switcher of its workspace frame, and the way back to the hub.
  await page.click('nav[aria-label="Your apps"] a:has-text("Tasks")');
  await page.waitForURL(`${input.tasks}**`);
  await page.waitForSelector("button.fg-ws-switch");
  await page.click("button.fg-ws-switch");
  await page.waitForSelector('[role="dialog"][aria-label="Apps"]');
  const launcher = await iconsLoaded(page, '[role="dialog"][aria-label="Apps"]');
  check(launcher.includes("/_sf/icons/notes"), `launcher icons: ${launcher.join(", ")}`);
  await shot(page, "tasks-launcher");
  await Promise.all([page.waitForURL(`${input.hub}**`), page.click("text=Back to the Hub")]);

  // Her account: who she is, this browser as the one session, and the address for Claude.
  await page.goto(new URL("/account", input.hub).toString());
  await page.waitForSelector(`text=${input.email}`);
  await shot(page, "account");
  await page.goto(new URL("/account/sessions", input.hub).toString());
  await page.waitForSelector("text=This browser");
  await shot(page, "account-sessions");
  await page.goto(new URL("/account/claude", input.hub).toString());
  await page.waitForSelector("text=claude mcp add --transport http");
  const claude = (await page.textContent("body")) ?? "";
  check(claude.includes("/mcp"), "no MCP address on the account");
  await shot(page, "account-claude");

  check(problems.length === 0, problems.join("\n"));
  console.log("hub: ok");
} finally {
  await browser.close();
}
