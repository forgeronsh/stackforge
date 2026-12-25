//! `stackforge machines`: the programs that call an Organization's apps in their own name, what
//! each may do and their keys. The same commands change a server on this computer (`--state`),
//! while it runs too, and an Organization on Forgeron Cloud (`--cloud`, `--org`). A key is shown
//! once, when it is made.

use std::path::PathBuf;

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_members::{MachineAccess, MachineChange, MemberError, Members};
use sf_term::{Term, pad};

use crate::cli::{AiWhere, InstanceArg, MachinesArgs, MachinesCommand};
use crate::codes;
use crate::deploy::Cloud;
use crate::failure::Failure;

/// Who a machine made here is said to come from.
const BY: &str = "cli";

fn usage(message: String, help: &str) -> Failure {
    Failure::new(Finding::error(codes::USAGE, message).help(help))
}

/// Where the machines are.
enum Server {
    Here(Box<Members>),
    Cloud { cloud: Box<Cloud>, path: String },
}

impl Server {
    fn find(term: &Term, at: &AiWhere) -> Result<Self, Failure> {
        let header = |place: &str| term.header("machines", place, json!({ "where": place }));
        if at.cloud || at.org.is_some() || at.instance.is_some() {
            let cloud = Cloud::new()?;
            // The variable alone does not turn the command away from this computer.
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
                path: format!("/v1/orgs/{org}/machines"),
            });
        }
        let state = at
            .state
            .clone()
            .unwrap_or_else(|| PathBuf::from(".stackforge/serve"));
        let members = sf_serve::sign_in::members_of(&state).map_err(|e| {
            Failure::new(Finding::error(
                codes::IO,
                format!("Cannot open the members of {}: {e}", state.display()),
            ))
        })?;
        let Some(members) = members else {
            return Err(Failure::new(
                Finding::error(
                    codes::IO,
                    format!("There is no server with members in {}.", state.display()),
                )
                .help("pass --state <folder> for a server on this computer, --cloud for Forgeron Cloud; `stackforge dev --as machine:read` tries an app as a machine"),
            ));
        };
        header(&state.display().to_string());
        Ok(Self::Here(Box::new(members)))
    }

    /// `{ machines }`
    fn read(&self) -> Result<Value, Failure> {
        match self {
            Self::Here(members) => {
                Ok(json!({ "machines": members.machines().map_err(|e| failed(&e))? }))
            }
            Self::Cloud { cloud, path } => cloud.get(path),
        }
    }

    /// `{ machines, key? }`
    fn change(&self, change: &MachineChange) -> Result<Value, Failure> {
        match self {
            Self::Here(members) => {
                let made = members
                    .change_machine(change, BY, jiff::Timestamp::now().as_second())
                    .map_err(|e| failed(&e))?;
                let mut found = self.read()?;
                if let (Some(key), Some(fields)) = (made, found.as_object_mut()) {
                    fields.insert("key".into(), json!(key));
                }
                Ok(found)
            }
            Self::Cloud { cloud, path } => cloud.post_ok(path, &json!(change)),
        }
    }
}

fn failed(error: &MemberError) -> Failure {
    let code = match error {
        MemberError::Machine(_) => codes::USAGE,
        _ => codes::IO,
    };
    Failure::new(Finding::error(code, error.to_string()))
}

/// `notes=read,write`, several times; `notes=` gives nothing there.
fn access(given: &[String]) -> Result<MachineAccess, Failure> {
    let mut access = MachineAccess::new();
    for text in given {
        let Some((app, levels)) = text.split_once('=').filter(|(app, _)| !app.is_empty()) else {
            return Err(usage(
                format!("`{text}` is not an app and its levels."),
                "write notes=read or notes=read,write",
            ));
        };
        let levels = levels
            .split(',')
            .map(str::trim)
            .filter(|level| !level.is_empty())
            .map(str::to_owned);
        access.entry(app.to_owned()).or_default().extend(levels);
    }
    Ok(access)
}

