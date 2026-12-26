//! The command line, as clap reads it. Output is in English, like every word of the terminal.

use std::path::PathBuf;

use clap::{Args, Parser, Subcommand};

/// The version `--version` shows: the release's, set by the Release workflow
/// (`STACKFORGE_VERSION` at build time), else the crate's.
pub const VERSION: &str = match option_env!("STACKFORGE_VERSION") {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};

#[derive(Debug, Parser)]
#[command(
    name = "stackforge",
    version = VERSION,
    about = "Create, run and build Stackforge apps",
    disable_help_subcommand = true,
    arg_required_else_help = true
)]
pub struct Cli {
    #[command(subcommand)]
    pub command: Command,

    /// One JSON event per line on stdout, for CI and agents
    #[arg(long, global = true)]
    pub json: bool,

    /// No colors (NO_COLOR does the same)
    #[arg(long, global = true)]
    pub no_color: bool,

    /// Show more: every host call and request in dev
    #[arg(long, short, global = true)]
    pub verbose: bool,

    /// Take the default answer to every question
    #[arg(long, short, global = true)]
    pub yes: bool,
}

#[derive(Debug, Subcommand)]
pub enum Command {
    /// New project, step by step
    Create(CreateArgs),
    /// Run the app in the Local Runtime, rebuilt on every change
    Dev(DevArgs),
    /// The jobs of the app `stackforge dev` runs: when each fires next, or run one now
    #[command(args_conflicts_with_subcommands = true)]
    Jobs(JobsArgs),
    /// Make things happen to the app `stackforge dev` runs: a call that fails, a webhook
    #[command(subcommand)]
    Simulate(SimulateCommand),
    /// Build a .sfb bundle, not sealed
    Build(BuildArgs),
    /// Open a private network to an Organization in the cloud: its databases, its APIs
    Agent(AgentArgs),
    /// Run an Organization on this computer: several apps, members who sign in
    Serve(ServeArgs),
    /// Your Organization's own server: make it, run it, install apps on it
    Host(Box<HostArgs>),
    /// Your Organization's own keys, for the apps of its own servers
    #[command(subcommand)]
    Trust(TrustCommand),
    /// What an app did: its requests and jobs, with what it logged
    Logs(LogsArgs),
    /// How much an app runs, how fast, how often it fails
    Metrics(MetricsArgs),
    /// The errors of an app, the same ones grouped, the latest first
    Errors(ErrorsArgs),
    /// What an app may use (requests, mails, calls outside, storage), and what it used
    Quotas(QuotasArgs),
    /// The sites that may show the `embed` pages of an app in a frame
    Embeds(EmbedsArgs),
    /// The mails of an app, and the addresses the apps no longer write to
    #[command(subcommand)]
    Mail(MailCommand),
    /// The chat channels an app posts in, connected to those of Slack or Teams
    #[command(subcommand)]
    Chat(ChatCommand),
    /// The text messages of the apps, through your own account at OVHcloud or Twilio
    #[command(subcommand)]
    Sms(SmsCommand),
    /// The domains of your own where people open your apps, on Forgeron Cloud
    #[command(subcommand)]
    Domain(DomainCommand),
    /// Export the audit log, or check an export offline
    #[command(subcommand)]
    Audit(AuditCommand),
    /// The Vault of `stackforge serve`: set, list and remove secrets, never shown again
    #[command(subcommand)]
    Secrets(SecretsCommand),
    /// The Organization's AI: who serves its models, on whose key, what they may cost and did
    #[command(args_conflicts_with_subcommands = true)]
    Ai(AiArgs),
    /// The Organization's machines: programs that call its apps with a key of their own
    #[command(args_conflicts_with_subcommands = true)]
    Machines(MachinesArgs),

    /// The addresses the events of the Organization's apps are sent to
    #[command(args_conflicts_with_subcommands = true)]
    Webhooks(WebhooksArgs),

    /// How the Organization's members sign in: with their company's own accounts (OpenID Connect)
    #[command(args_conflicts_with_subcommands = true)]
    SignIn(SignInArgs),
    /// The settings of an app: what may be chosen, what was, for whom
    Settings(SettingsArgs),
    /// The flags of an app: new code, open to all, to some or to nobody
    Flags(FlagsArgs),
    /// Sign this computer in to your Forgeron Cloud account
    Login(LoginArgs),
    /// Show the Identity of this computer, renewed when it is due
    Whoami,
    /// Sign this computer out: its key is forgotten
    Logout,
    /// Your Organizations on Forgeron Cloud
    #[command(subcommand)]
    Org(OrgCommand),
    /// The instances of an Organization: open one beside the main one, list them, pick one
    #[command(subcommand)]
    Instance(InstanceCommand),
    /// Send the app to its Organization: built and sealed by Forgeron Cloud, sealed by you
    Deploy(DeployArgs),
    /// Install in one instance the version live in another: the same seals, no rebuild
    Promote(PromoteArgs),
    /// Go back to a version the Organization keeps, without a rebuild
    Rollback(RollbackArgs),
    /// The version live in the Organization, the one waiting, those kept
    Status(StatusArgs),
    /// Say who sealed a version, for whom and how it was built, and check every seal
    Verify(VerifyArgs),
    /// Your place in the Developer Program of Forgeron Cloud
    #[command(subcommand)]
    Developer(DeveloperCommand),
    /// Put the app on your profile: built and sealed by Forgeron Cloud, sealed by you, private
    Publish(PublishArgs),
    /// Ask for a place in the Marketplace for your app's latest release
    Submit(SubmitArgs),
    /// Seal a bundle you built yourself: by you, and by Forgeron, which checks and dates it
    #[command(alias = "countersign")]
    Seal(SealArgs),
    /// What you submitted to the Marketplace, and what Forgeron decided
    Submissions,
    /// Run a program confined to some folders, without network (the cloud builder's, a server's apps)
    #[command(hide = true)]
    Sandbox(SandboxArgs),
}

/// Which app, and where it runs. By default, the project's own `stackforge dev`.
#[derive(Debug, Args)]
pub struct WhereArgs {
    /// An app of a server on this computer (`notes`), or its id with --cloud (`moreau.notes`)
    pub app: Option<String>,

    /// The state folder of that server (default: .stackforge/serve; `stackforge host` keeps
    /// its own in /var/lib/stackforge)
    #[arg(long, value_name = "DIR", conflicts_with_all = ["cloud", "org", "instance"])]
    pub state: Option<PathBuf>,

    /// Read the app of your Organization on Forgeron Cloud
    #[arg(long)]
    pub cloud: bool,

    /// The Organization on Forgeron Cloud (default: your account's only one)
    #[arg(long, value_name = "HANDLE")]
    pub org: Option<String>,

    /// The instance of that Organization (default: STACKFORGE_INSTANCE, then the one
    /// `stackforge instance use` picked, or the only one)
    #[arg(long, value_name = "NAME")]
    pub instance: Option<String>,

    /// The project folder, if not the current one
    #[arg(long, short = 'C')]
    pub dir: Option<PathBuf>,
}

#[derive(Debug, Args)]
pub struct LogsArgs {
    #[command(flatten)]
    pub at: WhereArgs,

    /// Go on with what happens next, until Ctrl+C
    #[arg(long, short)]
    pub follow: bool,

    /// One run in full: its lines, its calls to the host, its spans
    #[arg(long, value_name = "ID", conflicts_with_all = ["follow", "level", "failed", "kind", "name", "person", "text", "since", "until"])]
    pub run: Option<String>,

    /// Only the runs with a line at this level or above
    #[arg(long, value_parser = ["debug", "info", "warn", "error"])]
    pub level: Option<String>,

    /// Only the runs that failed
    #[arg(long)]
    pub failed: bool,

    /// Only this kind of run
    #[arg(long, value_parser = ["request", "api", "mcp", "bridge", "cron", "timer", "queue", "webhook", "mail", "workflow"])]
    pub kind: Option<String>,

    /// Only this operation, job or queue (`deals.move`)
    #[arg(long)]
    pub name: Option<String>,

    /// Only what this person did, by person id
    #[arg(long)]
    pub person: Option<String>,

    /// Only the runs that hold this text, in a line, a field, the path or an error
    #[arg(long, short)]
    pub text: Option<String>,

    /// From this time: 15m, 2h or 3d ago, or 2026-12-24T10:00:00Z
    #[arg(long, value_name = "TIME")]
    pub since: Option<String>,

    /// Up to this time
    #[arg(long, value_name = "TIME")]
    pub until: Option<String>,

    /// How many runs, the latest
    #[arg(long, short = 'n', default_value_t = 50, value_parser = clap::value_parser!(u8).range(1..=200))]
    pub limit: u8,
}

#[derive(Debug, Args)]
pub struct MetricsArgs {
    #[command(flatten)]
    pub at: WhereArgs,

    /// One row per minute (kept 2 days) or per hour (kept 90 days)
    #[arg(long, default_value = "hour", value_parser = ["minute", "hour"])]
    pub by: String,

    /// From this time: 15m, 2h or 3d ago, or 2026-12-24T10:00:00Z (default: the last hour by
    /// minute, the last day by hour)
    #[arg(long, value_name = "TIME")]
    pub since: Option<String>,

    /// Up to this time
    #[arg(long, value_name = "TIME")]
    pub until: Option<String>,
}

