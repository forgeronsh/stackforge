/**
 * Grants exceptional permissions (`system.*`, `feature.*`) in advance: Forgeron's review key signs
 * a Clearance (C9), and every install it concerns gets it. Run from this package's folder, with
 * the platform's operator token:
 *
 *   SF_OPERATOR_TOKEN=… bun scripts/clearance.ts issue --permission feature.voice --days 90 \
 *     [--person lea]… [--org moreau]… [--app moreau.notes]… [--place acme[/inst_…]]… [--note why]
 *   SF_OPERATOR_TOKEN=… bun scripts/clearance.ts list
 *   SF_OPERATOR_TOKEN=… bun scripts/clearance.ts withdraw clr_…
 *
 * `--person` and `--org` say who may publish with it, `--app` which apps, `--place` where: each
 * one given narrows it. Give a person or an Organization, or an app (`system.*` needs one of
 * them). `--days` is 366 at most. `--domain` picks another deployment than forgeron.sh.
 */
export {};

const args: string[] = process.argv.slice(2);
const all = (name: string) =>
  args.flatMap((arg, i) => (arg === name ? [(args[i + 1] ?? "").replace(/^@/, "")] : []));
const last = (name: string) => all(name).at(-1);

const domain = last("--domain") ?? "forgeron.sh";
const token = process.env.SF_OPERATOR_TOKEN ?? "";

function fail(message: string): void {
  console.error(message);
  process.exit(2);
}

async function call(path: string, body: unknown): Promise<Record<string, unknown>> {
  if (token === "") fail("Set SF_OPERATOR_TOKEN.");
  const answer = await fetch(`https://console.${domain}/v1/operator/clearances/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const said = (await answer.json()) as Record<string, unknown>;
  if (!answer.ok || said.ok !== true) {
    console.error(JSON.stringify(said, null, 2));
    process.exit(1);
  }
  return said;
}

switch (args[0]) {
  case "issue": {
    const permissions = all("--permission");
    const days = Number(last("--days"));
    if (permissions.length === 0 || !(days > 0 && days <= 366))
      fail("Give at least one --permission, and --days from 1 to 366.");
    const apps = all("--app");
    const places = all("--place").map((place) => {
      const [organization = "", instance] = place.split("/");
      return instance === undefined ? { organization } : { organization, instance };
    });
    const { clearance } = await call("issue", {
      publishers: [
        ...all("--person").map((handle) => ({ kind: "person", handle })),
        ...all("--org").map((handle) => ({ kind: "organization", handle })),
      ],
      ...(apps.length === 0 ? {} : { apps }),
      ...(places.length === 0 ? {} : { places }),
      permissions,
      expiresAt: new Date(Date.now() + days * 86_400_000 - 60_000)
        .toISOString()
        .replace(/\.\d{3}Z$/, "Z"),
      note: last("--note") ?? "",
    });
    console.log(JSON.stringify(clearance, null, 2));
    break;
  }
  case "list":
    console.log(JSON.stringify((await call("list", {})).clearances, null, 2));
    break;
  case "withdraw": {
    const { revoked } = await call("withdraw", { id: args[1] ?? "" });
    console.log("Withdrawn: no new install gets it.");
    if (revoked !== true)
      console.log("It is NOT on the revocation list: a server that holds a copy still takes it.");
    break;
  }
  default:
    fail("Say what to do: issue, list or withdraw.");
}
