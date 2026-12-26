//! `stackforge sms`: the Organization's own account at OVHcloud or Twilio, through which the apps
//! send their text messages. Its secret is read on stdin, sealed in the Vault, and never shown.

use std::path::Path;

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_serve::sms::{self, Account, SmsError};
use sf_serve::vault::Vault;
use sf_term::{Term, pad};

use crate::cli::{SmsCommand, SmsConnectArgs, SmsLimitArgs, SmsListArgs, SmsTestArgs};
use crate::codes;
use crate::deploy::answer;
use crate::failure::Failure;
use crate::mail::Server;
use crate::observe::{self, event, local, shown, text};
use crate::secrets::{BY, value_on_stdin, vault_failure};

/// The messages of each app shown, latest first.
const MESSAGES: usize = 50;
/// The most an app may be let send in a month.
const MOST: i64 = 1_000_000;

pub fn run(term: &Term, command: &SmsCommand) -> Result<Exit, Failure> {
    match command {
        SmsCommand::Connect(args) => connect(term, args),
        SmsCommand::List(args) => list(term, args),
        SmsCommand::Limit(args) => limit(term, args),
        SmsCommand::Test(args) => test(term, args),
        SmsCommand::Disconnect(args) => disconnect(term, args),
    }
}

fn usage(what: impl Into<String>, help: &str) -> Failure {
    Failure::new(Finding::error(codes::USAGE, what).help(help))
}

fn open(state: &Path) -> Result<Vault, Failure> {
    Vault::open(state).map_err(|e| vault_failure(state, &e))
}

/// Changes the settings of the server of a folder.
fn change(state: &Path, how: impl FnOnce(&mut sms::Settings)) -> Result<(), Failure> {
    let vault = open(state)?;
    let failed = |e| vault_failure(state, &e);
    let mut settings = sms::Settings::read(&vault).map_err(failed)?;
    how(&mut settings);
    settings.save(&vault, BY).map_err(failed)
}

/// How a person calls a provider.
fn called(provider: &str) -> &'static str {
    if provider == "ovh" {
        "OVHcloud"
    } else {
        "Twilio"
    }
}

fn connect(term: &Term, args: &SmsConnectArgs) -> Result<Exit, Failure> {
    if let Some(wrong) = args.countries.iter().find(|c| !sms::is_prefix(c)) {
        return Err(usage(
            format!("`{wrong}` is not how the numbers of a country start."),
            "--country +33 for France, +32 for Belgium",
        ));
    }
    let server = Server::find(term, "sms connect", "sms", &args.at)?;
    let provider = &args.provider;
    let secret = value_on_stdin(&format!(
        "printf %s \"$SECRET\" | stackforge sms connect {provider} --account … --key … --sender …"
    ))?;
    let given = if provider == "ovh" {
        json!({
            "provider": provider,
            "service": args.account,
            "application": args.key,
            "consumer": args.consumer,
            "secret": secret,
            "sender": args.sender,
        })
    } else {
        json!({
            "provider": provider,
            "account": args.account,
            "key": args.key,
            "secret": secret,
            "sender": args.sender,
        })
    };
    // Checked here too: a wrong one is told before it goes anywhere.
    let account = Account::read(&given).ok_or_else(|| {
        usage(
            format!("This is not an account of {}.", called(provider)),
            "at OVHcloud: --account sms-ab12345-1, --key and --consumer from the page where you \
             create a token; at Twilio: --account AC…, --key SK…; --sender has 3 to 11 letters \
             and digits",
        )
    })?;
    match server {
        Server::Folder(state) => change(&state, |settings| {
            settings.account = Some(account);
            settings.prefixes.clone_from(&args.countries);
        })?,
        Server::Cloud { cloud, path } => {
            cloud.post_ok(
                &path,
                &json!({ "account": given, "prefixes": args.countries }),
            )?;
        }
    }
    let countries = args.countries.join(", ");
    term.line(&format!(
        "  The text messages leave from {} at {}, to {countries}.",
        args.sender,
        called(provider)
    ));
    term.next(
        "stackforge sms test +33612345678",
        "to send a first one, to your own number",
    );
    Ok(term.end(
        Exit::Done,
        json!({ "provider": provider, "sender": args.sender, "countries": args.countries }),
    ))
}

