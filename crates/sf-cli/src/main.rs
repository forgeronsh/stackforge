//! The command line: `stackforge`.
//!
//! Arguments, dispatch, printing and exit codes. The work itself is in the crates it calls:
//! the Static Analyser (sf-analyze), the build worker (sf-worker), the bundle (sf-bundle) and the
//! Local Runtime (sf-serve).

mod agent;
mod agreements;
mod ai;
mod audit;
mod build;
mod chat;
mod cli;
mod codes;
mod create;
mod deploy;
mod dev;
mod domain;
mod failure;
mod holds;
mod host;
mod hostfile;
mod identity;
mod instance;
mod jobs;
mod machines;
mod mail;
mod observe;
mod org;
mod org_place;
mod person;
mod pipeline;
mod project;
mod retention;
mod runtime;
mod sandbox;
mod seal;
mod secrets;
mod serve;
mod settings;
mod sign_in;
mod simulate;
mod sms;
mod submit;
mod template;
mod types;
mod verify;
mod watch;
mod webhooks;

use std::process::ExitCode;

use clap::Parser;
use sf_core::exit::Exit;
use sf_term::{Mode, Term};

use crate::cli::{
    AuditCommand, BlockedCommand, Cli, Command, DeveloperCommand, InstanceCommand, MailCommand,
    OrgCommand, SecretsCommand, SenderCommand, TrustCommand,
};
use crate::failure::Failure;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    let cli = match Cli::try_parse_from(&args) {
        Ok(cli) => cli,
        Err(error) => return ExitCode::from(usage(&args, &error)),
    };
    let term = Term::new(Mode::detect(cli.json, cli.no_color));
    let result = match cli.command {
        Command::Create(args) => create::run(&term, &args, cli.yes),
        Command::Dev(args) => dev::run(&term, &args, cli.verbose),
        Command::Jobs(args) => jobs::run(&term, &args),
        Command::Simulate(command) => simulate::run(&term, &command),
        Command::Build(args) => build::run(&term, &args),
        Command::Agent(args) => agent::run(&term, &args),
        Command::Serve(args) => serve::run(&term, &args),
        Command::Host(args) => host::run(&term, &args),
        Command::Trust(TrustCommand::InitRoot(args)) => seal::run_init_root(&term, &args),
        Command::Trust(TrustCommand::Seal(args)) => seal::run_seal(&term, &args),
        Command::Logs(args) => observe::logs(&term, &args),
        Command::Metrics(args) => observe::metrics(&term, &args),
        Command::Errors(args) => observe::errors(&term, &args),
        Command::Quotas(args) => observe::quotas(&term, &args),
        Command::Embeds(args) => observe::embeds(&term, &args),
        Command::Mail(MailCommand::List(args)) => mail::list(&term, &args),
        Command::Mail(MailCommand::Blocked(BlockedCommand::List(args))) => {
            mail::blocked(&term, &args)
        }
        Command::Mail(MailCommand::Blocked(BlockedCommand::Remove(args))) => {
            mail::unblock(&term, &args)
        }
        Command::Mail(MailCommand::Sender(SenderCommand::Set(args))) => {
            mail::set_sender(&term, &args)
        }
        Command::Mail(MailCommand::Sender(SenderCommand::Show(args))) => {
            mail::show_sender(&term, &args)
        }
        Command::Mail(MailCommand::Sender(SenderCommand::Remove(args))) => {
            mail::remove_sender(&term, &args)
        }
        Command::Mail(MailCommand::Test(args)) => mail::test(&term, &args),
        Command::Mail(MailCommand::Notices(args)) => mail::notices(&term, &args),
        Command::Chat(command) => chat::run(&term, &command),
        Command::Sms(command) => sms::run(&term, &command),
        Command::Domain(command) => domain::run(&term, &command),
        Command::Audit(AuditCommand::Export(args)) => audit::export(&term, &args),
        Command::Audit(AuditCommand::Verify(args)) => audit::verify(&term, &args),
        Command::Secrets(SecretsCommand::Set(args)) => secrets::set(&term, &args),
        Command::Secrets(SecretsCommand::List(args)) => secrets::list(&term, &args),
        Command::Secrets(SecretsCommand::Rm(args)) => secrets::rm(&term, &args),
        Command::Ai(args) => ai::run(&term, &args),
        Command::Machines(args) => machines::run(&term, &args),
        Command::SignIn(args) => sign_in::run(&term, &args),
        Command::Webhooks(args) => webhooks::run(&term, &args),
        Command::Settings(args) => settings::settings(&term, &args),
        Command::Flags(args) => settings::flags(&term, &args),
        Command::Login(args) => identity::login(&term, &args),
        Command::Whoami => identity::whoami(&term),
        Command::Logout => identity::logout(&term),
        Command::Org(OrgCommand::Create(args)) => org::create(&term, &args),
        Command::Org(OrgCommand::List) => org::list(&term),
        Command::Org(OrgCommand::Developers(command)) => org::developers(&term, &command),
        Command::Org(OrgCommand::DeveloperMode(args)) => org::developer_mode(&term, &args),
        Command::Org(OrgCommand::Isolation(args)) => org::isolation(&term, &args),
        Command::Org(OrgCommand::Pause(args)) => org::pause(&term, &args, true),
        Command::Org(OrgCommand::Resume(args)) => org::pause(&term, &args, false),
        Command::Org(OrgCommand::HeldMails(args)) => org::held_mails(&term, &args),
        Command::Org(OrgCommand::Remove(args)) => org::remove(&term, &args),
        Command::Org(OrgCommand::Removed(args)) => org::removed(&term, &args),
        Command::Org(OrgCommand::PutBack(args)) => org::put_back(&term, &args),
        Command::Org(OrgCommand::Retention(args)) => retention::org(&term, &args),
        Command::Org(OrgCommand::Agreements(args)) => agreements::org_list(&term, &args),
        Command::Org(OrgCommand::Agree(args)) => agreements::org_agree(&term, &args),
        Command::Org(OrgCommand::EndAgreement(args)) => agreements::org_end(&term, &args),
        Command::Org(OrgCommand::AuditRetention(args)) => retention::org_audit(&term, &args),
        Command::Org(OrgCommand::Holds(at)) => holds::org_list(&term, &at),
        Command::Org(OrgCommand::Hold(args)) => holds::org_hold(&term, &args),
        Command::Org(OrgCommand::EndHold(args)) => holds::org_end(&term, &args),
        Command::Org(OrgCommand::ExportPerson(args)) => person::org_export(&term, &args),
        Command::Org(OrgCommand::ErasePerson(args)) => person::org_erase(&term, &args),
        Command::Org(OrgCommand::Backups(args)) => org::backups(&term, &args),
        Command::Org(OrgCommand::Backup(args)) => org::backup(&term, &args),
        Command::Org(OrgCommand::Restore(args)) => org::restore(&term, &args),
        Command::Instance(InstanceCommand::Create(args)) => instance::create(&term, &args),
        Command::Instance(InstanceCommand::List(args)) => instance::list(&term, &args),
        Command::Instance(InstanceCommand::Use(args)) => instance::choose(&term, &args),
        Command::Instance(InstanceCommand::Delete(args)) => instance::delete(&term, &args),
        Command::Promote(args) => deploy::promote(&term, &args),
        Command::Deploy(args) => deploy::run(&term, &args, cli.verbose),
        Command::Rollback(args) => deploy::rollback(&term, &args),
        Command::Status(args) => deploy::status(&term, &args),
        Command::Verify(args) => verify::run(&term, &args, cli.verbose),
        Command::Developer(DeveloperCommand::Join(args)) => submit::join(&term, &args),
        Command::Developer(DeveloperCommand::Partner(args)) => submit::partner(&term, &args),
        Command::Developer(DeveloperCommand::Clearances(args)) => submit::clearances(&term, &args),
        Command::Developer(DeveloperCommand::Key(args)) => submit::key(&term, &args),
        Command::Developer(DeveloperCommand::Keys) => submit::keys(&term),
        Command::Developer(DeveloperCommand::Revoke(args)) => submit::revoke(&term, &args),
        Command::Publish(args) => submit::publish(&term, &args),
        Command::Submit(args) => submit::submit(&term, &args),
        Command::Seal(args) => submit::seal(&term, &args),
        Command::Submissions => submit::list(&term),
        Command::Sandbox(args) => sandbox::run(&args),
    };
    let exit = match result {
        Ok(exit) => exit,
        Err(failure) => report(&term, &failure),
    };
    ExitCode::from(exit.code())
}

