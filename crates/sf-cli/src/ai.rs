//! `stackforge ai`: who serves the models of an Organization, on whose key, what they may cost and
//! what they did. The same commands set up a server on this computer (`--state`) and an
//! Organization on Forgeron Cloud (`--cloud`, `--org`). A key is read on stdin, never on the
//! command line (it would stay in the shell's history), and never printed back.

use std::io::Read as _;
use std::path::PathBuf;
use std::sync::Arc;

use clap::ValueEnum as _;
use serde_json::{Map, Value, json};
use sf_contract::host_api_ops::HostOpsAdminAiSetArgs;
use sf_core::exit::Exit;
use sf_core::host::HostError;
use sf_diagnostics::Finding;
use sf_term::{Term, pad};

use crate::cli::{
    AiArgs, AiBudgetArgs, AiCommand, AiModelArgs, AiSourceArgs, AiWhere, InstanceArg, OnOff,
};
use crate::codes;
use crate::deploy::Cloud;
use crate::failure::Failure;

/// Who the Vault's changes log names for a change made here.
const BY: &str = "cli";
const MICROS: u64 = 1_000_000;

fn usage(message: String, help: &str) -> Failure {
    Failure::new(Finding::error(codes::USAGE, message).help(help))
}

fn refused(error: &HostError) -> Failure {
    Failure::new(Finding::error(codes::USAGE, error.message.clone()))
}

/// Where the AI is set up.
enum Server {
    Here(Arc<sf_serve::ai::Book>),
    Cloud { cloud: Box<Cloud>, path: String },
}

impl Server {
    fn find(term: &Term, at: &AiWhere) -> Result<Self, Failure> {
        let header = |place: &str| term.header("ai", place, json!({ "where": place }));
        if at.cloud || at.org.is_some() || at.instance.is_some() {
            let cloud = Cloud::new()?;
            // The variable alone does not turn `stackforge ai` away from this computer.
            let instance = InstanceArg {
                instance: at
                    .instance
                    .clone()
                    .or_else(|| std::env::var("STACKFORGE_INSTANCE").ok()),
            };
            let org = crate::instance::target(&cloud, at.org.as_deref(), &instance, None)?.address;
            header(&org);
            return Ok(Self::Cloud {
                cloud: Box::new(cloud),
                path: format!("/v1/orgs/{org}/ai"),
            });
        }
        let state = at
            .state
            .clone()
            .unwrap_or_else(|| PathBuf::from(".stackforge/serve"));
        if !state.is_dir() {
            return Err(Failure::new(
                Finding::error(codes::IO, format!("There is no server in {}.", state.display()))
                    .help("pass --state <folder> for a server on this computer, --cloud for Forgeron Cloud; `stackforge dev` reads its key in .env.local (ANTHROPIC_API_KEY, OPENAI_API_KEY)"),
            ));
        }
        header(&state.display().to_string());
        sf_serve::ai::shared(&state).map(Self::Here).map_err(|e| {
            Failure::new(Finding::error(
                codes::IO,
                format!("Cannot open the AI of {}: {e}", state.display()),
            ))
        })
    }

    /// `{ settings, usage }`
    fn read(&self, month: Option<&str>) -> Result<Value, Failure> {
        match self {
            Self::Here(book) => {
                let settings = book.view().map_err(|e| refused(&e))?;
                let usage = book.usage(month).map_err(|e| refused(&e))?;
                Ok(json!({ "settings": settings, "usage": usage }))
            }
            Self::Cloud { cloud, path } => match month {
                Some(month) => cloud.get(&format!("{path}?month={month}")),
                None => cloud.get(path),
            },
        }
    }

    fn change(&self, patch: &Value) -> Result<Value, Failure> {
        serde_json::from_value::<HostOpsAdminAiSetArgs>(patch.clone()).map_err(|e| {
            usage(
                format!("These settings are not valid: {e}."),
                "a source and a model are named with lowercase letters, digits, - and _",
            )
        })?;
        match self {
            Self::Here(book) => {
                book.set(patch, BY).map_err(|e| refused(&e))?;
                self.read(None)
            }
            Self::Cloud { cloud, path } => cloud.post_ok(path, patch),
        }
    }
}

