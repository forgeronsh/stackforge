/**
 * The operator's calls of Forgeron Cloud, `console.<domain>/v1/operator/*`: releasing a system
 * app (hub, Administration), bringing every Organization up to date, the review of the
 * Developer Program's submissions (`submissions/list`, `submissions/decide`), taking back
 * a bundle, a device or a key everywhere (`revocations/add`, `revocations/list`), and the backups
 * of an Organization (`organizations/backups`, `backup`, `restore`). They carry the
 * platform's operator token (`SF_OPERATOR_TOKEN`, a secret, `Authorization: Bearer`), never a
 * cookie; without the secret set, they answer 404. What they can do is bounded: a system app is
 * still built by the Builds service and sealed by the Seal Worker, like any app.
 */
import type { TrustEnvelope } from "@stackforge/contracts/trust";

import type { ControlObject } from "./control.ts";
import type { AccountsObject } from "./accounts.ts";
import { orgOrigin } from "./address.ts";
import { NO_STORE, json, type PlatformMail } from "./http.ts";
import type { OrgHostObject } from "./org.ts";

/** Compares two strings in a time that does not depend on where they differ. */
async function same(a: string, b: string): Promise<boolean> {
  const digest = async (s: string) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

const fromBase64 = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/**
 * The backups of an Organization, for its owner (`/v1/organizations/*`) and the operator: `backups`
 * lists them, `backup` takes one, `restore` puts the Organization back as one holds it. A restore
 * ends every session and undoes what was written since, so the call says the handle twice.
 */
export async function backupCall(
  org: DurableObjectStub<OrgHostObject>,
  handle: string,
  action: string,
  body: Record<string, unknown>,
  by: string,
): Promise<{ ok: boolean; [field: string]: unknown }> {
  if (action === "backups") return { ok: true, backups: await org.backups() };
  if (action === "backup") {
    const { key, apps } = await org.backup();
    return { ok: true, key, apps };
  }
  if (body.confirm !== handle) return { ok: false, reason: "not_confirmed" };
  const key = typeof body.backup === "string" ? body.backup : "";
  const restored = {
    ...(await org.restoreBackup(key, { withoutBackup: body.withoutBackup === true })),
  };
  console.log(
    JSON.stringify({
      source: "platform",
      event: "organization.restore",
      handle,
      by,
      key,
      ...restored,
    }),
  );
  return restored;
}

export async function operatorApi(
  request: Request,
  url: URL,
  control: DurableObjectStub<ControlObject>,
  token: string | undefined,
  more: {
    accounts: DurableObjectStub<AccountsObject>;
    domain: string;
    orgHost?: (org: string) => DurableObjectStub<OrgHostObject>;
    mail?: (org: string, message: PlatformMail) => Promise<void>;
  },
): Promise<Response> {
  if (token === undefined || token.length < 32) return json(404, "NOT_FOUND", "Nothing here.");
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!(await same(given, token))) return json(401, "UNAUTHORIZED", "The operator token is wrong.");
  if (request.method !== "POST") return json(405, "METHOD_NOT_ALLOWED", "POST only.");
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json(400, "BAD_REQUEST", "The body is not JSON.");
  }
  const reply = (value: unknown) => Response.json(value, { headers: NO_STORE });
  switch (url.pathname) {
    case "/v1/operator/system-apps/release": {
      if (typeof body.app !== "string" || typeof body.source !== "string")
        return json(400, "BAD_REQUEST", "app and source (base64 of a gzipped tar) are needed.");
      let source: Uint8Array<ArrayBuffer>;
      try {
        source = fromBase64(body.source);
      } catch {
        return json(400, "BAD_REQUEST", "source is not base64.");
      }
      const clearances = Array.isArray(body.clearances) ? (body.clearances as TrustEnvelope[]) : [];
      return reply(await control.releaseSystemApp(body.app, source, clearances));
    }
    case "/v1/operator/system-apps/status":
      return reply(
        await control.systemRelease(
          typeof body.build === "string" ? body.build : "",
          typeof body.after === "number" ? body.after : 0,
        ),
      );
    case "/v1/operator/system-apps/list":
      return reply({ ok: true, apps: await control.systemApps() });
    case "/v1/operator/submissions/list":
      return reply({ ok: true, ...(await control.reviewQueue()) });
    case "/v1/operator/submissions/decide":
      return reply(
        await control.decideSubmission(
          typeof body.id === "string" ? body.id : "",
          typeof body.code === "string" ? body.code : "",
          typeof body.reason === "string" ? body.reason : "",
          "forgeron-operator",
        ),
      );
    case "/v1/operator/revocations/add":
      // The Seal Worker checks the entry and signs the new list.
      return reply(
        await control.revoke({
          kind: body.kind,
          subject: body.subject,
          reason: body.reason,
          ...(body.compromisedAt === undefined ? {} : { compromisedAt: body.compromisedAt }),
        } as Parameters<ControlObject["revoke"]>[0]),
      );
    case "/v1/operator/revocations/list":
      return reply({ ok: true, revocations: await control.revocations() });
    case "/v1/operator/reconcile":
      return reply({
        ok: true,
        organizations:
          typeof body.handle === "string"
            ? [await control.reconcileOrganization(body.handle)]
            : await control.reconcile(),
      });
    case "/v1/operator/smoke-sessions":
      return reply(
        await control.smokeSessions(
          typeof body.handle === "string" ? body.handle : "",
          Array.isArray(body.apps)
            ? body.apps.filter((a): a is string => typeof a === "string")
            : [],
        ),
      );
    case "/v1/operator/organizations/backups":
    case "/v1/operator/organizations/backup":
    case "/v1/operator/organizations/restore": {
      const handle = typeof body.handle === "string" ? body.handle : "";
      if (more.orgHost === undefined || (await control.describe(handle)) === null)
        return json(404, "NOT_FOUND", "No such Organization.");
      const [action] = url.pathname.split("/").slice(-1);
      return reply(
        await backupCall(more.orgHost(handle), handle, action ?? "", body, "forgeron-operator"),
      );
    }
    case "/v1/operator/organizations/recreate": {
      // Deletes an Organization and makes it again with the same name, owner and handle, its
      // first admin invited at the owner's address: for an Organization whose Org Host moved
      // (EU jurisdiction) and started empty. Everything it held is erased.
      const handle = typeof body.handle === "string" ? body.handle : "";
      const found = await control.describe(handle);
      if (found === null) return json(404, "NOT_FOUND", "No such Organization.");
      const email =
        typeof body.adminEmail === "string" && body.adminEmail !== ""
          ? body.adminEmail
          : await more.accounts.emailOf(found.owner);
      if (email === null)
        return json(409, "CONFLICT", "The owner's account has no mail address: give adminEmail.");
      const removed = await control.remove(handle, found.owner);
      if (!removed.ok) return json(500, "FAILED", "The Organization was not deleted.");
      const created = await control.create({
        handle,
        name: found.name,
        owner: found.owner,
        adminEmail: email,
      });
      if (!created.ok)
        return json(500, "FAILED", `The Organization was not made: ${created.reason}.`);
      await more.mail?.(handle, {
        to: created.invitation.email,
        subject: `You are invited to ${created.organization.name}`,
        text: `${created.organization.name} was made again on Forgeron Cloud.\n\nJoin within 7 days: ${orgOrigin(handle, more.domain)}/invite?token=${created.invitation.token}\n`,
      });
      return reply({ ok: true, handle, invited: "the owner's address" });
    }
    default:
      return json(404, "NOT_FOUND", "Nothing here.");
  }
}
