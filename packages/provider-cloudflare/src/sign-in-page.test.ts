import { describe, expect, it } from "vitest";
import { deviceConfirmPage, welcomePage } from "./account-page.tsx";
import { ARRIVAL_LAYOUT } from "./console-layout.ts";
import { KIT_CSS } from "./kit-css.ts";
import { codePage, signInPage } from "./sign-in-page.tsx";

const go = { app: "tasks", return: "/" };

describe("the sign-in pages", () => {
  it("are one column of the kit, with its stylesheet under the nonce", () => {
    const { html } = signInPage("Acme", go, "abc123");
    expect(html).toContain('<body class="fc-arrive">');
    expect(html).toContain("<h1>Sign in to Acme</h1>");
    expect(html).toContain(`<style nonce="abc123">${KIT_CSS}${ARRIVAL_LAYOUT}</style>`);
    expect(html).toContain('class="fg-btn fg-btn-primary fg-btn-lg">Send me a code</button>');
    expect(html).toContain('<div class="fg-or">or</div>');
  });

  it("draw no stylesheet of their own: one, under the nonce", () => {
    for (const { html } of [
      signInPage("Acme", go, "n"),
      codePage("ada@acme.com", go, "n", "This code is wrong."),
      welcomePage("n", "/"),
      deviceConfirmPage({ name: "Laptop", userCode: "ABCD2345" }, "n"),
    ]) {
      expect(html.match(/<style/g)).toHaveLength(1);
      expect(html).not.toMatch(/<link[^>]*stylesheet/);
    }
  });

  it("escape what a person typed, in the title and the alert", () => {
    const { html, status } = codePage("<b>@x", go, "n", "<i>bad</i>");
    expect(status).toBe(400);
    expect(html).toContain('role="alert" data-slot="alert" data-tone="danger"');
    expect(html).toContain("&lt;i&gt;bad&lt;/i&gt;");
    expect(html).not.toContain("<b>@x");
    expect(signInPage("<Acme>", go, "n").html).toContain("<title>Sign in to &lt;Acme&gt;</title>");
  });

  it("have every face of the kit inline, so the policy needs no other font address", () => {
    expect(KIT_CSS).toContain(".fg-or{");
    expect(KIT_CSS).not.toMatch(/url\((?!["']?data:)/);
  });
});
