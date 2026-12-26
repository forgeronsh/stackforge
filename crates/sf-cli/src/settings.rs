//! `stackforge settings` and `stackforge flags`: what an Organization chose for one of its apps.
//! The same commands change a server on this computer (`--state`), while it runs too, and an
//! Organization on Forgeron Cloud (`--cloud`, `--org`).

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_members::SettingChange;
use sf_term::{Term, pad};

use crate::cli::{AiWhere, FlagsArgs, ForArgs, SettingsArgs};
use crate::codes;
use crate::failure::Failure;
use crate::observe::encoded;
use crate::org_place::{Place, failed};

/// Who a value given here is said to come from.
const BY: &str = "cli";

/// The settings and flags of one app.
struct Settings<'a> {
    place: Place,
    app: &'a str,
}

impl<'a> Settings<'a> {
    /// `what` is the command: `settings`, or `flags`, which the control plane keeps with them.
    fn find(term: &Term, at: &AiWhere, app: &'a str, what: &str) -> Result<Self, Failure> {
        let dev = "`stackforge dev` reads .stackforge/settings.json (docs/settings.md)";
        let mut place = Place::find(term, at, what, dev)?;
        if let Place::Cloud { path, .. } = &mut place
            && let Some(org) = path.strip_suffix(what)
        {
            *path = format!("{org}settings");
        }
        Ok(Self { place, app })
    }

    /// `{ settings, flags }`
    fn read(&self) -> Result<Value, Failure> {
        match &self.place {
            Place::Here { members, .. } => {
                sf_serve::settings::read(members, self.app).map_err(|e| failed(&e))
            }
            Place::Cloud { cloud, path } => cloud.get(&format!("{path}?app={}", encoded(self.app))),
        }
    }

    fn change(&self, change: &SettingChange) -> Result<Value, Failure> {
        match &self.place {
            Place::Here { members, .. } => {
                sf_serve::settings::change(members, self.app, change, BY)
                    .map_err(|e| failed(&e))?;
                self.read()
            }
            Place::Cloud { cloud, path } => {
                cloud.post_ok(path, &json!({ "app": self.app, "change": change }))
            }
        }
    }
}

fn subject(whom: &ForArgs) -> String {
    match (&whom.team, &whom.person) {
        (Some(team), _) => format!("team:{team}"),
        (_, Some(person)) => format!("person:{person}"),
        _ => "everyone".to_owned(),
    }
}

fn pair<'a>(text: &'a str, example: &str) -> Result<(&'a str, &'a str), Failure> {
    text.split_once('=').ok_or_else(|| {
        let finding = Finding::error(codes::USAGE, format!("`{text}` has no `=`."));
        Failure::new(finding.help(format!("write {example}")))
    })
}

fn text<'a>(of: &'a Value, key: &str) -> &'a str {
    of.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn list<'a>(of: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> {
    of.get(key).and_then(Value::as_array).into_iter().flatten()
}

/// What was typed, as the setting takes it: `12` is a text where the setting is one.
fn typed(found: &Value, name: &str, typed: &str) -> Value {
    let setting = list(found, "settings").find(|setting| text(setting, "name") == name);
    let is_text = setting
        .and_then(|setting| setting.get("schema"))
        .is_some_and(|schema| text(schema, "type") == "string");
    match serde_json::from_str::<Value>(typed) {
        Ok(value) if value.is_string() || !is_text => value,
        _ => typed.into(),
    }
}