#[derive(Debug, Args)]
pub struct ErrorsArgs {
    #[command(flatten)]
    pub at: WhereArgs,

    /// The whole stack of each
    #[arg(long)]
    pub stack: bool,
}

#[derive(Debug, Args)]
pub struct QuotasArgs {
    #[command(flatten)]
    pub at: WhereArgs,

    /// Limits the app: `http_calls=2000`, `file_bytes=5GB` (may be repeated)
    #[arg(long, value_name = "NAME=LIMIT")]
    pub set: Vec<String>,

    /// Takes a limit away: the platform's own applies again (may be repeated)
    #[arg(long, value_name = "NAME")]
    pub reset: Vec<String>,
}

#[derive(Debug, Args)]
pub struct EmbedsArgs {
    #[command(flatten)]
    pub at: WhereArgs,

    /// Lets a site show them: `https://www.example.com` (may be repeated)
    #[arg(long, value_name = "SITE")]
    pub add: Vec<String>,

    /// No longer lets it (may be repeated)
    #[arg(long, value_name = "SITE")]
    pub remove: Vec<String>,
}

#[derive(Debug, Subcommand)]
pub enum MailCommand {
    /// What the app sent and received in the last 30 days, with what became of each
    List(MailListArgs),
    /// The addresses no app writes to any more: they do not exist, or their owner complained
    #[command(subcommand)]
    Blocked(BlockedCommand),
    /// Have an app write from an address of your own domain, through your mail server
    /// (Forgeron Cloud)
    #[command(subcommand)]
    Sender(SenderCommand),
    /// Send one real mail from an app now, and say what stops it (Forgeron Cloud)
    Test(MailTestArgs),
    /// When the mails that say the same as a notification leave: see it, or impose it on everyone
    Notices(NoticesArgs),
}

#[derive(Debug, Args)]
pub struct NoticesArgs {
    /// `wait`: if the notification is still unread after 5 minutes; `now`; `never`; `default`:
    /// each person chooses again. Absent, shows what is imposed
    #[arg(value_parser = ["wait", "now", "never", "default"])]
    pub mail: Option<String>,

    /// One app only: its name in its address, or its id
    #[arg(long, value_name = "APP")]
    pub app: Option<String>,

    /// One message of the app only, as its code names it (`payment.late`)
    #[arg(long, value_name = "NAME", requires = "app")]
    pub message: Option<String>,

    #[command(flatten)]
    pub at: ServerArgs,
}

#[derive(Debug, Subcommand)]
pub enum ChatCommand {
    /// Post what an app says in a channel to a real one: the address Slack or Teams gave is read
    /// on stdin
    Connect(ChatArgs),
    /// The channels of an app, and what it posted in the last 30 days
    List(ChatListArgs),
    /// Post one real message in a channel now, and say what stops it
    Test(ChatArgs),
    /// Post there no more, and erase the address
    Disconnect(ChatArgs),
}

#[derive(Debug, Subcommand)]
pub enum SmsCommand {
    /// Send the text messages of the apps through your account: its secret is read on stdin
    Connect(SmsConnectArgs),
    /// The account, and what each app sent this month
    List(SmsListArgs),
    /// How many messages each app may send in a month, or one app alone
    Limit(SmsLimitArgs),
    /// Send one real text message now, and say what stops it
    Test(SmsTestArgs),
    /// Send no text message any more, and erase the account
    Disconnect(SmsListArgs),
}

#[derive(Debug, Args)]
pub struct SmsListArgs {
    #[command(flatten)]
    pub at: ServerArgs,
}

#[derive(Debug, Args)]
pub struct SmsConnectArgs {
    #[arg(value_parser = ["ovh", "twilio"])]
    pub provider: String,

    /// The account: `sms-ab12345-1` at OVHcloud, `AC…` at Twilio
    #[arg(long, value_name = "ID")]
    pub account: String,

    /// The application key at OVHcloud, the API key (`SK…`) at Twilio
    #[arg(long, value_name = "KEY")]
    pub key: String,

    /// The consumer key, at OVHcloud
    #[arg(long, value_name = "KEY", required_if_eq("provider", "ovh"))]
    pub consumer: Option<String>,

    /// What people see as the sender: a name of 3 to 11 letters and digits, or at Twilio a number
    /// or a messaging service (`MG…`)
    #[arg(long, value_name = "NAME")]
    pub sender: String,

    /// A country the apps may write to, as its numbers start (`+33`); several are allowed
    #[arg(
        long = "country",
        value_name = "PREFIX",
        required = true,
        value_delimiter = ','
    )]
    pub countries: Vec<String>,

    #[command(flatten)]
    pub at: ServerArgs,
}

#[derive(Debug, Args)]
pub struct SmsLimitArgs {
    /// Messages a month, as the provider bills them, or `default`
    pub limit: String,

    /// One app only: its name in its address, or its id
    #[arg(long, value_name = "APP")]
    pub app: Option<String>,

    #[command(flatten)]
    pub at: ServerArgs,
}

#[derive(Debug, Args)]
pub struct SmsTestArgs {
    /// The number to write to, with its country: `+33612345678`
    pub to: String,

    #[command(flatten)]
    pub at: ServerArgs,
}

#[derive(Debug, Args)]
pub struct ChatListArgs {
    /// The app: its name in its address, or its id
    #[arg(long, value_name = "APP")]
    pub app: String,

    #[command(flatten)]
    pub at: ServerArgs,
}

#[derive(Debug, Args)]
pub struct ChatArgs {
    /// The channel, as the app names it (`sales`)
    pub channel: String,

    #[command(flatten)]
    pub of: ChatListArgs,
}

#[derive(Debug, Subcommand)]
pub enum DomainCommand {
    /// Open an app at a domain of yours, and say which line to add to your DNS
    Add(DomainAddArgs),
    /// Your domains, and what each one still lacks
    List(DomainListArgs),
    /// Look at the DNS and the certificate of a domain now
    Check(DomainArgs),
    /// Send people to this domain from the app's other addresses
    Primary(DomainArgs),
    /// Take a domain away from its app, which goes on at its first address
    Remove(DomainArgs),
}

/// Which Organization of Forgeron Cloud.
#[derive(Debug, Args)]
pub struct DomainListArgs {
    /// The Organization (default: your account's only one)
    #[arg(long, value_name = "HANDLE")]
    pub org: Option<String>,

    #[command(flatten)]
    pub instance: InstanceArg,
}

#[derive(Debug, Args)]
pub struct DomainArgs {
    /// The domain (`support.example.com`)
    pub host: String,

    #[command(flatten)]
    pub at: DomainListArgs,
}

#[derive(Debug, Args)]
pub struct DomainAddArgs {
    /// The domain (`support.example.com`)
    pub host: String,

    /// The app: its name in its address, or its id
    #[arg(long, value_name = "APP")]
    pub app: String,

    #[command(flatten)]
    pub at: DomainListArgs,
}

#[derive(Debug, Subcommand)]
pub enum SenderCommand {
    /// Write from this address; the password of the mail account is read on stdin
    Set(SenderSetArgs),
    /// The address and the server an app writes through
    Show(SenderArgs),
    /// Write from the platform's address again, and erase the password
    Remove(SenderArgs),
}

/// Which app, in which Organization of Forgeron Cloud.
#[derive(Debug, Args)]
pub struct SenderArgs {
    /// The app: its name in its address, or its id
    #[arg(long, value_name = "APP")]
    pub app: String,

    /// The Organization (default: your account's only one)
    #[arg(long, value_name = "HANDLE")]
    pub org: Option<String>,

    #[command(flatten)]
    pub instance: InstanceArg,
}

#[derive(Debug, Args)]
pub struct SenderSetArgs {
    /// The address the mails come from (`support@example.com`)
    pub email: String,

    #[command(flatten)]
    pub at: SenderArgs,

    /// Your mail server, on port 465 or 587 (`smtp.example.com:587`)
    #[arg(long, value_name = "HOST[:PORT]")]
    pub smtp: String,

    /// The mail account (default: the address)
    #[arg(long, value_name = "NAME")]
    pub user: Option<String>,
}

#[derive(Debug, Args)]
pub struct MailTestArgs {
    /// The app: its name in its address, or its id
    pub app: String,

    /// Who gets the mail: from the platform's address, someone of the Organization
    #[arg(long, value_name = "EMAIL")]
    pub to: String,

    /// The Organization (default: your account's only one)
    #[arg(long, value_name = "HANDLE")]
    pub org: Option<String>,

    #[command(flatten)]
    pub instance: InstanceArg,
}

#[derive(Debug, Args)]
pub struct MailListArgs {
    #[command(flatten)]
    pub at: WhereArgs,

    /// How many, the latest first
    #[arg(long, short = 'n', default_value_t = 50, value_parser = clap::value_parser!(u32).range(1..=500))]
    pub limit: u32,
}

#[derive(Debug, Subcommand)]
pub enum BlockedCommand {
    /// The addresses, the latest first, and why
    List(BlockedListArgs),
    /// Let the apps write to an address again
    Remove(BlockedRemoveArgs),
}

/// Which server: one on this computer, or an Organization's on Forgeron Cloud.
#[derive(Debug, Args)]
pub struct ServerArgs {
    /// The state folder of the server (default: .stackforge/serve; `stackforge host` keeps its
    /// own in /var/lib/stackforge)
    #[arg(long, value_name = "DIR", conflicts_with_all = ["cloud", "org", "instance"])]
    pub state: Option<PathBuf>,

