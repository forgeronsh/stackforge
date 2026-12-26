//! `stackforge mail`: what an app sent and received, and the addresses the apps of a server no
//! longer write to. Never the content of a mail: the host keeps none.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_serve::hub;
use sf_serve::smtp;
use sf_term::{Term, pad};

use crate::cli::{
    BlockedListArgs, BlockedRemoveArgs, InstanceArg, MailListArgs, MailTestArgs, NoticesArgs,
    SenderArgs, SenderSetArgs, ServerArgs,
};
use crate::codes;
use crate::deploy::{Cloud, answer};
use crate::failure::Failure;
use crate::instance::target;
use crate::observe::{self, Source, encoded, event, local, shown, text};
use crate::secrets::value_on_stdin;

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
pub(crate) enum Server {
    Folder(PathBuf),
    Cloud { cloud: Box<Cloud>, path: String },
}

impl Server {
    /// `what` is the list, as the API of Forgeron Cloud names it.
    pub(crate) fn find(
        term: &Term,
        command: &str,
        what: &str,
        at: &ServerArgs,
    ) -> Result<Self, Failure> {
        let (server, place) = if at.cloud || at.org.is_some() || at.instance.is_some() {
            let cloud = Box::new(Cloud::new()?);
            let instance = InstanceArg {
                instance: at
                    .instance
                    .clone()
                    .or_else(|| std::env::var("STACKFORGE_INSTANCE").ok()),
            };
            let org = target(&cloud, at.org.as_deref(), &instance, None)?.address;
            let path = format!("/v1/orgs/{org}/{what}");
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
    let found = match Server::find(term, "mail blocked list", "blocked-mail", &args.at)? {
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
    let unblocked = match Server::find(term, "mail blocked remove", "blocked-mail", &args.at)? {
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

/// How a person reads a choice.
fn when(mail: &str) -> &str {
    match mail {
        "wait" => "if unread after 5 minutes",
        "now" => "at once",
        other => other,
    }
}

pub fn notices(term: &Term, args: &NoticesArgs) -> Result<Exit, Failure> {
    let NoticesArgs {
        mail,
        app,
        message,
        at,
    } = args;
    if let Some(name) = message.as_deref().filter(|name| !hub::is_message(name)) {
        return Err(Failure::new(Finding::error(
            codes::BAD_NAME,
            format!("`{name}` is not the name of a message."),
        )));
    }
    let chosen = mail.as_deref().filter(|mail| *mail != "default");
    let found = match Server::find(term, "mail notices", "message-mail", at)? {
        Server::Folder(state) => {
            if let Some(app) = app {
                observe::label(app)?;
                if !state.join("apps").join(app).is_dir() {
                    return Err(Failure::new(Finding::error(
                        codes::IO,
                        format!("There is no app {app} in {}.", state.display()),
                    )));
                }
            }
            let change = mail.is_some().then_some(hub::Imposed {
                app: app.as_deref(),
                message: message.as_deref(),
                mail: chosen,
            });
            hub::imposed_mail(&state, change).map_err(|e| {
                Failure::new(Finding::error(
                    codes::IO,
                    format!("Cannot read the members of the server: {e}"),
                ))
            })?
        }
        Server::Cloud { cloud, path } => {
            if mail.is_some() {
                let given = json!({ "app": app, "message": message, "mail": chosen });
                cloud.post_ok(&path, &given)?
            } else {
                cloud.get(&path)?
            }
        }
    };
    let choices = observe::list(&found, "choices");
    let p = term.paint();
    let named = |item: &Value| match (text(item, "app"), text(item, "message")) {
        ("", _) => "every app".to_owned(),
        (app, "") => app.to_owned(),
        (app, message) => format!("{app} {message}"),
    };
    for choice in choices {
        term.event(&event("choice", choice));
        term.line(&format!(
            "  {} {}",
            pad(&named(choice), 34),
            when(text(choice, "mail"))
        ));
    }
    if choices.is_empty() {
        term.line(
            "  Nothing is imposed: a mail leaves if its notification is still unread after 5 \
             minutes, unless the person chose otherwise.",
        );
    }
    let messages = observe::list(&found, "messages");
    for message in messages {
        term.event(&event("message", message));
        if !choices.iter().any(|choice| named(choice) == named(message)) {
            term.line(&format!(
                "  {} {}",
                pad(&named(message), 34),
                p.dim("each person chooses")
            ));
        }
    }
    Ok(term.end(
        Exit::Done,
        json!({ "choices": choices.len(), "messages": messages.len() }),
    ))
}

/// An app of Forgeron Cloud, and where the API speaks of it.
fn app_of(
    term: &Term,
    command: &str,
    app: &str,
    org: Option<&str>,
    instance: &InstanceArg,
) -> Result<(Cloud, String), Failure> {
    observe::label(app)?;
    let cloud = Cloud::new()?;
    let org = target(&cloud, org, instance, None)?.address;
    term.header(
        command,
        &format!("{app} in {org}"),
        json!({ "app": app, "where": org }),
    );
    let base = format!("/v1/orgs/{org}/apps/{app}");
    Ok((cloud, base))
}

fn sender_line(sender: &Value) -> String {
    format!(
        "  From {}, through {}:{} as {}.",
        shown(text(sender, "email")),
        text(sender, "host"),
        sender.get("port").and_then(Value::as_u64).unwrap_or(0),
        shown(text(sender, "user")),
    )
}

/// `smtp.example.com:587`; the port is 587 when it is not said.
fn server_of(smtp: &str) -> Result<(&str, u16), Failure> {
    let (host, port) = smtp.rsplit_once(':').unwrap_or((smtp, "587"));
    match port.parse() {
        Ok(port @ (465 | 587)) if !host.is_empty() => Ok((host, port)),
        _ => Err(Failure::new(
            Finding::error(codes::USAGE, format!("`{smtp}` is not a mail server."))
                .help("write its name and its port, 465 or 587: smtp.example.com:587"),
        )),
    }
}

pub fn set_sender(term: &Term, args: &SenderSetArgs) -> Result<Exit, Failure> {
    let (host, port) = server_of(&args.smtp)?;
    let password = value_on_stdin(
        "printf %s \"$PASSWORD\" | stackforge mail sender set support@example.com --app helpdesk \
         --smtp smtp.example.com:587",
    )?;
    let SenderArgs { app, org, instance } = &args.at;
    let (cloud, base) = app_of(term, "mail sender set", app, org.as_deref(), instance)?;
    let sender = json!({
        "email": args.email,
        "host": host,
        "port": port,
        "user": args.user.as_deref().unwrap_or(&args.email),
        "password": password,
    });
    let set = cloud.post_ok(&format!("{base}/mail-sender"), &sender)?;
    let set = set.get("sender").unwrap_or(&Value::Null);
    term.line(&sender_line(set));
    term.next(
        &format!("stackforge mail test {app} --to <your address>"),
        "to send a first mail",
    );
    Ok(term.end(Exit::Done, json!({ "sender": set })))
}

pub fn show_sender(term: &Term, args: &SenderArgs) -> Result<Exit, Failure> {
    let org = args.org.as_deref();
    let (cloud, base) = app_of(term, "mail sender show", &args.app, org, &args.instance)?;
    let found = cloud.get(&format!("{base}/mail-sender"))?;
    let sender = found.get("sender").unwrap_or(&Value::Null);
    term.line(&if sender.is_null() {
        "  From the platform's address.".to_owned()
    } else {
        sender_line(sender)
    });
    Ok(term.end(Exit::Done, json!({ "sender": sender })))
}

pub fn remove_sender(term: &Term, args: &SenderArgs) -> Result<Exit, Failure> {
    let org = args.org.as_deref();
    let (cloud, base) = app_of(term, "mail sender remove", &args.app, org, &args.instance)?;
    let path = format!("{base}/mail-sender");
    let (status, body) = cloud.raw("DELETE", &path, &[], "application/json")?;
    answer(status, &body)?;
    term.line("  From the platform's address again. The password is erased.");
    Ok(term.end(Exit::Done, json!({ "sender": null })))
}

/// What an admin does about each step where a mail stops.
fn advice(step: &str) -> &'static str {
    match step {
        "setup" => "`stackforge mail sender set` gives the app a mail server",
        "connect" => "check the name and the port of the mail server",
        "tls" => "the server must encrypt: on port 465, or with STARTTLS on port 587",
        "account" => {
            "check the account and its password; Microsoft 365 and Google may ask their admin to \
             allow sending with a password (SMTP AUTH, app passwords)"
        }
        "sender" => "the mail account must have the right to write from this address",
        "recipient" => "check the address; `stackforge mail blocked list` shows the blocked ones",
        _ => "the server's answer says why",
    }
}

pub fn test(term: &Term, args: &MailTestArgs) -> Result<Exit, Failure> {
    let org = args.org.as_deref();
    let (cloud, base) = app_of(term, "mail test", &args.app, org, &args.instance)?;
    let step = term.step("Send", &format!("one mail to {}", args.to));
    let tested = cloud.post_ok(&format!("{base}/mail-tests"), &json!({ "to": args.to }))?;
    let from = shown(text(&tested, "from"));
    if tested.get("sent") == Some(&Value::Bool(true)) {
        term.ok(step, &format!("from {from}"));
        return Ok(term.end(Exit::Done, json!({ "sent": true, "from": from })));
    }
    let stopped = text(&tested, "step");
    let reason = shown(text(&tested, "reason"));
    term.fail(step, stopped);
    Err(Failure::new(
        Finding::error(
            codes::MAIL_STOPPED,
            format!("The mail did not leave: {reason}"),
        )
        .help(advice(stopped)),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mail_server_is_a_name_and_a_port_of_submission() {
        assert_eq!(server_of("smtp.acme.fr").unwrap(), ("smtp.acme.fr", 587));
        assert_eq!(
            server_of("smtp.acme.fr:465").unwrap(),
            ("smtp.acme.fr", 465)
        );
        for wrong in ["smtp.acme.fr:25", ":587", "smtp.acme.fr:"] {
            assert!(server_of(wrong).is_err(), "{wrong}");
        }
    }
}
