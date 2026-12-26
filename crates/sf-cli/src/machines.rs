//! `stackforge machines`: the programs that call an Organization's apps in their own name, what
//! each may do and their keys. The same commands change a server on this computer (`--state`),
//! while it runs too, and an Organization on Forgeron Cloud (`--cloud`, `--org`). A key is shown
//! once, when it is made.

use std::collections::BTreeMap;

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_members::{MachineAccess, MachineChange, Trust};
use sf_term::{Term, pad};

use crate::cli::{AiWhere, MachinesArgs, MachinesCommand, TrustWords};
use crate::codes;
use crate::failure::Failure;
use crate::org_place::{Place, failed};

/// Who a machine made here is said to come from.
const BY: &str = "cli";

fn usage(message: String, help: &str) -> Failure {
    Failure::new(Finding::error(codes::USAGE, message).help(help))
}

/// Where the machines are.
struct Server(Place);

impl Server {
    fn find(term: &Term, at: &AiWhere) -> Result<Self, Failure> {
        Place::find(
            term,
            at,
            "machines",
            "`stackforge dev --as machine:read` tries an app as a machine",
        )
        .map(Self)
    }

    /// `{ machines }`
    fn read(&self) -> Result<Value, Failure> {
        match &self.0 {
            Place::Here { members, .. } => {
                Ok(json!({ "machines": members.machines().map_err(|e| failed(&e))? }))
            }
            Place::Cloud { cloud, path } => cloud.get(path),
        }
    }

    /// `{ machines, key? }`
    fn change(&self, change: &MachineChange) -> Result<Value, Failure> {
        match &self.0 {
            Place::Here { members, .. } => {
                let made = sf_serve::machines::change_machine(members, change, BY)
                    .map_err(|e| failed(&e))?;
                let mut found = self.read()?;
                if let (Some(key), Some(fields)) = (made, found.as_object_mut()) {
                    fields.insert("key".into(), json!(key));
                }
                Ok(found)
            }
            Place::Cloud { cloud, path } => cloud.post_ok(path, &json!(change)),
        }
    }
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

/// The issuer of the tokens of GitHub Actions.
const GITHUB: &str = "https://token.actions.githubusercontent.com";

/// The service named, and what its tokens have to say; `None` when none is.
fn trust(words: &TrustWords) -> Result<Option<Trust>, Failure> {
    let mut claims = BTreeMap::new();
    for text in &words.claim {
        let Some((name, value)) = text.split_once('=').filter(|(name, _)| !name.is_empty()) else {
            return Err(usage(
                format!("`{text}` is not a claim and its value."),
                "write project_path=acme/site",
            ));
        };
        claims.insert(name.to_owned(), value.to_owned());
    }
    let issuer = if let Some(repository) = &words.github {
        let parts = repository.split_once('/');
        if parts
            .is_none_or(|(owner, name)| owner.is_empty() || name.is_empty() || name.contains('/'))
        {
            return Err(usage(
                format!("`{repository}` is not a repository of GitHub."),
                "write its owner and its name: acme/site",
            ));
        }
        claims.insert("repository".to_owned(), repository.clone());
        if let Some(branch) = &words.branch {
            claims.insert("ref".to_owned(), format!("refs/heads/{branch}"));
        }
        if let Some(environment) = &words.environment {
            claims.insert("environment".to_owned(), environment.clone());
        }
        GITHUB.to_owned()
    } else if let Some(issuer) = &words.issuer {
        issuer.clone()
    } else if claims.is_empty() && words.audience.is_none() {
        return Ok(None);
    } else {
        return Err(usage(
            "Which service signs the token?".to_owned(),
            "add --github <owner/repo> or --issuer <url>",
        ));
    };
    Ok(Some(Trust {
        issuer,
        audience: words.audience.clone(),
        claims,
    }))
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
                trust: trust(&args.trust)?,
            },
        ),
        MachinesCommand::Trust(args) => (
            &args.at,
            MachineChange::Trust {
                name: args.name.clone(),
                trust: trust(&args.trust)?.ok_or_else(|| {
                    usage(
                        "Which service does it trust?".to_owned(),
                        "add --github <owner/repo>, or --issuer <url> --claim <name>=<value>",
                    )
                })?,
            },
        ),
        MachinesCommand::EndTrust(args) => (
            &args.at,
            MachineChange::EndTrust {
                name: args.name.clone(),
                id: args.id.clone(),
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
    if change.trust().is_some() {
        let at = found.get("token_address").and_then(Value::as_str);
        let at = at.unwrap_or("https://sign-in.<your domain>/machines/token");
        term.line(&format!(
            "  Its program gives the token at {at} and gets a key of one hour:"
        ));
        term.line("  \"Without a key\" in docs/machines.md has the lines of a GitHub workflow.");
        term.line("");
    }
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
    let last_used = |of: &Value| {
        date(of, "used").map_or_else(|| "never used".to_owned(), |at| format!("last used {at}"))
    };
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
        for trust in list(machine, "trusts") {
            let claims: Vec<String> = trust
                .get("claims")
                .and_then(Value::as_object)
                .into_iter()
                .flatten()
                .map(|(name, value)| format!("{name}={}", value.as_str().unwrap_or("")))
                .collect();
            term.line(&format!(
                "    {}  {}  {}, {}",
                text(&trust, "id"),
                text(&trust, "issuer"),
                claims.join(" "),
                last_used(&trust),
            ));
        }
        for key in list(machine, "keys") {
            term.line(&format!(
                "    {}  {}  until {}, {}",
                text(&key, "id"),
                text(&key, "hint"),
                date(&key, "expires").unwrap_or_default(),
                last_used(&key),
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

    fn words(github: Option<&str>, claim: &[&str]) -> TrustWords {
        TrustWords {
            github: github.map(str::to_owned),
            branch: None,
            environment: None,
            issuer: None,
            claim: claim.iter().map(|text| (*text).to_owned()).collect(),
            audience: None,
        }
    }

    #[test]
    fn a_repository_of_github_is_written_as_its_tokens_say_it() {
        let main = TrustWords {
            branch: Some("main".into()),
            ..words(Some("acme/site"), &["event_name=push"])
        };
        let trust = trust(&main).ok().unwrap().unwrap();
        assert_eq!(
            json!(trust),
            json!({ "issuer": GITHUB, "claims": {
                "event_name": "push", "ref": "refs/heads/main", "repository": "acme/site",
            } })
        );
        assert!(super::trust(&words(None, &[])).ok().unwrap().is_none());
        for wrong in [
            words(Some("acme"), &[]),
            words(Some("acme/site/x"), &[]),
            words(None, &["sub=x"]),
            words(Some("acme/site"), &["sub"]),
        ] {
            assert!(super::trust(&wrong).is_err());
        }
    }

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