    /// Your Organization on Forgeron Cloud
    #[arg(long)]
    pub cloud: bool,

    /// The Organization on Forgeron Cloud (default: your account's only one)
    #[arg(long, value_name = "HANDLE")]
    pub org: Option<String>,

    /// The instance of that Organization (default: STACKFORGE_INSTANCE, or the only one)
    #[arg(long, value_name = "NAME")]
    pub instance: Option<String>,
}

#[derive(Debug, Args)]
pub struct BlockedListArgs {
    #[command(flatten)]
    pub at: ServerArgs,

    /// Only the addresses that hold this text (`@client.fr`)
    #[arg(long, value_name = "TEXT")]
    pub search: Option<String>,
}

#[derive(Debug, Args)]
pub struct BlockedRemoveArgs {
    /// The address
    pub email: String,

    #[command(flatten)]
    pub at: ServerArgs,
}

#[derive(Debug, Args)]
pub struct SandboxArgs {
    /// A folder or file the program may read
    #[arg(long, value_name = "PATH")]
    pub read: Vec<std::path::PathBuf>,
    /// A folder the program may write
    #[arg(long, value_name = "PATH")]
    pub write: Vec<std::path::PathBuf>,
    /// An app of a server: no socket but a Unix one either
    #[arg(long)]
    pub app: bool,
    /// The program and its arguments
    #[arg(last = true, required = true)]
    pub command: Vec<String>,
}

#[derive(Debug, Args)]
pub struct AgentArgs {
    /// The agent's file: where the Organization is, and what the agent may reach
    #[arg(long, global = true, env = "STACKFORGE_AGENT_CONFIG", value_name = "FILE", default_value = crate::agent::DEFAULT_PATH)]
    pub config: PathBuf,
    #[command(subcommand)]
    pub command: AgentCommand,
}

#[derive(Debug, Subcommand)]
pub enum AgentCommand {
    /// Run the agent until it is told to stop; it connects again by itself
    Start,
    /// Whether each target of the file answers from this machine
    Check,
}

#[derive(Debug, Args)]
pub struct HostArgs {
    /// The server's file
    #[arg(long, global = true, env = "STACKFORGE_HOST_CONFIG", value_name = "FILE", default_value = crate::hostfile::DEFAULT_PATH)]
    pub config: PathBuf,
    #[command(subcommand)]
    pub command: HostCommand,
}

#[derive(Debug, Subcommand)]
pub enum HostCommand {
    /// Make a server: its file, its data folder, its identity, its trust root
    Init(Box<HostInitArgs>),
    /// Run the server until it is told to stop
    Start,
    /// The server, its mail, its certificates, its apps
    Status,
    /// Install an app or a new version of it, sealed here when this machine has the keys
    Install(HostInstallArgs),
    /// Let in the version that waits because it asks for more
    Approve(HostAppArgs),
    /// Refuse the version that waits
    Decline(HostAppArgs),
    /// Go back to a version the server keeps
    Rollback(HostRollbackArgs),
    /// Pause an app: nothing of it runs, its data is kept
    Pause(HostPauseArgs),
    /// Let a paused app run again
    Resume(HostPauseArgs),
    /// The mails an app wrote before Forgeron stopped it: how many wait, send them or drop them
    HeldMails(HostHeldMailsArgs),
    /// Take an app off the server: its data waits 30 days, then is erased for good
    Remove(HostRemoveArgs),
    /// The apps taken off the server that can still be put back
    Removed,
    /// Put a removed app back, with its data
    PutBack(HostAppArgs),
    /// How long an app keeps its rows, or set it for one of its tables
    Retention(HostRetentionArgs),
    /// How long the audit log of the apps is kept, or set it
    AuditRetention(KeepAudit),
    /// The protected fields the apps ask for, and what was agreed to
    Agreements,
    /// Let an app open the protected fields it asks for in a data domain
    Agree(AgreeArgs),
    /// Close them again, at once
    EndAgreement(AgreementOf),
    /// What nothing erases for now: people, and rows of the apps
    Holds,
    /// Hold a person or a row, for a dispute say: nothing erases them until you end it
    Hold(HoldArgs),
    /// End a hold
    EndHold(HoldTarget),
    /// The copy of all that is held of a person, in every app, in a file
    ExportPerson(ExportPerson),
    /// Erase a person for good, from every app and from the server
    ErasePerson(ErasePerson),
    /// Invite a person, and show the link
    Invite(HostInviteArgs),
    /// Make a backup now, encrypted with the recovery key
    Backup,
    /// Put a backup in place of a stopped server's state, or make the server again elsewhere
    Restore(HostRestoreArgs),
    /// Bring Forgeron's signed revocation list to a server that cannot read it itself
    Revocations(HostRevocationsArgs),
}

#[derive(Debug, Args)]
pub struct HostRevocationsArgs {
    /// The list, as https://console.forgeron.sh/v1/revocations gives it
    pub list: PathBuf,
}

#[derive(Debug, Args)]
pub struct HostRestoreArgs {
    /// The backup (`.sfbackup`)
    pub backup: PathBuf,
    /// The recovery key's file (default: the one `host.toml` names)
    #[arg(long, value_name = "FILE")]
    pub key_file: Option<PathBuf>,
    /// Only check that the backup is whole and that the key opens it
    #[arg(long)]
    pub check: bool,
}

#[derive(Debug, Args)]
pub struct HostInitArgs {
    /// The Organization's handle: lowercase letters, digits and `-`
    #[arg(long)]
    pub org: String,
    /// The Organization's name, as people read it
    #[arg(long)]
    pub name: String,
    /// The domain of the server: each app answers at `<app>.<domain>`
    #[arg(long)]
    pub domain: String,
    /// The address of the first admin
    #[arg(long, value_name = "EMAIL")]
    pub admin: String,
    /// This server's name, when the Organization has several
    #[arg(long, value_name = "NAME")]
    pub instance_name: Option<String>,
    /// Where the data lives
    #[arg(long, value_name = "DIR", default_value = crate::hostfile::DEFAULT_STATE)]
    pub state: PathBuf,
    /// Who speaks HTTPS
    #[arg(long, value_enum, default_value_t)]
    pub https: crate::hostfile::HttpsMode,
    /// The certificate chain, in PEM (--https files)
    #[arg(long, value_name = "FILE")]
    pub cert: Option<PathBuf>,
    /// Its private key, in PEM (--https files)
    #[arg(long, value_name = "FILE")]
    pub key: Option<PathBuf>,
    /// Your mail provider's SMTP server
    #[arg(long, value_name = "HOST")]
    pub smtp: Option<String>,
    /// The account at the mail provider
    #[arg(long, value_name = "USER")]
    pub smtp_user: Option<String>,
    /// The address mails come from (default: apps@<domain>)
    #[arg(long, value_name = "EMAIL")]
    pub smtp_from: Option<String>,
    /// A trust root made elsewhere (`stackforge trust init-root`): no key on this server
    #[arg(long, value_name = "FILE", conflicts_with = "with")]
    pub root: Option<PathBuf>,
    /// Another root to believe too: Forgeron's
    #[arg(long, value_name = "FILE")]
    pub with: Option<PathBuf>,
}

#[derive(Debug, Args)]
pub struct HostInstallArgs {
    /// The .sfb that `stackforge build` wrote
    pub bundle: PathBuf,
    /// The first label of its address (default: the app's name)
    #[arg(long, value_name = "LABEL")]
    pub at: Option<String>,
    /// A destructive migration you accept, by its file name
    #[arg(long, value_name = "MIGRATION")]
    pub confirm_migrations: Vec<String>,
}

#[derive(Debug, Args)]
pub struct HostAppArgs {
    /// The app, by the first label of its address (`notes`)
    pub app: String,
}

#[derive(Debug, Args)]
pub struct HostRemoveArgs {
    #[command(flatten)]
    pub app: HostAppArgs,
    /// How many days its data waits before it is erased; 0 erases it now
    #[arg(long, value_name = "DAYS", default_value_t = 30)]
    pub keep_days: u16,
    /// The app again, to erase it now
    #[arg(long, value_name = "APP")]
    pub confirm: Option<String>,
}

#[derive(Debug, Args)]
pub struct HostPauseArgs {
    #[command(flatten)]
    pub app: HostAppArgs,
    /// Why, for the people of the app and its history; needed to run a version Forgeron stopped
    #[arg(long, short, value_name = "TEXT")]
    pub message: Option<String>,
}

#[derive(Debug, Args)]
pub struct HostHeldMailsArgs {
    #[command(flatten)]
    pub app: HostAppArgs,
    /// What becomes of them (default: say how many wait)
    #[arg(value_enum)]
    pub then: Option<HeldMails>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
pub enum HeldMails {
    Send,
    Drop,
}

impl HeldMails {
    pub const fn word(self) -> &'static str {
        match self {
            Self::Send => "send",
            Self::Drop => "drop",
        }
    }
}

#[derive(Debug, Args)]
pub struct HostRollbackArgs {
    /// The app, by the first label of its address (`notes`)
    pub app: String,
    /// The version to go back to
    pub version: String,
    /// Restore the data from before a destructive migration: what was written since is lost
    #[arg(long)]
    pub restore_data: bool,
}

