// Sign-in: the ways into the Organization, and who only has the weakest one.
import { Building03Icon, FingerPrintIcon, Mail01Icon, UserCircleIcon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { navigate, useAction, useQuery } from "@stackforge/sdk/pages";
import { Avatar } from "@stackforge/ui/avatar";
import { Badge } from "@stackforge/ui/badge";
import { Switch } from "@stackforge/ui/controls";
import { Icon } from "@stackforge/ui/icon";

import { active, isAdmin, people, personName } from "../../../../shared/ui/org.ts";
import { Block, Row, useNow } from "../../../../shared/ui/parts.tsx";
import { Administration, Page, useChange, useHere } from "../../../../shared/ui/shell.tsx";
import type { setSignIn } from "../../actions/set-sign-in.action.ts";
import type { getSignIn } from "../../queries/get-sign-in.query.ts";

const SHOWN = 8;
const On = ({ children }: { children: string }) => (
  <Badge variant="plain" dot tone="success">
    {children}
  </Badge>
);

function SignIn() {
  const { org } = useHere();
  const change = useChange();
  const methods = useQuery<typeof getSignIn>("security.signIn", {});
  const set = useAction<typeof setSignIn>("security.setSignIn");
  const [forgeron, choose] = useNow(methods.data ? methods.data.forgeron === true : true);
  const linked = active(org).filter((p) => p.linked).length;
  const byCode = active(org)
    .filter((p) => p.passkeys === 0 && !(p.linked && forgeron))
    .toSorted((a, b) => Number(isAdmin(b)) - Number(isAdmin(a)));
  const company = methods.data?.company ?? null;
  const ways = company?.required ? "Admins only" : null;
  // Beside a company's sign-in that is not required, nobody can tell who has only the code.
  const weak = company ? (company.required ? byCode.filter(isAdmin) : []) : byCode;
  const more = weak.length - SHOWN;
  return (
    <Page title="Sign-in">
      <Block title="Ways to sign in">
        {company ? (
          <Row
            mark={<Icon icon={Building03Icon} size={12} variant="mono" />}
            title={company.name}
            text={
              company.required
                ? "The company's accounts, the only way in but for admins"
                : "The company's accounts, beside the other ways"
            }
            end={<On>On</On>}
          />
        ) : null}
        <Row
          mark={<Icon icon={FingerPrintIcon} size={12} variant="mono" />}
          title="Passkey"
          text={ways ?? "Fingerprint, face or security key"}
          end={<On>Always on</On>}
        />
        <Row
          mark={<Icon icon={Mail01Icon} size={12} variant="mono" />}
          title="Code by email"
          text={ways ?? "For a first visit, or without a passkey"}
          end={<On>Always on</On>}
        />
        {methods.error ? <p className="ad-hint">{methods.error.message}</p> : null}
        {methods.data && methods.data.forgeron !== null ? (
          <Row
            mark={<Icon icon={UserCircleIcon} size={12} variant="mono" />}
            title="Forgeron account"
            text={linked ? `${people(linked)} linked theirs` : "Nobody linked theirs yet"}
            end={
              <Switch
                aria-label="Forgeron account"
                checked={forgeron}
                onCheckedChange={(on) =>
                  choose(
                    on,
                    change(
                      () => set.run({ forgeron: on }),
                      on
                        ? "People can sign in with a Forgeron account"
                        : "Forgeron accounts no longer sign in here",
                      () => set.run({ forgeron: !on }),
                    ),
                  )
                }
              />
            }
          />
        ) : null}
      </Block>
      {methods.data && weak.length ? (
        <Block
          title={company ? "Admins without a passkey" : "With a code by email only"}
          about="A code can be stolen, a passkey can't. People add one from their account."
        >
          {weak.slice(0, SHOWN).map((p) => (
            <Row
              key={p.id}
              mark={<Avatar name={personName(p)} size={24} />}
              title={personName(p)}
              text={p.name ? p.email : null}
              onClick={() => navigate(`/members/${p.id}`)}
              end={isAdmin(p) ? <Badge tone="warning">Admin</Badge> : null}
            />
          ))}
          {more > 0 ? <p className="ad-q">and {more} more</p> : null}
        </Block>
      ) : null}
    </Page>
  );
}

export const signInPage = page(
  { name: "signIn", path: "/sign-in", title: "Sign-in", access: "read" },
  () => (
    <Administration title="Sign-in">
      <SignIn />
    </Administration>
  ),
);
