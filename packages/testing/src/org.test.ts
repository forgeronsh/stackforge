import { describe, expect, it } from "vitest";

import { HostFake } from "./host/fake.ts";
import { OrgFake, permissionChanges } from "./org.ts";

const header: ConstructorParameters<typeof HostFake>[0] = {
  recording: "host-api/1",
  name: "admin",
  description: "Administration on an Organization in memory.",
  now: "2027-01-01T09:00:00Z",
  app: { id: "forgeron.admin", version: "1.0.0" },
  resources: [],
  grants: [
    "system.members.manage",
    "system.roles.manage",
    "system.apps.manage",
    "system.logs.read",
  ],
  people: {
    camille: { email: "camille@moreau.fr", name: "Camille", kind: "member", teams: ["admin"] },
    jules: { email: "jules@moreau.fr", name: "Jules", kind: "member", teams: [] },
  },
};

function setup() {
  const notes = new HostFake({ ...header, app: { id: "local.notes", version: "1.0.0" } });
  const org = new OrgFake({
    quotas: { notes: notes.quotas },
    people: {
      camille: { email: "camille@moreau.fr", name: "Camille", teams: ["admin"] },
      jules: { email: "jules@moreau.fr", name: "Jules" },
    },
    apps: {
      notes: {
        name: "Notes",
        profiles: {
          reader: { levels: ["read"] },
          manager: { levels: ["read", "write", "delete", "admin"] },
        },
        live: { version: "1.0.0", permissions: { "mcp.expose": { level: "sensitive" } } },
        settings: {
          settings: {
            "page.size": {
              module: "notes",
              label: "Notes a page",
              scope: "team",
              schema: { type: "number", default: 20 },
              required: false,
            },
          },
          flags: {},
        },
        waiting: {
          version: "1.1.0",
          added: ["email.send"],
          permissions: {
            "mcp.expose": { level: "sensitive" },
            "email.send": { level: "sensitive", why: "Mail a note" },
          },
        },
      },
    },
    now: () => "2027-01-01T09:00:00Z",
  });
  const host = new HostFake(header, { admin: org.admin });
  const as = (person: string) => host.ticket({ kind: "user", id: person });
  const call = (op: string, args: unknown, person = "camille") =>
    host.call({ op, resource: null, args, ctx: { request_id: "req_1", ticket: as(person) } });
  return { org, host, call };
}

