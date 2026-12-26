//! `stackforge webhooks`: the addresses the events of an Organization's apps are sent to. The
//! same commands change a server on this computer (`--state`), while it runs too, and an
//! Organization on Forgeron Cloud (`--cloud`, `--org`). A secret is shown once, when it is made.

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_members::WebhookChange;
use sf_serve::vault::Vault;
use sf_serve::webhooks_out::{WebhookError, change_webhook};
use sf_term::{Term, pad};

use crate::cli::{AiWhere, WebhookArgs, WebhooksArgs, WebhooksCommand};
use crate::codes;
use crate::failure::Failure;
use crate::org_place::{Place, failed};

/// Who an address given here is said to come from.
const BY: &str = "cli";

struct Server(Place);

impl Server {
    fn find(term: &Term, at: &AiWhere) -> Result<Self, Failure> {
        let dev = "`stackforge dev` sends no webhook, a test reads them (docs/webhooks.md)";
        Place::find(term, at, "webhooks", dev).map(Self)
    }

    /// `{ webhooks }`
    fn read(&self) -> Result<Value, Failure> {
        match &self.0 {
            Place::Here { members, .. } => {
                Ok(json!({ "webhooks": members.webhooks().map_err(|e| failed(&e))? }))
            }
            Place::Cloud { cloud, path } => cloud.get(path),
        }
    }

    /// `{ webhooks, id?, secret? }`
    fn change(&self, change: &WebhookChange) -> Result<Value, Failure> {
        match &self.0 {
            Place::Here { members, state } => {
                let io = |e: String| Failure::new(Finding::error(codes::IO, e));
                let vault = Vault::shared(state).map_err(|e| io(e.to_string()))?;
                let made = change_webhook(members, &vault, change, BY).map_err(|e| match &e {
                    WebhookError::Members(e) => failed(e),
                    _ => io(e.to_string()),
                })?;
                let mut found = self.read()?;
                if let (Some(made), Some(fields)) = (made, found.as_object_mut()) {
                    fields.insert("id".into(), json!(made.id));
                    fields.insert("secret".into(), json!(made.secret));
                }
                Ok(found)
            }
            Place::Cloud { cloud, path } => cloud.post_ok(path, &json!(change)),
        }
    }
}

pub fn run(term: &Term, args: &WebhooksArgs) -> Result<Exit, Failure> {
    let Some(command) = &args.change else {
        let found = Server::find(term, &args.at)?.read()?;
        return Ok(show(term, &found));
    };
    let id = |args: &WebhookArgs| args.id.clone();
    let (at, change) = match command {
        WebhooksCommand::Add(args) => (
            &args.at,
            WebhookChange::Add {
                app: args.app.clone(),
                url: args.url.clone(),
                events: args.events.clone(),
            },
        ),
        WebhooksCommand::Events(args) => (
            &args.at,
            WebhookChange::Events {
                id: args.id.clone(),
                events: args.events.clone(),
            },
        ),
        WebhooksCommand::Stop(args) => (&args.at, WebhookChange::Stop { id: id(args) }),
        WebhooksCommand::Start(args) => (&args.at, WebhookChange::Start { id: id(args) }),
        WebhooksCommand::NewSecret(args) => (&args.at, WebhookChange::NewSecret { id: id(args) }),
        WebhooksCommand::Remove(args) => (&args.at, WebhookChange::Remove { id: id(args) }),
    };
    let found = Server::find(term, at)?.change(&change)?;
    Ok(show(term, &found))
}

fn show(term: &Term, found: &Value) -> Exit {
    let text = |of: &Value, key: &str| of.get(key).and_then(Value::as_str).unwrap_or("").to_owned();
    let list = |of: &Value, key: &str| {
        let items = of.get(key).and_then(Value::as_array);
        items.cloned().unwrap_or_default()
    };
    let webhooks = list(found, "webhooks");
    if webhooks.is_empty() {
        term.line("  No webhook: `stackforge webhooks add crm https://… deal.won` adds one.");
    }
    for webhook in &webhooks {
        let events: Vec<String> = list(webhook, "events")
            .iter()
            .filter_map(|event| event.as_str().map(str::to_owned))
            .collect();
        term.line(&format!(
            "  {}{}",
            pad(&text(webhook, "app"), 16),
            text(webhook, "url")
        ));
        let state = match text(webhook, "stopped").as_str() {
            "" => "",
            "gone" => ", stopped: the address answered 410",
            _ => ", stopped",
        };
        let last = webhook.get("last").filter(|last| !last.is_null());
        let last = last.map_or_else(
            || "nothing sent yet".to_owned(),
            |last| {
                let answer = last.get("status").and_then(Value::as_u64);
                let answer = answer.map_or_else(|| "no answer".to_owned(), |s| s.to_string());
                format!("last sent {}: {answer}", text(last, "at"))
            },
        );
        term.line(&format!(
            "    {}  {}  {last}{state}",
            text(webhook, "id"),
            events.join(" ")
        ));
    }
    if found.get("secret").is_some() {
        term.line("");
        term.line(&format!(
            "  {}  {}",
            text(found, "id"),
            text(found, "secret")
        ));
        term.line("  Give it to who receives the events, to check them: it is not shown again.");
    }
    term.end(Exit::Done, found.clone())
}
