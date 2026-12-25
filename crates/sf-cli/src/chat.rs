//! `stackforge chat`: the channels an app posts in, connected to those of Slack or Teams. The
//! address a tool gives lets anyone post there: it is read on stdin, sealed in the Vault, and
//! never shown again.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_serve::chat::{self, Tool};
use sf_serve::vault::Vault;
use sf_term::{Term, pad};

use crate::cli::{ChatArgs, ChatCommand, ChatListArgs, InstanceArg};
use crate::codes;
use crate::deploy::{Cloud, answer};
use crate::failure::Failure;
use crate::instance::target;
use crate::observe::{self, event, local, shown, text};
use crate::secrets::{BY, value_on_stdin, vault_failure};

/// The messages shown, latest first.
const MESSAGES: usize = 50;

pub fn run(term: &Term, command: &ChatCommand) -> Result<Exit, Failure> {
    match command {
        ChatCommand::Connect(args) => connect(term, args),
        ChatCommand::List(args) => list(term, args),
        ChatCommand::Test(args) => test(term, args),
        ChatCommand::Disconnect(args) => disconnect(term, args),
    }
}

/// Where the app runs.
enum Server {
    Folder { state: PathBuf, vault: Box<Vault> },
    Cloud { cloud: Box<Cloud>, base: String },
}

impl Server {
    fn find(
        term: &Term,
        command: &str,
        ChatListArgs { app, at }: &ChatListArgs,
    ) -> Result<Self, Failure> {
        observe::label(app)?;
        let (server, place) = if at.cloud || at.org.is_some() || at.instance.is_some() {
            let cloud = Box::new(Cloud::new()?);
            let instance = InstanceArg {
                instance: at
                    .instance
                    .clone()
                    .or_else(|| std::env::var("STACKFORGE_INSTANCE").ok()),
            };
            let org = target(&cloud, at.org.as_deref(), &instance, None)?.address;
            let base = format!("/v1/orgs/{org}/apps/{app}");
            (Self::Cloud { cloud, base }, org)
        } else {
            let state = at.state.as_deref();
            let state = state.unwrap_or_else(|| Path::new(".stackforge/serve"));
            if !state.join("apps").join(app).is_dir() {
                return Err(Failure::new(
                    Finding::error(
                        codes::IO,
                        format!("There is no app {app} in {}.", state.display()),
                    )
                    .help(
                        "pass the folder of the server with --state, or --cloud for Forgeron Cloud",
                    ),
                ));
            }
            let vault = Box::new(Vault::open(state).map_err(|e| vault_failure(state, &e))?);
            let state = state.to_owned();
            let place = state.display().to_string();
            (Self::Folder { state, vault }, place)
        };
        term.header(
            command,
            &format!("{app} in {place}"),
            json!({ "app": app, "where": place }),
        );
        Ok(server)
    }
}

fn check_name(channel: &str) -> Result<(), Failure> {
    if chat::is_channel(channel) {
        return Ok(());
    }
    Err(Failure::new(
        Finding::error(
            codes::BAD_NAME,
            format!("`{channel}` is not the name of a channel in an app."),
        )
        .help("it is the one its code gives, as in `notify({ channel: \"sales\" }, …)`"),
    ))
}

/// How a person calls a tool.
fn called(tool: &str) -> &'static str {
    match tool {
        "slack" => "Slack",
        "teams" => "Teams",
        _ => "an address no longer accepted",
    }
}