fn disconnect(term: &Term, args: &SmsListArgs) -> Result<Exit, Failure> {
    match Server::find(term, "sms disconnect", "sms", &args.at)? {
        Server::Folder(state) => change(&state, |settings| settings.account = None)?,
        Server::Cloud { cloud, path } => {
            let (status, body) = cloud.raw("DELETE", &path, &[], "application/json")?;
            answer(status, &body)?;
        }
    }
    term.line(
        "  No text message leaves any more. The account is erased here; its key still works \
         until you remove it at the provider.",
    );
    Ok(term.end(Exit::Done, json!({ "connected": false })))
}

fn unreadable(error: &SmsError) -> Failure {
    Failure::new(Finding::error(codes::IO, error.to_string()))
}

/// The settings of a server and what its apps sent, as the API of Forgeron Cloud gives them.
fn read(state: &Path) -> Result<Value, Failure> {
    let settings = sms::Settings::read(&open(state)?).map_err(|e| vault_failure(state, &e))?;
    let mut names: Vec<String> = std::fs::read_dir(state.join("apps"))
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .collect();
    names.sort_unstable();
    let mut apps = Vec::new();
    for app in names {
        let (used, messages) = sms::read(state, &app, MESSAGES).map_err(|e| unreadable(&e))?;
        if messages.is_empty() && !settings.apps.contains_key(&app) {
            continue;
        }
        let messages: Vec<Value> = messages
            .into_iter()
            .map(|m| {
                json!({
                    "id": m.id,
                    "number": m.number,
                    "tag": m.tag,
                    "at": jiff::Timestamp::from_millisecond(m.at).map(|t| t.to_string()).ok(),
                    "status": m.status,
                    "parts": m.parts,
                    "reason": m.reason,
                })
            })
            .collect();
        let limit = settings.limit_of(&app);
        apps.push(json!({ "app": app, "limit": limit, "used": used, "messages": messages }));
    }
    let account = settings
        .account
        .as_ref()
        .map(|a| json!({ "provider": a.provider(), "sender": a.sender() }));
    Ok(json!({
        "account": account,
        "prefixes": settings.prefixes,
        "limit": settings.limit,
        "apps": apps,
    }))
}

fn list(term: &Term, args: &SmsListArgs) -> Result<Exit, Failure> {
    let found = match Server::find(term, "sms list", "sms", &args.at)? {
        Server::Folder(state) => read(&state)?,
        Server::Cloud { cloud, path } => cloud.get(&path)?,
    };
    let p = term.paint();
    let account = found.get("account").filter(|a| a.is_object());
    let number = |of: &Value, key: &str| of.get(key).and_then(Value::as_i64).unwrap_or_default();
    if let Some(account) = account {
        let countries: Vec<&str> = observe::list(&found, "prefixes")
            .iter()
            .filter_map(Value::as_str)
            .collect();
        term.line(&format!(
            "  {} at {}, to {}, {} a month for each app",
            text(account, "sender"),
            called(text(account, "provider")),
            countries.join(", "),
            number(&found, "limit"),
        ));
    } else {
        term.line("  No account is connected: what the apps send is lost.");
        term.next(
            "stackforge sms connect ovh --help",
            "to connect yours, at OVHcloud or Twilio",
        );
    }
    let apps = observe::list(&found, "apps");
    for app in apps {
        term.event(&event("app", app));
        term.line("");
        term.line(&format!(
            "  {} {}",
            pad(text(app, "app"), 20),
            p.dim(&format!(
                "{} of {} this month",
                number(app, "used"),
                number(app, "limit")
            )),
        ));
        for message in observe::list(app, "messages") {
            term.line(&format!(
                "    {}  {} {} {}",
                p.dim(&local(text(message, "at"), "%Y-%m-%d %H:%M")),
                pad(text(message, "status"), 10),
                pad(text(message, "number"), 16),
                text(message, "tag"),
            ));
            let reason = text(message, "reason");
            if !reason.is_empty() {
                term.line(&p.dim(&format!("      {}", why(&shown(reason)))));
            }
        }
    }
    Ok(term.end(
        Exit::Done,
        json!({ "connected": account.is_some(), "limit": found.get("limit"), "apps": apps.len() }),
    ))
}