pub fn run(term: &Term, args: &AiArgs) -> Result<Exit, Failure> {
    let Some(change) = &args.change else {
        if let Some(month) = args.month.as_deref().filter(|m| !is_month(m)) {
            return Err(usage(format!("`{month}` is not a month."), "write 2026-12"));
        }
        let found = Server::find(term, &args.at)?.read(args.month.as_deref())?;
        return Ok(show(term, &found));
    };
    // Every word is read before anything changes.
    let (at, plan): (&AiWhere, Plan) = match change {
        AiCommand::On(at) => (at, Box::new(|_| json!({ "enabled": true }))),
        AiCommand::Off(at) => (at, Box::new(|_| json!({ "enabled": false }))),
        AiCommand::EuropeOnly(args) => {
            let on = args.set == OnOff::On;
            (&args.at, Box::new(move |_| json!({ "europe_only": on })))
        }
        AiCommand::Source(args) => (&args.at, source(args)?),
        AiCommand::Model(args) => (&args.at, model(args)?),
        AiCommand::Budget(args) => (&args.at, budget(args)?),
    };
    let server = Server::find(term, at)?;
    let before = server.read(None)?;
    let patch = plan(before.get("settings").unwrap_or(&Value::Null));
    let found = server.change(&patch)?;
    Ok(show(term, &found))
}

/// The change to make, from the settings as they are.
type Plan = Box<dyn FnOnce(&Value) -> Value>;

fn is_month(text: &str) -> bool {
    text.split_once('-').is_some_and(|(year, month)| {
        year.len() == 4
            && month.len() == 2
            && year.bytes().all(|b| b.is_ascii_digit())
            && month.parse::<u8>().is_ok_and(|m| (1..=12).contains(&m))
    })
}

/// A list of the settings as `admin.ai.set` takes it back: without what only a reading holds.
fn kept(settings: &Value, list: &str) -> Vec<Value> {
    let mut items = settings
        .get(list)
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for item in items.iter_mut().filter_map(Value::as_object_mut) {
        item.remove("key_set");
        item.remove("known_price");
    }
    items
}

fn without(items: Vec<Value>, field: &str, value: &str) -> Vec<Value> {
    let other = |item: &Value| item.get(field).and_then(Value::as_str) != Some(value);
    items.into_iter().filter(other).collect()
}

/// Puts an item in place of the one of the same name, or after the others.
fn placed(mut items: Vec<Value>, field: &str, item: Value) -> Vec<Value> {
    match items.iter_mut().find(|i| i.get(field) == item.get(field)) {
        Some(same) => *same = item,
        None => items.push(item),
    }
    items
}

fn source(args: &AiSourceArgs) -> Result<Plan, Failure> {
    let id = args.id.clone();
    let Some(api) = args.api.and_then(|api| api.to_possible_value()) else {
        return Ok(Box::new(move |settings| {
            json!({
                "sources": without(kept(settings, "sources"), "id", &id),
                "models": without(kept(settings, "models"), "source", &id),
            })
        }));
    };
    let mut item = Map::new();
    item.insert("id".into(), json!(id));
    item.insert("api".into(), json!(api.get_name()));
    item.insert("url".into(), json!(args.url));
    item.insert("europe".into(), json!(args.europe));
    if args.key_stdin {
        item.insert("key".into(), json!(key_on_stdin()?));
    }
    Ok(Box::new(
        move |settings| json!({ "sources": placed(kept(settings, "sources"), "id", Value::Object(item)) }),
    ))
}

fn key_on_stdin() -> Result<String, Failure> {
    let mut key = String::new();
    std::io::stdin().read_to_string(&mut key).map_err(|e| {
        Failure::new(Finding::error(
            codes::IO,
            format!("Cannot read the key on stdin: {e}"),
        ))
    })?;
    let key = key.trim();
    if key.is_empty() || key.len() > sf_core::host::limits::SECRET_BYTES {
        return Err(usage(
            "Give the key on stdin, 16 KB at most.".to_owned(),
            "printf %s \"$KEY\" | stackforge ai source anthropic --api anthropic --key-stdin",
        ));
    }
    Ok(key.to_owned())
}