fn connect(term: &Term, args: &ChatArgs) -> Result<Exit, Failure> {
    let ChatArgs { channel, of } = args;
    check_name(channel)?;
    let server = Server::find(term, "chat connect", of)?;
    let address = value_on_stdin(&format!(
        "printf %s \"$ADDRESS\" | stackforge chat connect {channel} --app {}",
        of.app
    ))?;
    // Checked here too: a wrong one is told before it goes anywhere.
    let tool = Tool::of(&address).ok_or_else(|| {
        Failure::new(
            Finding::error(
                codes::USAGE,
                "This is not the address of a Slack or a Teams channel.",
            )
            .help(
                "in Slack, add an incoming webhook to the channel; in Teams, add the workflow \
                 \"Send webhook alerts to a channel\"; then copy the address it gives",
            ),
        )
    })?;
    match server {
        Server::Folder { state, vault } => {
            vault
                .set(&of.app, None, &chat::secret(channel), &address, BY)
                .map_err(|e| vault_failure(&state, &e))?;
        }
        Server::Cloud { cloud, base } => {
            let given = json!({ "name": channel, "address": address });
            cloud.post_ok(&format!("{base}/chat-channels"), &given)?;
        }
    }
    term.line(&format!("  {channel} posts in {}.", called(tool.name())));
    term.next(
        &format!("stackforge chat test {channel} --app {}", of.app),
        "to post a first message",
    );
    Ok(term.end(
        Exit::Done,
        json!({ "channel": channel, "tool": tool.name() }),
    ))
}

fn disconnect(term: &Term, args: &ChatArgs) -> Result<Exit, Failure> {
    let ChatArgs { channel, of } = args;
    check_name(channel)?;
    match Server::find(term, "chat disconnect", of)? {
        Server::Folder { state, vault } => {
            vault
                .delete(&of.app, None, &chat::secret(channel), BY)
                .map_err(|e| vault_failure(&state, &e))?;
        }
        Server::Cloud { cloud, base } => {
            let path = format!("{base}/chat-channels/{channel}");
            let (status, body) = cloud.raw("DELETE", &path, &[], "application/json")?;
            answer(status, &body)?;
        }
    }
    term.line(&format!(
        "  {channel} posts nowhere. Its address is erased; it still works for whoever kept it, \
         until you remove it in Slack or Teams."
    ));
    Ok(term.end(Exit::Done, json!({ "channel": channel })))
}

/// The channels of an app and its messages, as the API of Forgeron Cloud gives them.
fn read(state: &Path, vault: &Vault, app: &str) -> Result<Value, Failure> {
    let failed = |e| vault_failure(state, &e);
    let mut channels = Vec::new();
    for secret in vault.list(Some(app)).map_err(failed)? {
        let Some(name) = chat::channel_of(&secret.name).filter(|_| secret.person.is_none()) else {
            continue;
        };
        let address = vault.get(app, None, &secret.name).map_err(failed)?;
        channels.push(json!({
            "name": name,
            "tool": address.as_deref().and_then(Tool::of).map(Tool::name),
            "at": secret.updated_at,
            "by": secret.updated_by,
        }));
    }
    let messages: Vec<Value> = chat::read(state, app, MESSAGES)
        .map_err(|e| Failure::new(Finding::error(codes::IO, e.to_string())))?
        .into_iter()
        .map(|m| {
            json!({
                "id": m.id,
                "channel": m.channel,
                "tag": m.tag,
                "at": jiff::Timestamp::from_millisecond(m.at).map(|t| t.to_string()).ok(),
                "status": m.status,
                "attempts": m.attempts,
                "reason": m.reason,
            })
        })
        .collect();
    Ok(json!({ "channels": channels, "messages": messages }))
}