/// Prints a failure: the diagnostic, then the `end` event.
fn report(term: &Term, failure: &Failure) -> Exit {
    if !failure.quiet {
        term.line("");
        for (finding, source) in &failure.before {
            term.diagnostic(finding, source.as_deref());
        }
        term.diagnostic(&failure.finding, failure.source.as_deref());
    }
    term.end(
        failure.exit,
        serde_json::json!({ "code": failure.finding.code }),
    )
}

/// A wrong command line. `--help` and `--version` are not failures: clap prints them.
fn usage(args: &[String], error: &clap::Error) -> u8 {
    use clap::error::ErrorKind;
    match error.kind() {
        ErrorKind::DisplayHelp
        | ErrorKind::DisplayVersion
        | ErrorKind::DisplayHelpOnMissingArgumentOrSubcommand => {
            // The help itself is the answer; a closed stdout is not worth reporting.
            let _printed = error.print();
            return if error.kind() == ErrorKind::DisplayHelpOnMissingArgumentOrSubcommand {
                Exit::Usage.code()
            } else {
                Exit::Done.code()
            };
        }
        _ => {}
    }
    let json = args.iter().any(|a| a == "--json");
    let no_color = args.iter().any(|a| a == "--no-color");
    let term = Term::new(Mode::detect(json, no_color));
    let failure = Failure::usage(error);
    term.diagnostic(&failure.finding, None);
    term.end(Exit::Usage, serde_json::json!({ "code": codes::USAGE }))
        .code()
}
