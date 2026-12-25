//! `stackforge simulate`: what happens to an app, made to happen to the one `stackforge dev` runs
//! in another terminal. The app does not know: its code does not change.

use std::path::Path;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_term::Term;

use crate::cli::{
    SimulateBounceArgs, SimulateCommand, SimulateFailArgs, SimulateMailArgs, SimulateWebhookArgs,
};
use crate::codes;
use crate::failure::Failure;
use crate::jobs::{ask_dev, items, text};

pub fn run(term: &Term, command: &SimulateCommand) -> Result<Exit, Failure> {
    match command {
        SimulateCommand::Fail(args) => fail(term, args),
        SimulateCommand::Webhook(args) => webhook(term, args),
        SimulateCommand::Mail(args) => mail(term, args),
        SimulateCommand::Bounce(args) => bounce(term, args),
    }
}

/// A failure in words: `kv.get fails (timeout), 2 calls of `main``.
fn describe(fault: &Value) -> String {
    let times = match fault.get("times").and_then(Value::as_u64) {
        None => String::new(),
        Some(1) => ", once".to_owned(),
        Some(n) => format!(", {n} times"),
    };
    let on = fault
        .get("on")
        .and_then(Value::as_str)
        .map_or_else(String::new, |name| format!(" on `{name}`"));
    format!(
        "`{}`{on} fails ({}){times}",
        text(fault, "call"),
        text(fault, "error")
    )
}

fn fail(term: &Term, args: &SimulateFailArgs) -> Result<Exit, Failure> {
    let dir = args.dir.as_deref();
    if args.clear {
        let ended = ask_dev(dir, "/faults/clear", &json!({}))?;
        term.line("Every call goes through again.");
        return Ok(term.end(Exit::Done, ended));
    }
    let Some(call) = &args.call else {
        let list = ask_dev(dir, "/faults", &json!({}))?;
        let faults = items(&list, "faults");
        if faults.is_empty() {
            term.line("No failure is simulated.");
        }
        for fault in faults {
            let hits = fault.get("hits").and_then(Value::as_u64).unwrap_or(0);
            term.line(&format!("{}, {hits} so far", describe(fault)));
        }
        return Ok(term.end(Exit::Done, list));
    };
    let added = ask_dev(
        dir,
        "/faults/add",
        &json!({
            "call": call,
            "error": args.error,
            "times": args.times,
            "after": args.after,
            "on": args.on,
            "retry_after": args.retry_after,
            "answer_lost": args.answer_lost,
        }),
    )?;
    term.line(&format!(
        "{} from now on. To end it: stackforge simulate fail --clear",
        describe(&added)
    ));
    Ok(term.end(Exit::Done, added))
}

/// The body of a delivery: JSON as given, or the one of `@file.json`.
fn body(given: &str) -> Result<Value, Failure> {
    let text = match given.strip_prefix('@') {
        None => given.to_owned(),
        Some(path) => {
            let path = Path::new(path);
            std::fs::read_to_string(path).map_err(|e| Failure::io(path, &e))?
        }
    };
    serde_json::from_str(&text).map_err(|e| {
        Failure::new(
            Finding::error(codes::USAGE, format!("`--data` is not JSON: {e}"))
                .help("give JSON between quotes, or a file: --data @invoice.json"),
        )
    })
}

fn webhook(term: &Term, args: &SimulateWebhookArgs) -> Result<Exit, Failure> {
    let dir = args.dir.as_deref();
    let Some(name) = &args.name else {
        let list = ask_dev(dir, "/webhooks", &json!({}))?;
        let webhooks = items(&list, "webhooks");
        if webhooks.is_empty() {
            term.line("The app receives no webhook.");
        }
        for webhook in webhooks {
            let events: Vec<&str> = items(webhook, "events")
                .iter()
                .filter_map(Value::as_str)
                .collect();
            let events = match events.as_slice() {
                [] => "every event".to_owned(),
                events => events.join(", "),
            };
            let (name, provider) = (text(webhook, "name"), text(webhook, "provider"));
            term.line(&format!("{name}  {provider}, {events}"));
        }
        return Ok(term.end(Exit::Done, list));
    };
    let sent = ask_dev(
        dir,
        "/webhooks/send",
        &json!({
            "name": name,
            "data": body(&args.data)?,
            "event": args.event,
            "id": args.id,
        }),
    )?;
    let event = sent
        .get("event")
        .and_then(Value::as_str)
        .map_or_else(String::new, |event| format!(" (`{event}`)"));
    term.line(&format!(
        "Sent to `{name}`{event}. `stackforge dev` shows what the app does with it."
    ));
    Ok(term.end(Exit::Done, sent))
}

/// The bytes of a file, as they go through the control socket.
fn content(path: &Path) -> Result<String, Failure> {
    let bytes = std::fs::read(path).map_err(|e| Failure::io(path, &e))?;
    Ok(STANDARD.encode(bytes))
}

fn mail(term: &Term, args: &SimulateMailArgs) -> Result<Exit, Failure> {
    let dir = args.dir.as_deref();
    if args.to.is_none() && args.reply.is_none() {
        let list = ask_dev(dir, "/mail", &json!({}))?;
        let addresses = items(&list, "addresses");
        if addresses.is_empty() {
            term.line("The app receives no mail.");
        }
        for one in addresses {
            term.line(&format!("{}  {}", text(one, "name"), text(one, "address")));
        }
        return Ok(term.end(Exit::Done, list));
    }
    let attachments = args
        .attach
        .iter()
        .map(|path| {
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            Ok(json!({ "filename": name, "content": content(path)? }))
        })
        .collect::<Result<Vec<_>, Failure>>()?;
    let answer = ask_dev(
        dir,
        "/mail/receive",
        &json!({
            "to": args.to,
            "reply": args.reply,
            "from": args.from,
            "subject": args.subject,
            "text": args.text,
            "attachments": attachments,
            "raw": args.file.as_deref().map(content).transpose()?,
            "verified": !args.unverified,
            "automatic": args.automatic,
        }),
    )?;
    let to = text(&answer, "to");
    term.line(&match answer.get("refused").and_then(Value::as_str) {
        None => format!("Sent to {to}. `stackforge dev` shows what the app does with it."),
        Some(reason) => format!("{to} refused it: {reason}"),
    });
    Ok(term.end(Exit::Done, answer))
}

fn bounce(term: &Term, args: &SimulateBounceArgs) -> Result<Exit, Failure> {
    let told = ask_dev(
        args.dir.as_deref(),
        "/mail/news",
        &json!({
            "mail": args.mail,
            "to": args.to,
            "reason": args.reason,
            "complaint": args.complaint,
        }),
    )?;
    let (id, status) = (text(&told, "mail"), text(&told, "status"));
    term.line(&format!("The mail {id} is `{status}` now."));
    Ok(term.end(Exit::Done, told))
}