fn limit(term: &Term, args: &SmsLimitArgs) -> Result<Exit, Failure> {
    let SmsLimitArgs { limit, app, at } = args;
    let chosen = if limit == "default" {
        None
    } else {
        let read = limit.parse().ok().filter(|n| (0..=MOST).contains(n));
        Some(read.ok_or_else(|| {
            usage(
                format!("`{limit}` is not a number of messages a month."),
                "a number up to 1000000, or `default`",
            )
        })?)
    };
    match Server::find(term, "sms limit", "sms", at)? {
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
            change(&state, |settings| match (app, chosen) {
                (None, _) => settings.limit = chosen.unwrap_or(sms::LIMIT),
                (Some(app), Some(limit)) => {
                    settings.apps.insert(app.clone(), limit);
                }
                (Some(app), None) => {
                    settings.apps.remove(app);
                }
            })?;
        }
        Server::Cloud { cloud, path } => {
            cloud.post_ok(
                &format!("{path}/limits"),
                &json!({ "app": app, "limit": chosen }),
            )?;
        }
    }
    let who = app.as_deref().unwrap_or("each app");
    term.line(&match (chosen, app) {
        (Some(limit), _) => format!("  {who} may send {limit} text messages a month."),
        (None, None) => format!("  {who} may send {} text messages a month.", sms::LIMIT),
        (None, Some(_)) => format!("  {who} has the limit of every app again."),
    });
    Ok(term.end(Exit::Done, json!({ "app": app, "limit": chosen })))
}

/// What a reason of ours means; one of the provider is shown as it is.
fn why(reason: &str) -> &str {
    match reason {
        "not_connected" => "no account is connected",
        "country_closed" => "the apps may not write to this country",
        "over_limit" => "the app has sent all it may this month",
        "unreachable" => "the provider did not answer",
        "invalid_number" => "the provider does not know this number",
        _ => reason,
    }
}

/// What an admin does about each refusal.
fn advice(reason: &str) -> &'static str {
    match reason {
        "not_connected" => "stackforge sms connect, the secret on stdin",
        "country_closed" => "connect the account again with a --country for this number",
        "unreachable" => "check the network of the server, then try again",
        "invalid_number" => "check the number",
        "INVALID_CREDENTIAL" | "INVALID_SIGNATURE" | "HTTP 401" | "HTTP 403" | "Twilio 20003" => {
            "the keys no longer work, or may not send: make new ones and connect them"
        }
        _ => "the site of the provider says what this code means",
    }
}

fn test(term: &Term, args: &SmsTestArgs) -> Result<Exit, Failure> {
    let SmsTestArgs { to, at } = args;
    if !sms::is_number(to) {
        return Err(usage(
            format!("`{to}` is not a whole number."),
            "give it with its country: +33612345678",
        ));
    }
    let server = Server::find(term, "sms test", "sms", at)?;
    let step = term.step("Send", &format!("one text message to {to}"));
    let stopped = match server {
        Server::Folder(state) => sms::try_account(&open(&state)?, to).err(),
        Server::Cloud { cloud, path } => {
            let tried = cloud.post_ok(&format!("{path}/tests"), &json!({ "to": to }))?;
            let sent = tried.get("sent") == Some(&Value::Bool(true));
            (!sent).then(|| text(&tried, "reason").to_owned())
        }
    };
    if let Some(reason) = stopped {
        let reason = shown(&reason);
        term.fail(step, why(&reason));
        return Err(Failure::new(
            Finding::error(
                codes::SMS_STOPPED,
                format!("The text message did not leave: {}.", why(&reason)),
            )
            .help(advice(&reason)),
        ));
    }
    term.ok(step, "taken by the provider");
    Ok(term.end(Exit::Done, json!({ "sent": true })))
}