#[derive(Debug, Args)]
pub struct HostInviteArgs {
    /// Their address
    pub email: String,
    /// A team they join, by id (`admin`)
    #[arg(long)]
    pub team: Vec<String>,
}

#[derive(Debug, Subcommand)]
pub enum TrustCommand {
    /// Draw the Organization's keys and write its trust root
    InitRoot(InitRootArgs),
    /// Seal a bundle with the Organization's key, on a machine that is not the server
    Seal(TrustSealArgs),
}

#[derive(Debug, Args)]
pub struct InitRootArgs {
    /// The Organization's handle
    #[arg(long)]
    pub org: String,
    /// The folder for the root and the keys
    #[arg(long, short, value_name = "DIR")]
    pub out: PathBuf,
    /// Another root to believe too: Forgeron's
    #[arg(long, value_name = "FILE")]
    pub with: Option<PathBuf>,
}

#[derive(Debug, Args)]
pub struct TrustSealArgs {
    /// The .sfb that `stackforge build` wrote
    pub bundle: PathBuf,
    /// The Organization's handle
    #[arg(long)]
    pub org: String,
    /// The folder of its keys (`stackforge trust init-root --out`)
    #[arg(long, value_name = "DIR")]
    pub keys: PathBuf,
    /// Where to write the sealed bundle (default: beside it, `.sealed.sfb`)
    #[arg(long, short)]
    pub out: Option<PathBuf>,
}

#[derive(Debug, Subcommand)]
pub enum OrgCommand {
    /// Create an Organization: its addresses answer at once, its admin is invited by mail
    Create(OrgCreateArgs),
    /// The Organizations your account owns
    List,
    /// The developers whose versions an Organization takes: list them, add one, remove one
    #[command(subcommand)]
    Developers(OrgDevelopersCommand),
    /// Whether development and unsealed versions install in an Organization; `on` or `off` sets it
    DeveloperMode(OrgDeveloperModeArgs),
    /// Isolation mode: only versions Forgeron built install, with no exceptional permission but
    /// those you allow; `on` or `off` sets it
    Isolation(OrgIsolationArgs),
    /// Pause an app of an Organization: nothing of it runs, its data is kept
    Pause(OrgPauseArgs),
    /// Let a paused app run again
    Resume(OrgPauseArgs),
    /// The mails an app wrote before Forgeron stopped it: how many wait, send them or drop them
    HeldMails(OrgHeldMailsArgs),
    /// Remove an app: its address closes and its data waits 30 days, then is erased for good
    Remove(OrgRemoveArgs),
    /// The apps removed from an Organization that can still be put back
    Removed(OrgPlaceArgs),
    /// Put a removed app back, with its data
    PutBack(OrgAppArgs),
    /// How long an app keeps its rows, or set it for one of its tables
    Retention(OrgRetentionArgs),
    /// How long the audit log of the apps is kept, or set it
    AuditRetention(OrgAuditRetentionArgs),
    /// The protected fields the apps ask for, and what was agreed to
    Agreements(OrgPlaceArgs),
    /// Let an app open the protected fields it asks for in a data domain
    Agree(OrgAgreeArgs),
    /// Close them again, at once
    EndAgreement(OrgEndAgreementArgs),
    /// What nothing erases for now: people, and rows of the apps
    Holds(OrgPlaceArgs),
    /// Hold a person or a row, for a dispute say: nothing erases them until you end it
    Hold(OrgHoldArgs),
    /// End a hold
    EndHold(OrgEndHoldArgs),
    /// The copy of all that is held of a person, in every app, in a file
    ExportPerson(OrgExportPersonArgs),
    /// Erase a person for good, from every app and from the Organization
    ErasePerson(OrgErasePersonArgs),
    /// The backups Forgeron Cloud keeps of an Organization: one a night, for 30 days
    Backups(OrgHandleArgs),
    /// Back up an Organization now
    Backup(OrgHandleArgs),
    /// Put an Organization back as a backup holds it: people, apps and data; everyone signs in again
    Restore(OrgRestoreArgs),
}

/// Which instance of the Organization a command is about.
#[derive(Debug, Args)]
pub struct InstanceArg {
    /// The Organization's instance, `main` for its first one (default: the one
    /// `stackforge instance use` picked, or the only one)
    #[arg(long, env = "STACKFORGE_INSTANCE", value_name = "NAME")]
    pub instance: Option<String>,
}

#[derive(Debug, Subcommand)]
pub enum InstanceCommand {
    /// Open an instance beside the main one: its own members, apps, data and backups
    Create(InstanceCreateArgs),
    /// The instances of an Organization and their addresses
    List(OrgArgs),
    /// Pick the instance this project's commands are about; without a name, list them
    Use(InstanceUseArgs),
    /// Erase an instance: its apps, its data and its backups
    Delete(InstanceDeleteArgs),
}

#[derive(Debug, Args)]
pub struct InstanceCreateArgs {
    /// Its name in its addresses, `<app>-<org>--<name>`: 1 to 20 letters and digits
    pub name: String,
    #[command(flatten)]
    pub org: OrgArgs,
    /// Its name, as people read it (default: the one of its addresses)
    #[arg(long = "name", value_name = "TITLE")]
    pub title: Option<String>,
    /// The address of its first admin, who gets the invitation
    #[arg(long)]
    pub admin: String,
}

#[derive(Debug, Args)]
pub struct InstanceUseArgs {
    /// `main`, or the name of another instance
    pub name: Option<String>,
    #[command(flatten)]
    pub org: OrgArgs,
    /// The project folder, if not the current one
    #[arg(long, short = 'C')]
    pub dir: Option<PathBuf>,
}

#[derive(Debug, Args)]
pub struct InstanceDeleteArgs {
    /// The instance's name
    pub name: String,
    #[command(flatten)]
    pub org: OrgArgs,
    /// The name again: nothing of the instance comes back, not even from a backup
    #[arg(long, value_name = "NAME")]
    pub confirm: Option<String>,
}

#[derive(Debug, Args)]
pub struct PromoteArgs {
    /// The app's identifier (default: the project of the current folder)
    pub app: Option<String>,
    /// The instance where the version is live
    #[arg(long, value_name = "INSTANCE")]
    pub from: String,
    /// The instance that gets it
    #[arg(long, value_name = "INSTANCE")]
    pub to: String,
    #[command(flatten)]
    pub org: OrgArgs,
    /// The project folder, if not the current one
    #[arg(long, short = 'C')]
    pub dir: Option<PathBuf>,
    /// A destructive migration you accept, by its file name (once per migration)
    #[arg(long, value_name = "MIGRATION")]
    pub confirm_migrations: Vec<String>,
}

#[derive(Debug, Subcommand)]
pub enum OrgDevelopersCommand {
    /// Who the Organization counts among its developers
    List(OrgArgs),
    /// Vouch for a developer: what they seal for the Organization then installs in it
    Add(OrgDeveloperAddArgs),
    /// Take that back: no new version of theirs installs; those installed keep running
    Remove(OrgDeveloperArgs),
}

#[derive(Debug, Args)]
pub struct OrgArgs {
    /// The Organization (default: your account's only one)
    #[arg(long, env = "STACKFORGE_ORG")]
    pub org: Option<String>,
}

#[derive(Debug, Args)]
pub struct OrgDeveloperArgs {
    /// The developer's handle in Forgeron Cloud
    pub handle: String,
    #[command(flatten)]
    pub org: OrgArgs,
}

#[derive(Debug, Args)]
pub struct OrgDeveloperAddArgs {
    #[command(flatten)]
    pub developer: OrgDeveloperArgs,
    /// They also publish in the Organization's name, once it is in the Developer Program
    #[arg(long)]
    pub publish: bool,
}

#[derive(Debug, Args)]
pub struct OrgIsolationArgs {
    /// Turn it on or off (default: say what it is)
    #[arg(value_enum)]
    pub set: Option<OnOff>,
    /// An exceptional permission it still opens, like feature.voice; repeat it for several
    #[arg(long, value_name = "PERMISSION", requires = "set")]
    pub allow: Vec<String>,
    #[command(flatten)]
    pub org: OrgArgs,
    #[command(flatten)]
    pub instance: InstanceArg,
}

/// One app of an Organization.
#[derive(Debug, Args)]
pub struct OrgAppArgs {
    /// The app, by its id (`acme.crm`)
    pub app: String,
    #[command(flatten)]
    pub org: OrgArgs,
    #[command(flatten)]
    pub instance: InstanceArg,
}

#[derive(Debug, Args)]
pub struct OrgPauseArgs {
    #[command(flatten)]
    pub app: OrgAppArgs,
    /// Why, for the people of the app and its history; needed to run a version Forgeron stopped
    #[arg(long, short, value_name = "TEXT")]
    pub message: Option<String>,
}

#[derive(Debug, Args)]
pub struct OrgRemoveArgs {
    #[command(flatten)]
    pub app: OrgAppArgs,
    /// How many days its data waits before it is erased; 0 erases it now
    #[arg(long, value_name = "DAYS", default_value_t = 30, value_parser = clap::value_parser!(u16).range(0..=365))]
    pub keep_days: u16,
    /// Remove it although other apps call it
    #[arg(long)]
    pub force: bool,
    /// The app's id again; without it, only say what would go
    #[arg(long, value_name = "APP")]
    pub confirm: Option<String>,
}

