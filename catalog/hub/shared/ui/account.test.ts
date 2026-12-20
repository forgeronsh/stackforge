import { describe, expect, it } from "vitest";

import {
  AccountError,
  ago,
  greeting,
  loadAccount,
  methodName,
  deleteOwnSecret,
  setOwnSecret,
  signOutOthers,
  signOutSession,
  type Account,
} from "./account.ts";

const account: Account = {
  person: { id: "per_1", name: "Ada", email: "ada@acme.test", teams: [] },
  sessions: [
    {
      id: "ses_old",
      current: false,
      method: "passkey",
      created: 10,
      lastUsed: 20,
      expires: 99,
      apps: [],
    },
    {
      id: "ses_now",
      current: true,
      method: "email_code",
      created: 5,
      lastUsed: 30,
      expires: 99,
      apps: ["Notes"],
    },
    {
      id: "ses_new",
      current: false,
      method: "email_code",
      created: 40,
      lastUsed: 40,
      expires: 99,
      apps: [],
    },
  ],
};

describe("the account", () => {
  it("lists the session in use first, then the newest", async () => {
    const loaded = await loadAccount((async () =>
      Response.json(account)) as unknown as typeof fetch);
    expect(loaded.sessions.map((s) => s.id)).toEqual(["ses_now", "ses_new", "ses_old"]);
  });

  it("posts sign-outs with the request header, and says why one is refused", async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetcher = (async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      return url.includes("ses_now")
        ? Response.json({ ok: false, error: { message: "Not found." } }, { status: 404 })
        : Response.json({ ok: true });
    }) as unknown as typeof fetch;
    await signOutSession("ses_old", fetcher);
    await signOutOthers(fetcher);
    expect(calls.map(([url]) => url)).toEqual([
      "/_sf/account/sessions/ses_old/sign-out",
      "/_sf/account/sign-out-others",
    ]);
    const init = calls[0]?.[1] ?? {};
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["x-stackforge-request"]).toBe("1");
    await expect(signOutSession("ses_now", fetcher)).rejects.toEqual(
      new AccountError("Not found.", 404),
    );
  });
});

describe("the person's own secrets", () => {
  it("sends the value once, as JSON with the request header, and removes it by name", async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetcher = (async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      return Response.json({ ok: true });
    }) as unknown as typeof fetch;
    await setOwnSecret("crm", "ODOO_KEY", "s3cr3t", fetcher);
    await deleteOwnSecret("crm", "ODOO_KEY", fetcher);
    expect(calls.map(([url]) => url)).toEqual([
      "/_sf/account/secrets/crm/ODOO_KEY",
      "/_sf/account/secrets/crm/ODOO_KEY/delete",
    ]);
    const set = calls[0]?.[1] ?? {};
    const headers = set.headers as Record<string, string>;
    expect(headers["x-stackforge-request"]).toBe("1");
    expect(headers["content-type"]).toBe("application/json");
    expect(JSON.parse(String(set.body))).toEqual({ value: "s3cr3t" });
    expect(calls[1]?.[1]?.body).toBeUndefined();
  });
});

describe("words", () => {
  it("greets by the hour, names the methods and says how long ago", () => {
    expect(greeting(8)).toBe("Good morning");
    expect(greeting(14)).toBe("Good afternoon");
    expect(greeting(21)).toBe("Good evening");
    expect(greeting(2)).toBe("Good evening");
    expect(methodName("email_code")).toBe("Code by mail");
    expect(methodName("other")).toBe("other");
    expect(ago(100, 110)).toBe("just now");
    expect(ago(0, 60)).toBe("1 minute ago");
    expect(ago(0, 7200)).toBe("2 hours ago");
    expect(ago(0, 3 * 86_400)).toBe("3 days ago");
  });
});