pub fn run(term: &Term, args: &MachinesArgs) -> Result<Exit, Failure> {
    let Some(command) = &args.change else {
        let found = Server::find(term, &args.at)?.read()?;
        return Ok(show(term, &found));
    };
    let named = |args: &crate::cli::MachineArgs| args.name.clone();
    // Every word is read before anything changes.
    let (at, change) = match command {
        MachinesCommand::Create(args) => (
            &args.at,
            MachineChange::Create {
                name: args.name.clone(),
                access: access(&args.access)?,
                days: args.days,
            },
        ),
        MachinesCommand::Access(args) => (
            &args.at,
            MachineChange::Access {
                name: args.name.clone(),
                access: access(&args.access)?,
            },
        ),
        MachinesCommand::Stop(args) => (&args.at, MachineChange::Stop { name: named(args) }),
        MachinesCommand::Start(args) => (&args.at, MachineChange::Start { name: named(args) }),
        MachinesCommand::Remove(args) => (&args.at, MachineChange::Remove { name: named(args) }),
        MachinesCommand::AddKey(args) => (
            &args.at,
            MachineChange::AddKey {
                name: args.name.clone(),
                days: args.days,
            },
        ),
        MachinesCommand::EndKey(args) => (
            &args.at,
            MachineChange::EndKey {
                name: args.name.clone(),
                key: args.key.clone(),
            },
        ),
    };
    let found = Server::find(term, at)?.change(&change)?;
    Ok(show(term, &found))
}

fn day(seconds: Option<i64>) -> Option<String> {
    let at = jiff::Timestamp::from_second(seconds?).ok()?;
    Some(at.strftime("%Y-%m-%d").to_string())
}

fn show(term: &Term, found: &Value) -> Exit {
    let text = |of: &Value, key: &str| of.get(key).and_then(Value::as_str).unwrap_or("").to_owned();
    let list = |of: &Value, key: &str| {
        of.get(key)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let date = |of: &Value, key: &str| day(of.get(key).and_then(Value::as_i64));
    let machines = list(found, "machines");
    if machines.is_empty() {
        term.line("  No machine: `stackforge machines create nightly notes=read` makes one.");
    }
    for machine in &machines {
        let stopped = machine.get("disabled").and_then(Value::as_bool) == Some(true);
        let access: Vec<String> = machine
            .get("access")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .map(|(app, levels)| {
                let levels: Vec<&str> = levels
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .collect();
                format!("{app}={}", levels.join(","))
            })
            .collect();
        term.line(&format!(
            "  {}{}{}",
            pad(&text(machine, "name"), 24),
            if stopped { "stopped  " } else { "" },
            if access.is_empty() {
                "no app yet".to_owned()
            } else {
                access.join(" ")
            },
        ));
        for key in list(machine, "keys") {
            term.line(&format!(
                "    {}  {}  until {}, {}",
                text(&key, "id"),
                text(&key, "hint"),
                date(&key, "expires").unwrap_or_default(),
                date(&key, "used")
                    .map_or_else(|| "never used".to_owned(), |at| format!("last used {at}")),
            ));
        }
    }
    if let Some(made) = found.get("key") {
        term.line("");
        term.line(&format!("  {}", text(made, "key")));
        term.line("  Keep it now, in the secrets of the program: it is not shown again.");
    }
    term.end(Exit::Done, found.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_app_and_its_levels_are_read() {
        let given = ["notes=read, write", "tasks=", "notes=export"].map(str::to_owned);
        let access = access(&given).ok().unwrap();
        assert_eq!(access["notes"], ["read", "write", "export"]);
        assert!(access["tasks"].is_empty());
        for wrong in ["notes", "=read"] {
            assert!(super::access(&[wrong.to_owned()]).is_err(), "{wrong}");
        }
    }

    /// The control plane reads the same words (`MachineChange` of the contracts).
    #[test]
    fn a_change_is_written_as_the_control_plane_reads_it() {
        let change = MachineChange::AddKey {
            name: "ci".into(),
            days: 90,
        };
        assert_eq!(
            json!(change),
            json!({ "do": "add-key", "name": "ci", "days": 90 })
        );
    }
}