pub fn settings(term: &Term, args: &SettingsArgs) -> Result<Exit, Failure> {
    let settings = Settings::find(term, &args.at, &args.app, "settings")?;
    let to = subject(&args.whom);
    let change = if let Some(set) = &args.set {
        let (name, value) = pair(set, "--set approval.above=1000")?;
        Some(SettingChange::Set {
            name: name.to_owned(),
            to,
            value: typed(&settings.read()?, name, value),
            percent: None,
            locked: args.lock.then_some(true),
        })
    } else if let Some(name) = &args.unset {
        let name = name.clone();
        Some(SettingChange::Unset { name, to })
    } else if let Some(order) = &args.order {
        let (name, teams) = pair(order, "--order approval.above=finance,sales")?;
        Some(SettingChange::Order {
            name: name.to_owned(),
            teams: teams.split(',').map(str::to_owned).collect(),
        })
    } else {
        None
    };
    let found = match change {
        Some(change) => settings.change(&change)?,
        None => settings.read()?,
    };
    if list(&found, "settings").next().is_none() {
        term.line("  This app has no setting.");
    }
    for setting in list(&found, "settings") {
        show(term, setting, text(setting, "label"), &|| {
            let default = setting.get("schema").and_then(|s| s.get("default"));
            match default {
                Some(default) => format!("{default}, the default"),
                None if setting.get("required") == Some(&Value::Bool(true)) => {
                    "to complete: it has no value yet".to_owned()
                }
                None => "the default of the app".to_owned(),
            }
        });
    }
    let settings = found.get("settings").cloned();
    Ok(term.end(Exit::Done, json!({ "settings": settings })))
}

pub fn flags(term: &Term, args: &FlagsArgs) -> Result<Exit, Failure> {
    let settings = Settings::find(term, &args.at, &args.app, "flags")?;
    let to = subject(&args.whom);
    let turn = |name: &str, on: bool| SettingChange::Set {
        name: name.to_owned(),
        // Off for everyone is off for good: nothing a team or a person was given counts.
        locked: (!on && to == "everyone").then_some(true),
        to: to.clone(),
        value: on.into(),
        percent: args.percent,
    };
    let change = match (&args.on, &args.off, &args.unset) {
        (Some(name), _, _) => Some(turn(name, true)),
        (_, Some(name), _) => Some(turn(name, false)),
        (_, _, Some(name)) => Some(SettingChange::Unset {
            name: name.clone(),
            to: to.clone(),
        }),
        _ => None,
    };
    let found = match change {
        Some(change) => settings.change(&change)?,
        None => settings.read()?,
    };
    if list(&found, "flags").next().is_none() {
        term.line("  This app has no flag.");
    }
    for flag in list(&found, "flags") {
        show(term, flag, text(flag, "description"), &|| {
            let on = flag.get("default") == Some(&Value::Bool(true));
            format!("{}, the default", if on { "on" } else { "off" })
        });
        let until = text(flag, "until");
        if !until.is_empty()
            && until
                < chrono::DateTime::from(std::time::SystemTime::now())
                    .format("%Y-%m-%d")
                    .to_string()
                    .as_str()
        {
            term.line(&format!(
                "    Its developer meant to remove it by {until}: ask them for a version without it."
            ));
        }
    }
    if args.percent.is_some_and(|percent| percent < 50) {
        term.line("");
        term.line("  In a small Organization, this may well be nobody: --team is surer.");
    }
    let flags = found.get("flags").cloned();
    Ok(term.end(Exit::Done, json!({ "flags": flags })))
}

/// A setting or a flag, and what was given to it; `default` says what counts when nothing was.
fn show(term: &Term, of: &Value, about: &str, default: &dyn Fn() -> String) {
    term.line(&format!("  {}{about}", pad(text(of, "name"), 24)));
    let mut everyone = false;
    for value in list(of, "values") {
        everyone |= text(value, "to") == "everyone";
        let given = match value.get("value") {
            Some(Value::Bool(true)) => "on".to_owned(),
            Some(Value::Bool(false)) => "off".to_owned(),
            Some(other) => other.to_string(),
            None => String::new(),
        };
        let percent = value.get("percent").and_then(Value::as_u64);
        let part = percent.map_or_else(String::new, |p| format!(" for {p}% of the people"));
        let locked = value.get("locked") == Some(&Value::Bool(true));
        term.line(&format!(
            "    {}{given}{part}{}",
            pad(text(value, "to"), 22),
            if locked { ", locked" } else { "" }
        ));
        if let Some(problem) = value.get("problem").and_then(Value::as_str) {
            term.line(&format!("      passed over by this version: {problem}"));
        }
    }
    if !everyone {
        term.line(&format!("    {}{}", pad("everyone", 22), default()));
    }
}