/// An Organization, and which instance of it.
#[derive(Debug, Args)]
pub struct OrgPlaceArgs {
    #[command(flatten)]
    pub org: OrgArgs,
    #[command(flatten)]
    pub instance: InstanceArg,
}

#[derive(Debug, Args)]
pub struct KeepArgs {
    /// The table to set it for
    #[arg(long, requires = "time")]
    pub table: Option<String>,
    #[command(flatten)]
    pub time: KeepTime,
    /// The table again, when rows would be erased the next night
    #[arg(long, value_name = "TABLE")]
    pub confirm: Option<String>,
}

#[derive(Debug, Args)]
#[group(id = "time", multiple = false, requires = "table")]
pub struct KeepTime {
    /// How many days a row is kept
    #[arg(long, value_parser = clap::value_parser!(u16).range(1..=36_500))]
    pub days: Option<u16>,
    /// Never erase a row for its age
    #[arg(long)]
    pub forever: bool,
    /// What the app asks for
    #[arg(long)]
    pub declared: bool,
}

#[derive(Debug, Args)]
pub struct HostRetentionArgs {
    #[command(flatten)]
    pub app: HostAppArgs,
    #[command(flatten)]
    pub keep: KeepArgs,
}

#[derive(Debug, Args)]
pub struct OrgRetentionArgs {
    #[command(flatten)]
    pub app: OrgAppArgs,
    #[command(flatten)]
    pub keep: KeepArgs,
}

#[derive(Debug, Args)]
pub struct KeepAudit {
    /// How many days an event is kept, 30 at least
    #[arg(long, value_parser = clap::value_parser!(u16).range(30..=36_500))]
    pub days: Option<u16>,
    /// Never erase an event
    #[arg(long, conflicts_with = "days")]
    pub forever: bool,
    /// Go on although events would be erased the next night
    #[arg(long)]
    pub confirm: bool,
}

#[derive(Debug, Args)]
pub struct OrgAuditRetentionArgs {
    #[command(flatten)]
    pub keep: KeepAudit,
    #[command(flatten)]
    pub at: OrgPlaceArgs,
}

#[derive(Debug, Args)]
pub struct AgreementOf {
    /// The app
    pub app: String,
    /// The data domain, as `agreements` shows it (`acme.payroll`)
    #[arg(long)]
    pub domain: String,
}

#[derive(Debug, Args)]
pub struct AgreeArgs {
    #[command(flatten)]
    pub of: AgreementOf,
    /// For how many days; without it, until you end it
    #[arg(long, value_parser = clap::value_parser!(u16).range(1..=36_500))]
    pub days: Option<u16>,
    /// How many rows may be opened in a day, by everybody
    #[arg(long, value_name = "ROWS", value_parser = clap::value_parser!(u32).range(1..=1_000_000))]
    pub per_day: Option<u32>,
}

#[derive(Debug, Args)]
pub struct OrgAgreeArgs {
    #[command(flatten)]
    pub agree: AgreeArgs,
    #[command(flatten)]
    pub at: OrgPlaceArgs,
}

#[derive(Debug, Args)]
pub struct OrgEndAgreementArgs {
    #[command(flatten)]
    pub of: AgreementOf,
    #[command(flatten)]
    pub at: OrgPlaceArgs,
}

#[derive(Debug, Args)]
#[command(group = clap::ArgGroup::new("what").required(true).args(["person", "row"]))]
pub struct HoldTarget {
    /// Who, by address or id (`per_…`): every row that names them, in every app
    pub person: Option<String>,
    /// Or one row: its table and its id (`employees/emp_1`), with --app
    #[arg(long, value_name = "TABLE/ID", value_parser = crate::holds::row, requires = "app")]
    pub row: Option<(String, String)>,
    /// The app of the row
    #[arg(long, requires = "row")]
    pub app: Option<String>,
}

#[derive(Debug, Args)]
pub struct HoldArgs {
    #[command(flatten)]
    pub of: HoldTarget,
    /// Why, for whoever finds it later
    #[arg(long)]
    pub why: String,
}

#[derive(Debug, Args)]
pub struct OrgHoldArgs {
    #[command(flatten)]
    pub hold: HoldArgs,
    #[command(flatten)]
    pub at: OrgPlaceArgs,
}

#[derive(Debug, Args)]
pub struct OrgEndHoldArgs {
    #[command(flatten)]
    pub of: HoldTarget,
    #[command(flatten)]
    pub at: OrgPlaceArgs,
}

#[derive(Debug, Args)]
pub struct ExportPerson {
    /// Who, by address or id (`per_…`)
    pub person: String,
    /// The file to write (default: person.json)
    #[arg(long, short, value_name = "FILE")]
    pub out: Option<PathBuf>,
}

#[derive(Debug, Args)]
pub struct ErasePerson {
    /// Who, by address or id (`per_…`)
    pub person: String,
    /// Go on without the apps that cannot
    #[arg(long)]
    pub force: bool,
    /// Who again; without it, only say what would go
    #[arg(long, value_name = "PERSON")]
    pub confirm: Option<String>,
}

#[derive(Debug, Args)]
pub struct OrgExportPersonArgs {
    #[command(flatten)]
    pub of: ExportPerson,
    #[command(flatten)]
    pub at: OrgPlaceArgs,
}

#[derive(Debug, Args)]
pub struct OrgErasePersonArgs {
    #[command(flatten)]
    pub of: ErasePerson,
    #[command(flatten)]
    pub at: OrgPlaceArgs,
}

#[derive(Debug, Args)]
pub struct OrgHeldMailsArgs {
    #[command(flatten)]
    pub app: OrgAppArgs,
    /// What becomes of them (default: say how many wait)
    #[arg(value_enum)]
    pub then: Option<HeldMails>,
}

#[derive(Debug, Args)]
pub struct OrgDeveloperModeArgs {
    /// Turn it on or off (default: say what it is)
    #[arg(value_enum)]
    pub set: Option<OnOff>,
    #[command(flatten)]
    pub org: OrgArgs,
    #[command(flatten)]
    pub instance: InstanceArg,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
pub enum OnOff {
    On,
    Off,
}

#[derive(Debug, Args)]
pub struct OrgHandleArgs {
    /// The Organization's handle, or the address of one of its instances (`moreau--lyon`)
    pub handle: String,
}

#[derive(Debug, Args)]
pub struct OrgRestoreArgs {
    /// The Organization's handle, or the address of one of its instances (`moreau--lyon`)
    pub handle: String,
    /// The backup to go back to (`stackforge org backups <handle>`)
    pub backup: String,
    /// The handle again: what was written since the backup is undone
    #[arg(long, value_name = "HANDLE")]
    pub confirm: Option<String>,
    /// Do not back up the Organization as it is now first: only when that backup fails
    #[arg(long)]
    pub without_backup: bool,
}

#[derive(Debug, Args)]
pub struct OrgCreateArgs {
    /// Its handle, in its addresses: `<app>.<handle>.<domain>`
    pub handle: String,
    /// Its name, as people read it
    #[arg(long)]
    pub name: String,
    /// The address of its first admin, who gets the invitation
    #[arg(long)]
    pub admin: String,
    /// An image for its icon (PNG, JPEG, WebP or SVG, 256 KB at most): its avatar and the tab icon of its addresses
    #[arg(long, value_name = "FILE")]
    pub icon: Option<std::path::PathBuf>,
}

#[derive(Debug, Subcommand)]
pub enum DeveloperCommand {
    /// Join the Developer Program: your apps can then go to the Marketplace
    Join(JoinArgs),
    /// Ask Forgeron for the Partner badge, given to publishers who maintain their apps well
    Partner(PartnerArgs),
    /// The exceptional permissions Forgeron granted you in advance
    Clearances(ClearancesArgs),
    /// Make a service key for a CI job: it uploads a bundle and has it sealed, nothing else
    Key(KeyArgs),
    /// The service keys of your account
    Keys,
    /// Revoke a service key
    Revoke(RevokeArgs),
}

#[derive(Debug, Args)]
pub struct KeyArgs {
    /// What the key is for, for you (the CI job)
    #[arg(long)]
    pub name: String,
}

#[derive(Debug, Args)]
pub struct RevokeArgs {
    /// The key's id (`stackforge developer keys`)
    pub id: String,
}

#[derive(Debug, Args)]
pub struct JoinArgs {
    /// The publisher's name the Marketplace shows under your apps
    #[arg(long)]
    pub name: String,
    /// Join for this Organization of yours, which then publishes in its own name
    #[arg(long)]
    pub org: Option<String>,
}

#[derive(Debug, Args)]
pub struct PartnerArgs {
    /// Who is behind your apps and how you maintain them: the reviewer reads it
    #[arg(long)]
    pub note: String,
    /// Ask for this Organization of yours
    #[arg(long)]
    pub org: Option<String>,
}

#[derive(Debug, Args)]
pub struct ClearancesArgs {
    /// Write the signed documents to this file, for a server that does not reach Forgeron Cloud
    #[arg(long, value_name = "FILE")]
    pub save: Option<PathBuf>,
}

#[derive(Debug, Args)]
pub struct PublishArgs {
    /// The project folder, if not the current one
    #[arg(long, short = 'C')]
    pub dir: Option<PathBuf>,

