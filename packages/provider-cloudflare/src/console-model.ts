/** What the console's pages are given: the account, its Organizations, and one of them in full. */
import type { Deploy } from "@stackforge/contracts/deploy";
import type { HostingOrg } from "./console-facts.ts";

/** The signed-in account, as the console shows it. */
export interface ConsoleAccount {
  handle: string;
  name: string;
  email: string | null;
  devices: { id: string; name: string; used: number }[];
  /** Whether it reviews the Developer Program's submissions for Forgeron. */
  reviewer?: boolean;
}

export interface ConsoleOrganization extends Pick<
  HostingOrg,
  "handle" | "name" | "region" | "created"
> {
  /** Whether it set an icon of its own: its avatar is then that image. */
  icon?: boolean;
  /** Whether its owner hid its "Finish setting up" card, or skipped its setup. */
  setupHidden?: boolean;
}

/** One Organization's page, as account.ts reads it from its control plane and Org Host. */
export interface OrganizationView extends ConsoleOrganization {
  /** Where its members sign in: `https://<handle>.<domain>`. */
  signIn: string;
  /** Whether the account's own address is a member of it. */
  joined: boolean;
  /** Whether its members may sign in with their Forgeron account (on by default). */
  forgeron: boolean;
  /** The app its address opens by default (slug); `null`: the hub. */
  defaultApp: string | null;
  apps: HostingOrg["apps"];
  members: {
    id: string;
    name: string;
    email: string;
    admin: boolean;
    disabled: boolean;
    /** Whether a Forgeron account is linked to this member (Sign in with Forgeron). */
    linked: boolean;
  }[];
  invitations: { id: string; email: string; admin: boolean; expires: number }[];
  /** Its MCP address: the tool list mode, who is connected, and what it did lately. */
  mcp: {
    classic: boolean;
    connections: { id: string; who: string; client: string; created: number; used: number }[];
    log: { at: number; who: string; op: string; detail: string }[];
  };
}

/** What every page of the console draws around itself. */
export interface Here {
  account: ConsoleAccount;
  organizations: ConsoleOrganization[];
  nonce: string;
  now: number;
}
/** The same, inside one Organization. */
export interface OrgHere extends Here {
  org: OrganizationView;
}

/** What came of a form, said on top of the page it returns to. */
export interface Message {
  error?: string;
  done?: string;
}

/** What a deploy shows in the list: where it is, in one line. */
export interface BuildSummary {
  id: string;
  app: string;
  state: Deploy["state"];
  version?: string;
  createdAt: string;
  updatedAt: string;
  error?: string;
  /** Who asked for it. */
  by?: string;
}

/** The setup of an Organization: the four things, done or not. */
export function setupChecklist(view: {
  icon: boolean;
  apps: { installed: boolean }[];
  members: number;
  invited: number;
}): { step: "icon" | "apps" | "people" | null; label: string; done: boolean }[] {
  return [
    { step: null, label: "Create the Organization", done: true },
    { step: "icon", label: "Add your icon", done: view.icon },
    { step: "apps", label: "Choose the first apps", done: view.apps.some((a) => a.installed) },
    { step: "people", label: "Invite people", done: view.members > 1 || view.invited > 0 },
  ];
}