fn model(args: &AiModelArgs) -> Result<Plan, Failure> {
    let name = args.name.clone();
    if args.rm {
        return Ok(Box::new(
            move |settings| json!({ "models": without(kept(settings, "models"), "name", &name) }),
        ));
    }
    let price = args.price.as_deref().map(price).transpose()?;
    let item = json!({ "name": name, "source": args.source, "model": args.model, "price": price });
    Ok(Box::new(
        move |settings| json!({ "models": placed(kept(settings, "models"), "name", item) }),
    ))
}

/// `1,5` or `1,5,0.1`, in dollars per million tokens. Without the last, the cache costs as much.
fn price(text: &str) -> Result<Value, Failure> {
    let amounts: Option<Vec<u64>> = text.split(',').map(dollars).collect();
    let (input, output, cached) = match amounts.as_deref() {
        Some([input, output]) => (input, output, input),
        Some([input, output, cached]) => (input, output, cached),
        _ => {
            return Err(usage(
                format!("`{text}` is not a price."),
                "write 1,5 or 1,5,0.1: US dollars per million tokens read, written, read in the cache",
            ));
        }
    };
    Ok(json!({ "input": input, "output": output, "cached": cached }))
}

/// `12.50` dollars, in millionths.
fn dollars(text: &str) -> Option<u64> {
    let (whole, part) = text.split_once('.').unwrap_or((text, "0"));
    let digits = |t: &str| !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit());
    if !digits(whole) || !digits(part) || part.len() > 6 {
        return None;
    }
    let micros: u64 = format!("{part:0<6}").parse().ok()?;
    let whole: u32 = whole.parse().ok()?;
    Some(u64::from(whole) * MICROS + micros)
}

/// A limit: millionths of a dollar, or none.
fn limit(text: &str) -> Result<Option<u64>, Failure> {
    if text == "none" {
        return Ok(None);
    }
    dollars(text).map(Some).ok_or_else(|| {
        usage(
            format!("`{text}` is not an amount."),
            "write 50 or 12.50, in US dollars, or none",
        )
    })
}

fn budget(args: &AiBudgetArgs) -> Result<Plan, Failure> {
    let mut changes = Vec::new();
    for (whose, given) in [
        ("organization", &args.organization),
        ("app", &args.app),
        ("person", &args.person),
    ] {
        if let Some(text) = given {
            changes.push((whose, limit(text)?));
        }
    }
    let mut apps = Vec::new();
    for text in &args.only {
        let (app, amount) = text.split_once('=').ok_or_else(|| {
            usage(
                format!("`{text}` is not an app and its budget."),
                "write writer=20",
            )
        })?;
        apps.push((app.to_owned(), limit(amount)?));
    }
    if changes.is_empty() && apps.is_empty() {
        return Err(usage(
            "Say whose budget changes.".to_owned(),
            "stackforge ai budget --organization 50 --person 5",
        ));
    }
    Ok(Box::new(move |settings| {
        let map = |value: Option<&Value>| value.and_then(Value::as_object).cloned();
        let mut budgets = map(settings.get("budgets")).unwrap_or_default();
        let mut own = map(budgets.get("apps")).unwrap_or_default();
        for (whose, most) in changes {
            put(&mut budgets, whose, most);
        }
        for (app, most) in apps {
            put(&mut own, &app, most);
        }
        budgets.insert("apps".into(), Value::Object(own));
        json!({ "budgets": budgets })
    }))
}

/// Changes a limit in money; one in tokens, set elsewhere, stays.
fn put(budgets: &mut Map<String, Value>, whose: &str, most: Option<u64>) {
    let mut limit = budgets
        .get(whose)
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    limit.remove("cost_micros");
    if let Some(most) = most {
        limit.insert("cost_micros".into(), json!(most));
    }
    if limit.values().all(Value::is_null) {
        budgets.remove(whose);
    } else {
        budgets.insert(whose.to_owned(), Value::Object(limit));
    }
}