describe("an Organization in memory", () => {
  it("gives a setting for whoever may change the apps, and lists it", async () => {
    const { call } = setup();
    const set = { app: "notes", name: "page.size", to: "everyone", value: 50 };
    expect(await call("admin.settings.set", set)).toMatchObject({ ok: true });
    expect(await call("admin.settings.list", { app: "notes" })).toMatchObject({
      result: { settings: [{ name: "page.size", values: [{ to: "everyone", value: 50 }] }] },
    });
    expect(await call("admin.settings.set", set, "jules")).toMatchObject({
      ok: false,
      error: { kind: "permission_denied" },
    });
  });

  it("lets an admin limit an app, and nobody else", async () => {
    const { call } = setup();
    const limit = { app: "notes", name: "http_calls", limit: 3 };
    expect(await call("admin.quotas.set", limit, "jules")).toMatchObject({
      ok: false,
      error: { kind: "permission_denied" },
    });
    expect(await call("admin.quotas.set", limit)).toMatchObject({ ok: true, result: { limit: 3 } });
    const read = await call("admin.quotas.get", { app: "notes" });
    expect(read).toMatchObject({ ok: true });
    expect(JSON.stringify(read)).toContain('"name":"http_calls","limit":3');
  });

  it("keeps the sites that may show an app in a frame", async () => {
    const { call } = setup();
    const set = { app: "notes", sites: ["https://www.example.com"] };
    expect(await call("admin.embeds.set", set, "jules")).toMatchObject({ ok: false });
    for (const wrong of ["*", "https://a.test; script-src *", "http://example.com"])
      expect(await call("admin.embeds.set", { ...set, sites: [wrong] })).toMatchObject({
        ok: false,
        error: { kind: "malformed_call" },
      });
    expect(await call("admin.embeds.set", set)).toMatchObject({ ok: true });
    expect(await call("admin.embeds.get", { app: "notes" })).toMatchObject({
      result: { sites: set.sites },
    });
  });

  it("lets an admin invite, make a team and give it a role in Notes", async () => {
    const { org, call } = setup();
    expect(await call("admin.members.invite", { email: "Lea@Moreau.fr", teams: [] })).toMatchObject(
      { ok: true, result: { invitation: { email: "lea@moreau.fr", invited_by: "camille" } } },
    );
    expect((await call("admin.teams.put", { id: "sales", name: "Sales" })).ok).toBe(true);
    expect(
      (await call("admin.teams.set_member", { team: "sales", person: "jules", member: true })).ok,
    ).toBe(true);
    const grant = { kind: "profile", profile: "manager" };
    expect(
      (await call("admin.apps.set_access", { app: "notes", subject: "team:sales", grant })).ok,
    ).toBe(true);
    expect(org.people.get("jules")?.teams).toEqual(["sales"]);
    expect(org.apps.get("notes")?.access).toEqual({ "team:sales": grant });
  });

  it("shows the waiting version with its diff, and approves it", async () => {
    const { org, call } = setup();
    const versions = await call("admin.apps.versions", { app: "notes" });
    expect(versions).toMatchObject({
      ok: true,
      result: {
        live: { version: "1.0.0" },
        waiting: {
          version: { version: "1.1.0" },
          permissions: [
            { permission: "email.send", change: "new", why: "Mail a note" },
            { permission: "mcp.expose", change: "same" },
          ],
        },
      },
    });
    expect(await call("admin.apps.approve", { app: "notes" })).toEqual({
      ok: true,
      result: { version: "1.1.0" },
    });
    expect(org.apps.get("notes")?.kept?.[0]?.version).toBe("1.0.0");
    expect(await call("admin.apps.rollback", { app: "notes", to: "1.0.0" })).toEqual({
      ok: true,
      result: { version: "1.0.0" },
    });
  });

  it("refuses a person without the right, and the host audits the refusal", async () => {
    const { host, call } = setup();
    const reply = await call("admin.members.invite", { email: "x@moreau.fr" }, "jules");
    expect(reply).toMatchObject({ ok: false, error: { kind: "permission_denied" } });
    expect(host.audit.at(-1)).toMatchObject({ decision: "deny", op: "admin.members.invite" });
  });

  it("audits an allowed call with what it acts on", async () => {
    const { host, call } = setup();
    await call("admin.apps.decline", { app: "notes" });
    expect(host.audit.at(-1)).toMatchObject({
      decision: "allow",
      resource: "notes",
      permission: "system.apps.manage",
      actor: { kind: "user", id: "camille" },
    });
  });

  it("reads widened targets", () => {
    expect(
      permissionChanges(
        { "network.fetch": { targets: ["a.fr"] } },
        { "network.fetch": { targets: ["a.fr", "b.fr"] } },
      ),
    ).toMatchObject([{ change: "widened" }]);
  });

  it("takes back an invitation, deletes a team, and keeps one admin", async () => {
    const { call } = setup();
    await call("admin.teams.put", { id: "sales", name: "Sales" });
    await call("admin.teams.set_member", { team: "sales", person: "jules", member: true });
    const grant = { kind: "profile", profile: "reader" };
    await call("admin.apps.set_access", { app: "notes", subject: "team:sales", grant });
    await call("admin.members.invite", { email: "lea@moreau.fr", teams: ["sales"] });
    expect(await call("admin.teams.delete", { id: "admin" })).toMatchObject({ ok: false });
    expect(await call("admin.teams.delete", { id: "sales" })).toMatchObject({ ok: true });
    expect(await call("admin.apps.list", {})).toMatchObject({
      result: { apps: [{ access: [] }] },
    });
    expect(await call("admin.members.renew_invitation", { invitation: "inv_1" })).toMatchObject({
      result: { invitation: { id: "inv_2", teams: [] } },
    });
    const cancel = { invitation: "inv_2" };
    expect(await call("admin.members.cancel_invitation", cancel)).toMatchObject({ ok: true });
    expect(await call("admin.members.cancel_invitation", cancel)).toMatchObject({ ok: false });
    const last = { team: "admin", person: "camille", member: false };
    expect(await call("admin.teams.set_member", last)).toMatchObject({
      ok: false,
      error: { message: "The Organization needs at least one admin." },
    });
  });

  it("gives one person a role until a time", async () => {
    const { call } = setup();
    const access = (until?: string) => ({
      app: "notes",
      subject: "person:jules",
      grant: { kind: "profile", profile: "reader" },
      ...(until === undefined ? {} : { until }),
    });
    const until = "2027-02-01T00:00:00Z";
    expect(await call("admin.apps.set_access", access(until))).toMatchObject({ ok: true });
    expect(await call("admin.apps.list", {})).toMatchObject({
      result: { apps: [{ access: [{ subject: "person:jules", until }] }] },
    });
    expect(await call("admin.apps.set_access", access("2026-01-01T00:00:00Z"))).toMatchObject({
      ok: false,
    });
  });
});
