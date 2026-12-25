//! `stackforge mail`: what an app sent and received, and the addresses the apps of a server no
//! longer write to. Never the content of a mail: the host keeps none.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_serve::smtp;
use sf_term::{Term, pad};

use crate::cli::{BlockedListArgs, BlockedRemoveArgs, InstanceArg, MailListArgs, ServerArgs};
use crate::codes;
use crate::deploy::{Cloud, answer};
use crate::failure::Failure;
use crate::observe::{self, Source, encoded, event, local, shown, text};

/// The most addresses shown.
const BLOCKED: usize = 500;

pub fn list(term: &Term, args: &MailListArgs) -> Result<Exit, Failure> {
    let source = Source::find(term, "mail list", &args.at)?;
    let found = source.mails(args.limit)?;
    let mails = observe::list(&found, "mails");
    let p = term.paint();
    for mail in mails {
        term.event(&event("mail", mail));
        let received = text(mail, "direction") == "received";
        let what = if received {
            format!("at {}", text(mail, "box"))
        } else {
            shown(text(mail, "subject"))
        };
        term.line(&format!(
            "  {}  {} {} {}  {what}",
            p.dim(&local(text(mail, "at"), "%Y-%m-%d %H:%M")),
            pad(text(mail, "status"), 10),
            if received { "from" } else { "to  " },
            pad(&shown(text(mail, "email")), 32),
        ));
        let reason = text(mail, "reason");
        if !reason.is_empty() {
            term.line(&p.dim(&format!("    {}", shown(reason))));
        }
    }
    if mails.is_empty() {
        term.line("  No mail in the last 30 days.");
    }
    Ok(term.end(Exit::Done, json!({ "mails": mails.len() })))
}

/// The server whose list it is.
enum Server {
    Folder(PathBuf),
    Cloud { cloud: Box<Cloud>, path: String },
}

impl Server {
    fn find(term: &Term, command: &str, at: &ServerArgs) -> Result<Self, Failure> {
        let (server, place) = if at.cloud || at.org.is_some() || at.instance.is_some() {
            let cloud = Box::new(Cloud::new()?);
            let instance = InstanceArg {
                instance: at
                    .instance
                    .clone()
                    .or_else(|| std::env::var("STACKFORGE_INSTANCE").ok()),
            };
            let org = crate::instance::target(&cloud, at.org.as_deref(), &instance, None)?.address;
            let path = format!("/v1/orgs/{org}/blocked-mail");
            (Self::Cloud { cloud, path }, org)
        } else {
            let state = at.state.as_deref();
            let state = state.unwrap_or_else(|| Path::new(".stackforge/serve"));
            if !state.is_dir() {
                return Err(Failure::new(
                    Finding::error(
                        codes::IO,
                        format!("No server ran here: there is no {}.", state.display()),
                    )
                    .help("pass its folder with --state, or --cloud for Forgeron Cloud"),
                ));
            }
            (Self::Folder(state.to_owned()), state.display().to_string())
        };
        term.header(command, &format!("in {place}"), json!({ "where": place }));
        Ok(server)
    }
}

fn unreadable(error: &smtp::MailError) -> Failure {
    Failure::new(Finding::error(
        codes::IO,
        format!("Cannot read the mails of the server: {error}"),
    ))
}

pub fn blocked(term: &Term, args: &BlockedListArgs) -> Result<Exit, Failure> {
    let search = args.search.as_deref().unwrap_or_default();
    let found = match Server::find(term, "mail blocked list", &args.at)? {
        Server::Folder(state) => {
            let blocked =
                smtp::read_blocked(&state, search, BLOCKED).map_err(|e| unreadable(&e))?;
            let addresses: Vec<Value> = blocked
                .into_iter()
                .map(|a| {
                    json!({
                        "email": a.email,
                        "why": a.why,
                        "reason": a.reason,
                        "app": a.app,
                        "at": jiff::Timestamp::from_second(a.at).map(|t| t.to_string()).ok(),
                    })
                })
                .collect();
            json!({ "addresses": addresses })
        }
        Server::Cloud { cloud, path } => {
            cloud.get(&format!("{path}?search={}", encoded(search)))?
        }
    };
    let addresses = observe::list(&found, "addresses");
    let p = term.paint();
    for address in addresses {
        term.event(&event("blocked", address));
        term.line(&format!(
            "  {} {} {}",
            pad(&shown(text(address, "email")), 34),
            pad(text(address, "why"), 11),
            p.dim(&format!(
                "{}, by {}",
                local(text(address, "at"), "%Y-%m-%d"),
                text(address, "app")
            )),
        ));
        let reason = text(address, "reason");
        if !reason.is_empty() {
            term.line(&p.dim(&format!("    {}", shown(reason))));
        }
    }
    if addresses.is_empty() {
        term.line("  No address is blocked.");
    } else {
        term.next(
            "stackforge mail blocked remove <address>",
            "to let the apps write to it again",
        );
    }
    Ok(term.end(Exit::Done, json!({ "addresses": addresses.len() })))
}

pub fn unblock(term: &Term, args: &BlockedRemoveArgs) -> Result<Exit, Failure> {
    let unblocked = match Server::find(term, "mail blocked remove", &args.at)? {
        Server::Folder(state) => smtp::unblock(&state, &args.email).map_err(|e| unreadable(&e))?,
        Server::Cloud { cloud, path } => {
            let path = format!("{path}/{}", encoded(&args.email));
            let (status, body) = cloud.raw("DELETE", &path, &[], "application/json")?;
            answer(status, &body)?.get("unblocked") == Some(&Value::Bool(true))
        }
    };
    term.line(&if unblocked {
        format!("  The apps may write to {} again.", args.email)
    } else {
        format!("  {} was not blocked.", args.email)
    });
    Ok(term.end(Exit::Done, json!({ "unblocked": unblocked })))
}