    /// A word for you and the reviewer: what this version brings
    #[arg(long, short)]
    pub note: Option<String>,
}

#[derive(Debug, Args)]
pub struct SubmitArgs {
    /// The app's identifier (default: the project of the current folder)
    #[arg(long)]
    pub app: Option<String>,

    /// The project folder, if not the current one
    #[arg(long, short = 'C')]
    pub dir: Option<PathBuf>,

    /// A word for the reviewer: what this version brings, how to try it
    #[arg(long, short)]
    pub note: Option<String>,
}

#[derive(Debug, Args)]
pub struct SealArgs {
    /// The project folder, if not the current one
    #[arg(long, short = 'C')]
    pub dir: Option<PathBuf>,

    /// The .sfb to seal (default: the one `stackforge build` wrote)
    #[arg(long)]
    pub bundle: Option<PathBuf>,

    /// Where to write the sealed bundle (default: next to it, `-sealed.sfb`)
    #[arg(long, short)]
    pub out: Option<PathBuf>,
}

#[derive(Debug, Args)]
pub struct DeployArgs {
    /// The Organization to deploy to (default: your account's only one)
    #[arg(long, env = "STACKFORGE_ORG")]
    pub org: Option<String>,

    #[command(flatten)]
    pub instance: InstanceArg,

    /// The project folder, if not the current one
    #[arg(long, short = 'C')]
    pub dir: Option<PathBuf>,

    /// A word on what this version brings, kept with the deploy
    #[arg(long, short)]
    pub message: Option<String>,

    /// A destructive migration you accept, by its file name (once per migration)
    #[arg(long, value_name = "MIGRATION")]
    pub confirm_migrations: Vec<String>,

    /// Try it now: built on this computer and sealed by you alone, for 7 days at most. The
    /// Organization's owner turns developer mode on first
    #[arg(long, conflicts_with = "built")]
    pub dev: bool,

    /// The digest of the bundle you built yourself (`sha256:…`): Forgeron Cloud rebuilds your
    /// source and goes on only if it gets the same bundle
    #[arg(long, value_name = "DIGEST")]
    pub built: Option<String>,
}

#[derive(Debug, Args)]
pub struct RollbackArgs {
    /// The version to go back to: one the Organization keeps (`stackforge status`)
    pub version: String,

    /// The Organization (default: your account's only one)
    #[arg(long, env = "STACKFORGE_ORG")]
    pub org: Option<String>,

    #[command(flatten)]
    pub instance: InstanceArg,

    /// The project folder, if not the current one
    #[arg(long, short = 'C')]
    pub dir: Option<PathBuf>,

    /// Restore the data from before a destructive migration: what was written since is lost
    #[arg(long)]
    pub restore_data: bool,
}

#[derive(Debug, Args)]
pub struct StatusArgs {
    /// The Organization (default: your account's only one)
    #[arg(long, env = "STACKFORGE_ORG")]
    pub org: Option<String>,

    #[command(flatten)]
    pub instance: InstanceArg,

    /// The project folder, if not the current one
    #[arg(long, short = 'C')]
    pub dir: Option<PathBuf>,
}

#[derive(Debug, Args)]
pub struct VerifyArgs {
    /// A .sfb file, or a version an Organization keeps: `moreau.crm@2.4.0`
    #[arg(value_name = "FILE|APP@VERSION")]
    pub target: String,

    /// The Organization: the one that keeps the version, and the one it must be sealed for
    #[arg(long, env = "STACKFORGE_ORG")]
    pub org: Option<String>,

    #[command(flatten)]
    pub instance: InstanceArg,

    /// The trust root to check the seals against, as a file (default: Forgeron Cloud's)
    #[arg(long, value_name = "FILE")]
    pub root: Option<PathBuf>,
}

#[derive(Debug, Args)]
pub struct LoginArgs {
    /// The name this computer gets in your account (default: its host name)
    #[arg(long)]
    pub name: Option<String>,
}

#[derive(Debug, Subcommand)]
pub enum AuditCommand {
    /// Write the Local Runtime's audit log to a file, its head signed by the instance key
    Export(AuditExportArgs),
    /// Check an export offline: the chain whole, its head signed
    Verify(AuditVerifyArgs),
}

#[derive(Debug, Subcommand)]
pub enum SecretsCommand {
    /// Seal a value read on stdin: an app's secret, or a person's with --person
    Set(SecretsSetArgs),
    /// What is set, when and by whom; never a value
    List(SecretsListArgs),
    /// Remove a value
    Rm(SecretsRmArgs),
}

/// The server the AI is of.
#[derive(Debug, Args)]
pub struct AiWhere {
    /// The state folder of a server on this computer (default: .stackforge/serve; `stackforge
    /// host` keeps its own in /var/lib/stackforge)
    #[arg(long, value_name = "DIR", conflicts_with_all = ["cloud", "org", "instance"])]
    pub state: Option<PathBuf>,

    /// Your Organization on Forgeron Cloud
    #[arg(long)]
    pub cloud: bool,

    /// The Organization on Forgeron Cloud (default: your account's only one)
    #[arg(long, value_name = "HANDLE")]
    pub org: Option<String>,

    /// The instance of that Organization (default: STACKFORGE_INSTANCE, then the one
    /// `stackforge instance use` picked, or the only one)
    #[arg(long, value_name = "NAME")]
    pub instance: Option<String>,
}

#[derive(Debug, Args)]
pub struct AiArgs {
    #[command(subcommand)]
    pub change: Option<AiCommand>,

    /// What was spent in another month (`2026-12`, in UTC)
    #[arg(long, value_name = "MONTH")]
    pub month: Option<String>,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Subcommand)]
pub enum AiCommand {
    /// Let the apps call the models
    On(AiWhere),
    /// Refuse every call to a model
    Off(AiWhere),
    /// Refuse the models whose source is not in Europe, or take them again
    EuropeOnly(AiEuropeArgs),
    /// Add or change who serves models: a provider, or a server that speaks OpenAI's API
    Source(AiSourceArgs),
    /// Name a model for the apps (`fast`, `smart`): who serves it, under which name
    Model(AiModelArgs),
    /// What a month may cost, in US dollars; `none` takes a limit away
    Budget(AiBudgetArgs),
}

#[derive(Debug, Args)]
pub struct MachinesArgs {
    #[command(subcommand)]
    pub change: Option<MachinesCommand>,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Subcommand)]
pub enum MachinesCommand {
    /// Make a machine and its first key, shown once; or without a key, with `--github`
    Create(MachineCreateArgs),
    /// Change what it may do in the apps named; the others stay as they are
    Access(MachineAccessArgs),
    /// Refuse it everywhere at once, its keys kept
    Stop(MachineArgs),
    /// Let a stopped one in again
    Start(MachineArgs),
    /// Remove it and its keys, for good
    Remove(MachineArgs),
    /// Make it another key, shown once, beside those it has
    AddKey(MachineKeyArgs),
    /// End one of its keys at once
    EndKey(MachineEndKeyArgs),
    /// Let a service it runs on (GitHub Actions, GitLab, Microsoft Entra) speak for it: no key
    Trust(MachineTrustArgs),
    /// Stop trusting a service at once, and end the keys given for it
    EndTrust(MachineEndTrustArgs),
}

/// What a machine trusts in place of a key.
#[derive(Debug, Args)]
pub struct TrustWords {
    /// The GitHub repository whose workflows are the machine: `acme/site`
    #[arg(long, value_name = "OWNER/REPO", conflicts_with = "issuer")]
    pub github: Option<String>,

    /// Only the workflows of this branch
    #[arg(long, requires = "github")]
    pub branch: Option<String>,

    /// Only the jobs of this GitHub environment
    #[arg(long, requires = "github")]
    pub environment: Option<String>,

    /// The address of another service that signs tokens (OpenID Connect): `https://gitlab.com`
    #[arg(long, value_name = "URL", requires = "claim")]
    pub issuer: Option<String>,

    /// What the token has to say, word for word, several times: `project_path=acme/site`
    #[arg(long, value_name = "NAME=VALUE")]
    pub claim: Vec<String>,

    /// Whom the token is made for, unless it is the address of the Organization
    #[arg(long)]
    pub audience: Option<String>,
}

#[derive(Debug, Args)]
pub struct MachineTrustArgs {
    /// Its name
    pub name: String,