fn list(term: &Term, args: &ChatListArgs) -> Result<Exit, Failure> {
    let found = match Server::find(term, "chat list", args)? {
        Server::Folder { state, vault } => read(&state, &vault, &args.app)?,
        Server::Cloud { cloud, base } => cloud.get(&format!("{base}/chat-channels"))?,
    };
    let p = term.paint();
    let channels = observe::list(&found, "channels");
    for channel in channels {
        term.event(&event("channel", channel));
        term.line(&format!(
            "  {} {} {}",
            pad(text(channel, "name"), 20),
            pad(called(text(channel, "tool")), 8),
            p.dim(&format!(
                "{} by {}",
                local(text(channel, "at"), "%Y-%m-%d"),
                text(channel, "by")
            )),
        ));
    }
    let messages = observe::list(&found, "messages");
    // What the app asks for and nobody gave: the admin learns the names here.
    let mut missing: Vec<&str> = messages
        .iter()
        .filter(|m| text(m, "status") == "not_connected")
        .map(|m| text(m, "channel"))
        .filter(|name| channels.iter().all(|c| text(c, "name") != *name))
        .collect();
    missing.sort_unstable();
    missing.dedup();
    for name in &missing {
        term.line(&format!(
            "  {} {}",
            pad(name, 20),
            p.yellow("not connected: what the app says there is lost")
        ));
    }
    if channels.is_empty() && missing.is_empty() {
        term.line("  No channel is connected, and the app asked for none in the last 30 days.");
    }
    if !messages.is_empty() {
        term.line("");
    }
    for message in messages {
        term.event(&event("message", message));
        term.line(&format!(
            "  {}  {} {} {}",
            p.dim(&local(text(message, "at"), "%Y-%m-%d %H:%M")),
            pad(&text(message, "status").replace('_', " "), 14),
            pad(text(message, "channel"), 20),
            text(message, "tag"),
        ));
        let reason = text(message, "reason");
        if !reason.is_empty() {
            term.line(&p.dim(&format!("    {}", shown(reason))));
        }
    }
    if let Some(name) = missing.first() {
        term.next(
            &format!("stackforge chat connect {name} --app {}", args.app),
            "to post there, the address on stdin",
        );
    }
    Ok(term.end(
        Exit::Done,
        json!({ "channels": channels.len(), "missing": missing, "messages": messages.len() }),
    ))
}

/// What an admin does about each refusal.
fn advice(reason: &str) -> &'static str {
    match reason {
        "unreachable" => "the tool did not answer: check the network of the server, then try again",
        "channel_is_archived" => "take the channel out of the archive, or connect another one",
        "no_service" | "no_team" | "channel_not_found" | "HTTP 401" | "HTTP 403" | "HTTP 404"
        | "HTTP 410" => {
            "the address no longer works: make a new one in Slack or Teams and connect it"
        }
        _ => "the answer of the tool says why",
    }
}

fn test(term: &Term, args: &ChatArgs) -> Result<Exit, Failure> {
    let ChatArgs { channel, of } = args;
    check_name(channel)?;
    let server = Server::find(term, "chat test", of)?;
    let step = term.step("Post", &format!("one message in {channel}"));
    let (tool, stopped) = match server {
        Server::Folder { state, vault } => {
            let address = vault
                .get(&of.app, None, &chat::secret(channel))
                .map_err(|e| vault_failure(&state, &e))?;
            let to = address.and_then(|a| Tool::of(&a).map(|tool| (a, tool)));
            to.map_or((None, None), |(address, tool)| {
                let tried = chat::try_channel(&address, tool, channel);
                (Some(tool.name().to_owned()), tried.err())
            })
        }
        Server::Cloud { cloud, base } => {
            let tried =
                cloud.post_ok(&format!("{base}/chat-tests"), &json!({ "name": channel }))?;
            let tool = tried.get("tool").and_then(Value::as_str).map(str::to_owned);
            let posted = tried.get("posted") == Some(&Value::Bool(true));
            (tool, (!posted).then(|| text(&tried, "reason").to_owned()))
        }
    };
    let Some(tool) = tool else {
        term.fail(step, "not connected");
        return Err(Failure::new(
            Finding::error(
                codes::CHAT_STOPPED,
                format!("No channel of Slack or Teams is connected to {channel}."),
            )
            .help(format!(
                "stackforge chat connect {channel} --app {}, the address on stdin",
                of.app
            )),
        ));
    };
    if let Some(reason) = stopped {
        let reason = shown(&reason);
        term.fail(step, &reason);
        return Err(Failure::new(
            Finding::error(
                codes::CHAT_STOPPED,
                format!("{} did not take the message: {reason}", called(&tool)),
            )
            .help(advice(&reason)),
        ));
    }
    term.ok(step, &format!("in {}", called(&tool)));
    Ok(term.end(Exit::Done, json!({ "posted": true, "tool": tool })))
}