fn money(micros: u64) -> String {
    // A cent hides what a small call costs.
    format!("${}.{:04}", micros / MICROS, micros % MICROS / 100)
}

fn show(term: &Term, found: &Value) -> Exit {
    let none = Value::Null;
    let settings = found.get("settings").unwrap_or(&none);
    let spent = found.get("usage").unwrap_or(&none);
    let text = |of: &Value, key: &str| of.get(key).and_then(Value::as_str).unwrap_or("").to_owned();
    let on = |of: &Value, key: &str| of.get(key).and_then(Value::as_bool) == Some(true);
    let list = |of: &Value, key: &str| {
        of.get(key)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let number = |of: &Value, key: &str| of.get(key).and_then(Value::as_u64);

    term.line(
        match (on(settings, "enabled"), on(settings, "europe_only")) {
            (true, true) => "  On, for the sources in Europe only.",
            (true, false) => "  On.",
            (false, _) => "  Off: `stackforge ai on` lets the apps call the models.",
        },
    );
    for source in list(settings, "sources") {
        let api = text(&source, "api");
        let key = match (on(&source, "key_set"), api.as_str()) {
            (true, _) => "key set",
            (false, "compatible" | "simulated") => "no key",
            (false, _) => "no key yet: --key-stdin gives it",
        };
        term.line(&format!(
            "  source {}{}{}{key}",
            pad(&text(&source, "id"), 18),
            pad(&api, 14),
            if on(&source, "europe") {
                "Europe, "
            } else {
                ""
            },
        ));
    }
    for model in list(settings, "models") {
        let price = model.get("known_price").unwrap_or(&none);
        let price = match (number(price, "input"), number(price, "output")) {
            (Some(input), Some(output)) => format!(
                "{} read, {} written per million",
                money(input),
                money(output)
            ),
            _ => "price not known: --price gives it".to_owned(),
        };
        term.line(&format!(
            "  model  {}{} at {}  {price}",
            pad(&text(&model, "name"), 18),
            text(&model, "model"),
            text(&model, "source"),
        ));
    }
    let budgets = settings.get("budgets").unwrap_or(&none);
    let budget = |whose: &str, limit: Option<&Value>| {
        if let Some(most) = limit.and_then(|l| number(l, "cost_micros")) {
            term.line(&format!(
                "  budget {}{} a month",
                pad(whose, 18),
                money(most)
            ));
        }
    };
    budget("organization", budgets.get("organization"));
    budget("each app", budgets.get("app"));
    budget("each person", budgets.get("person"));
    for (app, most) in budgets
        .get("apps")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
    {
        budget(app, Some(most));
    }
    let total = spent.get("total").unwrap_or(&none);
    term.line(&format!(
        "  {} in {}: {} calls",
        money(number(total, "cost_micros").unwrap_or_default()),
        text(spent, "month"),
        number(total, "calls").unwrap_or_default(),
    ));
    for app in list(spent, "by_app") {
        term.line(&format!(
            "    {}{} calls, {}",
            pad(&text(&app, "app"), 18),
            number(&app, "calls").unwrap_or_default(),
            money(number(&app, "cost_micros").unwrap_or_default()),
        ));
    }
    term.end(Exit::Done, found.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_amount_is_read_without_rounding() {
        assert_eq!(dollars("12.50"), Some(12_500_000));
        assert_eq!(dollars("0.000001"), Some(1));
        for wrong in ["", "-1", "1.", ".5", "1e3", "0.0000001", "$5"] {
            assert_eq!(dollars(wrong), None, "{wrong}");
        }
        assert_eq!(money(12_345_678), "$12.3456");
    }

    #[test]
    fn a_budget_changes_alone() {
        let mut budgets = Map::new();
        budgets.insert("app".into(), json!({ "tokens": 5 }));
        put(&mut budgets, "app", Some(1));
        put(&mut budgets, "person", Some(2));
        put(&mut budgets, "person", None);
        assert_eq!(
            json!(budgets),
            json!({ "app": { "tokens": 5, "cost_micros": 1 } })
        );
    }
}