    #[command(flatten)]
    pub trust: TrustWords,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct MachineEndTrustArgs {
    /// Its name
    pub name: String,

    /// The id of what it trusts, as the list shows it (`trs_…`)
    pub id: String,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct MachineArgs {
    /// Its name
    pub name: String,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct MachineCreateArgs {
    /// Its name (`nightly-export`)
    pub name: String,

    /// An app, by the first label of its address, and the levels it gets there: `notes=read,write`
    #[arg(value_name = "APP=LEVELS")]
    pub access: Vec<String>,

    /// How long its key works (1095 at most)
    #[arg(long, default_value_t = sf_core::access::machine::KEY_DAYS)]
    pub days: u32,

    #[command(flatten)]
    pub trust: TrustWords,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct MachineAccessArgs {
    /// Its name
    pub name: String,

    /// An app and the levels it gets there, in place of those it had: `notes=read,write`; `notes=`
    /// takes the app back
    #[arg(value_name = "APP=LEVELS", required = true)]
    pub access: Vec<String>,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct MachineKeyArgs {
    /// Its name
    pub name: String,

    /// How long the key works (1095 at most)
    #[arg(long, default_value_t = sf_core::access::machine::KEY_DAYS)]
    pub days: u32,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct MachineEndKeyArgs {
    /// Its name
    pub name: String,

    /// The key's id, as the list shows it (`key_…`)
    pub key: String,

    #[command(flatten)]
    pub at: AiWhere,
}

/// Whom a value is for; without one, everyone.
#[derive(Debug, Args)]
#[group(multiple = false)]
pub struct ForArgs {
    /// Only for this team, by id (`finance`)
    #[arg(long)]
    pub team: Option<String>,

    /// Only for this person, by id (`per_…`)
    #[arg(long)]
    pub person: Option<String>,
}

#[derive(Debug, Args)]
pub struct SettingsArgs {
    /// The app, by the first label of its address (`purchases`)
    pub app: String,

    /// Give a setting this value (`approval.above=1000`; JSON for a list or an object)
    #[arg(long, value_name = "NAME=VALUE", conflicts_with_all = ["unset", "order"])]
    pub set: Option<String>,

    /// Nobody may have another value: no team, no person
    #[arg(long, requires = "set", conflicts_with_all = ["team", "person"])]
    pub lock: bool,

    /// Take the value away: the next one that counts does, or the default of the app
    #[arg(long, value_name = "NAME", conflicts_with = "order")]
    pub unset: Option<String>,

    /// Which team counts first for somebody in several (`approval.above=finance,sales`)
    #[arg(long, value_name = "NAME=TEAMS", conflicts_with_all = ["team", "person"])]
    pub order: Option<String>,

    #[command(flatten)]
    pub whom: ForArgs,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct FlagsArgs {
    /// The app, by the first label of its address (`purchases`)
    pub app: String,

    /// Turn a flag on, for everyone unless you say whom
    #[arg(long, value_name = "NAME", conflicts_with_all = ["off", "unset"])]
    pub on: Option<String>,

    /// Turn a flag off; for everyone, whatever a team or a person was given
    #[arg(long, value_name = "NAME", conflicts_with = "unset")]
    pub off: Option<String>,

    /// Take away what was given: the default of the app counts again
    #[arg(long, value_name = "NAME")]
    pub unset: Option<String>,

    /// Open it to this part of the people: 0 to 100, always the same ones
    #[arg(long, requires = "on", conflicts_with_all = ["team", "person"], value_parser = clap::value_parser!(u8).range(0..=100))]
    pub percent: Option<u8>,

    #[command(flatten)]
    pub whom: ForArgs,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct SignInArgs {
    #[command(subcommand)]
    pub change: Option<SignInCommand>,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Subcommand)]
pub enum SignInCommand {
    /// Sign members in with the company's accounts; the client secret is read on stdin
    Company(SignInCompanyArgs),
    /// Leave only the company's accounts, admins aside (`off`: the other ways come back)
    Require(SignInRequireArgs),
    /// Let an assistant the company approves, such as Claude, connect without asking each member
    Assistants(SignInAssistantsArgs),
    /// Let the company's directory add and remove members (SCIM): gives its token, once
    Directory(SignInDirectoryArgs),
    /// Stop signing in with the company's accounts; the members stay
    Remove(SignInRemoveArgs),
}

#[derive(Debug, Args)]
pub struct SignInCompanyArgs {
    /// Who vouches for the people: `https://login.microsoftonline.com/<tenant id>/v2.0`,
    /// `https://accounts.google.com`, `https://example.okta.com`
    pub issuer: String,

    /// The client id of the application you declared there
    #[arg(long, value_name = "ID")]
    pub client_id: String,

    /// Google: the main domain of your Workspace, whose accounts alone sign in
    #[arg(long, value_name = "NAME")]
    pub domain: Option<String>,

    /// What the button says after "Continue with" (default: Microsoft or Google, by the issuer)
    #[arg(long, value_name = "TEXT")]
    pub name: Option<String>,

    /// Never recognize a member by their address: only invitations bring people in
    #[arg(long)]
    pub not_by_address: bool,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct SignInAssistantsArgs {
    /// `off` ends the connections made this way
    #[arg(value_enum)]
    pub set: OnOff,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct SignInDirectoryArgs {
    /// `on` makes a new token, `off` ends it; without either, a new token too
    #[arg(value_enum, default_value = "on")]
    pub set: OnOff,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct SignInRequireArgs {
    #[arg(value_enum)]
    pub set: OnOff,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct SignInRemoveArgs {
    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct WebhooksArgs {
    #[command(subcommand)]
    pub change: Option<WebhooksCommand>,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Subcommand)]
pub enum WebhooksCommand {
    /// Send events of an app to an address; its secret is shown once
    Add(WebhookAddArgs),
    /// Change the events sent to it
    Events(WebhookEventsArgs),
    /// Send nothing there for now
    Stop(WebhookArgs),
    /// Send there again, from the next event on
    Start(WebhookArgs),
    /// Make it another secret, shown once; the one before still signs for a day
    NewSecret(WebhookArgs),
    /// Remove it, for good
    Remove(WebhookArgs),
}

#[derive(Debug, Args)]
pub struct WebhookArgs {
    /// Its id, as the list shows it (`whk_…`)
    pub id: String,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct WebhookAddArgs {
    /// The app, by the first label of its address (`crm`)
    pub app: String,

    /// Where to send them (`https://hooks.example.com/crm`)
    pub url: String,

    /// The events, by name (`deal.won`): those the app marks `webhook: true`
    #[arg(required = true)]
    pub events: Vec<String>,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct WebhookEventsArgs {
    /// Its id, as the list shows it (`whk_…`)
    pub id: String,

    /// The events, in place of those it had
    #[arg(required = true)]
    pub events: Vec<String>,

    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct AiEuropeArgs {
    #[arg(value_enum)]
    pub set: OnOff,
    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
pub enum AiApi {
    Anthropic,
    Openai,
    Mistral,
    /// Any server that speaks OpenAI's chat completions (Ollama, vLLM), with --url
    Compatible,
    /// Nobody: answers made up here, to try an app
    Simulated,
}

#[derive(Debug, Args)]
pub struct AiSourceArgs {
    /// Its name here (`anthropic`)
    pub id: String,
    /// The API it speaks
    #[arg(long, value_enum, required_unless_present = "rm")]
    pub api: Option<AiApi>,
    /// Where it answers (default: the provider's own address)
    #[arg(long)]
    pub url: Option<String>,
    /// It keeps its data in the European Union: you say so, nothing checks it
    #[arg(long)]
    pub europe: bool,
    /// Read its key on stdin; without it, the key it has stays
    #[arg(long)]
    pub key_stdin: bool,
    /// Remove it, with its key and its models
    #[arg(long, conflicts_with_all = ["api", "url", "europe", "key_stdin"])]
    pub rm: bool,
    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct AiModelArgs {
    /// Its name for the apps (`fast`)
    pub name: String,
    /// The source that serves it
    #[arg(required_unless_present = "rm")]
    pub source: Option<String>,
    /// The provider's own name of the model (`claude-haiku-5-5`)
    #[arg(required_unless_present = "rm")]
    pub model: Option<String>,
    /// Its price, in US dollars per million tokens read and written: `1,5`, or `1,5,0.1` with
    /// those read in the provider's cache (default: the price Stackforge knows)
    #[arg(long, value_name = "INPUT,OUTPUT[,CACHED]")]
    pub price: Option<String>,
    /// Remove it
    #[arg(long, conflicts_with_all = ["source", "model", "price"])]
    pub rm: bool,
    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct AiBudgetArgs {
    /// All the apps together
    #[arg(long, value_name = "USD")]
    pub organization: Option<String>,
    /// Each app
    #[arg(long, value_name = "USD")]
    pub app: Option<String>,
    /// Each person
    #[arg(long, value_name = "USD")]
    pub person: Option<String>,
    /// One app, in place of --app: `writer=20`; repeat it for several
    #[arg(long, value_name = "APP=USD")]
    pub only: Vec<String>,
    #[command(flatten)]
    pub at: AiWhere,
}

#[derive(Debug, Args)]
pub struct SecretsSetArgs {
    /// The app, by the first label of its address (`notes`)
    pub app: String,
    /// The secret, as the app declares it (`NOTES_KEY`)
    pub name: String,
    /// A person's own value, by person id (`resources.personSecrets`)
    #[arg(long, value_name = "PERSON")]
    pub person: Option<String>,
    /// The state folder of `stackforge serve` (default: .stackforge/serve)
    #[arg(long, value_name = "DIR")]
    pub state: Option<PathBuf>,
}

#[derive(Debug, Args)]
pub struct SecretsRmArgs {
    /// The app, by the first label of its address (`notes`)
    pub app: String,
    /// The secret (`NOTES_KEY`)
    pub name: String,
    /// A person's own value, by person id
    #[arg(long, value_name = "PERSON")]
    pub person: Option<String>,
    /// The state folder of `stackforge serve` (default: .stackforge/serve)
    #[arg(long, value_name = "DIR")]
    pub state: Option<PathBuf>,
}

#[derive(Debug, Args)]
pub struct SecretsListArgs {
    /// Only this app
    pub app: Option<String>,
    /// The state folder of `stackforge serve` (default: .stackforge/serve)
    #[arg(long, value_name = "DIR")]
    pub state: Option<PathBuf>,
}

#[derive(Debug, Args)]
pub struct AuditExportArgs {
    /// The project folder, if not the current one
    #[arg(long, short = 'C')]
    pub dir: Option<PathBuf>,

    /// Where to write the export (default: .stackforge/audit/<name>.ndjson)
    #[arg(long, short)]
    pub out: Option<PathBuf>,
}

#[derive(Debug, Args)]
pub struct AuditVerifyArgs {
    /// The export to check
    pub file: PathBuf,

    /// The instance's public key: the export must be signed by it
    // A base64url key can start with `-`.
    #[arg(long, allow_hyphen_values = true)]
    pub key: Option<String>,
}

#[derive(Debug, Args)]
pub struct CreateArgs {
    /// The project's folder name, which also names the app: moreau-crm
    pub name: Option<String>,

    /// The template to start from
    #[arg(long, short)]
    pub template: Option<String>,

    /// Who owns the app: `me`, or the handle of your organization
    #[arg(long)]
    pub owner: Option<String>,

    /// Do not install the dependencies
    #[arg(long)]
    pub no_install: bool,

    /// Copy the Stackforge packages of this folder (a checkout's packages/), not those this
    /// version of the CLI carries
    #[arg(long, env = "STACKFORGE_PACKAGES")]
    pub packages: Option<PathBuf>,
}

#[derive(Debug, Args)]
pub struct DevArgs {
    /// The port of the Local Runtime (0 picks a free one)
    #[arg(long, short, default_value_t = 4400)]
    pub port: u16,

    /// The project folder, if not the current one
    #[arg(long, short = 'C')]
    pub dir: Option<PathBuf>,

    /// Act as a person of .stackforge/people.json, with the levels of their teams, or as a
    /// machine with these levels: `machine:read,write`
    #[arg(long = "as", value_name = "PERSON")]
    pub as_person: Option<String>,

    /// Delete the local data first (.stackforge/dev/data): database, files, mails, timers
    #[arg(long)]
    pub reset: bool,
}

#[derive(Debug, Args)]
pub struct JobsArgs {
    #[command(subcommand)]
    pub command: Option<JobsCommand>,

    /// The project folder, if not the current one
    #[arg(long, short = 'C')]
    pub dir: Option<PathBuf>,
}

#[derive(Debug, Subcommand)]
pub enum JobsCommand {
    /// Run a job now: a cron once, or the timers of a schedule that wait for their time
    Run(JobsRunArgs),
}

#[derive(Debug, Args)]
pub struct JobsRunArgs {
    /// The job, as the app declares it: notes.emptyTrash
    pub name: String,

    /// The project folder, if not the current one
    #[arg(long, short = 'C')]
    pub dir: Option<PathBuf>,
}

#[derive(Debug, Subcommand)]
pub enum SimulateCommand {
    /// Make a call of the app fail as in production; without a call, list the failures in force
    Fail(SimulateFailArgs),
    /// Hand the app a webhook, as if its service had sent it; without a name, list its webhooks
    Webhook(SimulateWebhookArgs),
    /// Hand the app a mail, as if someone had written to it; without an address, list its own
    Mail(SimulateMailArgs),
    /// Send back a mail of the app, as the server of its recipient would
    Bounce(SimulateBounceArgs),
}

#[derive(Debug, Args)]
pub struct SimulateMailArgs {
    /// Where it is written to: `support`, `support+paris`, or a whole address the app gave
    #[arg(conflicts_with = "reply")]
    pub to: Option<String>,

    /// Who writes
    #[arg(long, value_name = "ADDRESS")]
    pub from: Option<String>,

    #[arg(long, conflicts_with = "file")]
    pub subject: Option<String>,

    #[arg(long, conflicts_with = "file")]
    pub text: Option<String>,

    /// A file joined to it (again for more)
    #[arg(long, value_name = "FILE", conflicts_with = "file")]
    pub attach: Vec<PathBuf>,

    /// A real mail, saved as .eml
    #[arg(long, value_name = "FILE", requires = "to")]
    pub file: Option<PathBuf>,

    /// Answer a mail the app sent: its id, or `last`
    #[arg(long, value_name = "MAIL")]
    pub reply: Option<String>,

    /// The domain of the sender does not prove the mail
    #[arg(long)]
    pub unverified: bool,

    /// Nobody wrote it: an absence message
    #[arg(long, conflicts_with = "file")]
    pub automatic: bool,

    /// The project folder, if not the current one
    #[arg(long, short = 'C')]
    pub dir: Option<PathBuf>,
}

#[derive(Debug, Args)]
pub struct SimulateBounceArgs {
    /// The mail: its id, or `last`
    pub mail: String,

    /// The recipient whose server refuses it (without it: all of them)
    #[arg(long, value_name = "ADDRESS")]
    pub to: Option<String>,

    /// What the server says
    #[arg(long)]
    pub reason: Option<String>,

    /// It arrived, and the recipient called it spam
    #[arg(long)]
    pub complaint: bool,

    /// The project folder, if not the current one
    #[arg(long, short = 'C')]
    pub dir: Option<PathBuf>,
}

#[derive(Debug, Args)]
pub struct SimulateWebhookArgs {
    /// The name of the trigger
    pub name: Option<String>,

    /// What the service sends, in JSON, or @file.json
    #[arg(long, value_name = "JSON", requires = "name", default_value = "{}")]
    pub data: String,

    /// What happened, in the service's words (without it: the first event the trigger listens to)
    #[arg(long, requires = "name")]
    pub event: Option<String>,

    /// The id of the delivery: the same one sent again starts nothing
    #[arg(long, requires = "name")]
    pub id: Option<String>,

    /// The project folder, if not the current one
    #[arg(long, short = 'C')]
    pub dir: Option<PathBuf>,
}

#[derive(Debug, Args)]
pub struct SimulateFailArgs {
    /// The call, or a family of them: email.send, http.fetch, "kv.*"
    pub call: Option<String>,

    /// What the host answers
    #[arg(long, default_value = "unavailable", value_parser = error_kinds(), requires = "call")]
    pub error: String,

    /// How many calls fail (without it: every one, until --clear)
    #[arg(long, requires = "call", value_parser = clap::value_parser!(u64).range(1..))]
    pub times: Option<u64>,

    /// How many calls go through first
    #[arg(long, requires = "call", default_value_t = 0)]
    pub after: u64,

    /// Only this queue, secret, channel, job, or host name of http.fetch
    #[arg(long, value_name = "NAME", requires = "call")]
    pub on: Option<String>,

    /// The seconds the host says to wait
    #[arg(long, value_name = "SECONDS", requires = "call")]
    pub retry_after: Option<u64>,

    /// The host does the work, and the app does not get its answer
    #[arg(long, requires = "call")]
    pub answer_lost: bool,

    /// End every failure
    #[arg(long, conflicts_with = "call")]
    pub clear: bool,

    /// The project folder, if not the current one
    #[arg(long, short = 'C')]
    pub dir: Option<PathBuf>,
}

fn error_kinds() -> clap::builder::PossibleValuesParser {
    sf_core::host::ErrorKind::ALL
        .iter()
        .map(|kind| kind.as_str())
        .collect::<Vec<_>>()
        .into()
}

#[derive(Debug, Args)]
pub struct ServeArgs {
    /// The project folders of the apps, each at `<app>.<domain>`: catalog/notes catalog/admin
    #[arg(required = true, value_name = "APP_DIR")]
    pub apps: Vec<PathBuf>,

    /// The address of the first admin, put in the admin team on the first start
    #[arg(long, value_name = "EMAIL")]
    pub admin: String,

    /// The name of the Organization, in its pages and mails
    #[arg(long, default_value = "My Organization")]
    pub name: String,

    /// The port of the front door (0 picks a free one)
    #[arg(long, short, default_value_t = 4500)]
    pub port: u16,

    /// The domain the apps answer under; browsers send every `*.localhost` to this computer
    #[arg(long, default_value = "localhost")]
    pub domain: String,

    /// Where the members, the apps' data and the mail are kept (default: .stackforge/serve)
    #[arg(long, value_name = "DIR")]
    pub state: Option<PathBuf>,

    /// The MCP address offers one tool per operation of every app, in place of `search` and
    /// `execute` (code mode)
    #[arg(long)]
    pub classic_mcp: bool,

    /// Rebuild an app when its files change, and serve the new version
    #[arg(long, short)]
    pub watch: bool,
}

#[derive(Debug, Args)]
pub struct BuildArgs {
    /// The project folder, if not the current one
    #[arg(long, short = 'C')]
    pub dir: Option<PathBuf>,

    /// Where to write the .sfb (default: .stackforge/dist/<name>-<version>.sfb)
    #[arg(long, short)]
    pub out: Option<PathBuf>,

    /// Leave the source maps out of the bundle
    #[arg(long)]
    pub no_sourcemap: bool,
}

#[cfg(test)]
mod tests {
    use super::Cli;
    use clap::CommandFactory;

    #[test]
    fn the_command_line_is_consistent() {
        Cli::command().debug_assert();
    }
}
