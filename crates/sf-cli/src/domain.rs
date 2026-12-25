//! `stackforge domain`: the domains of an Organization's own where its apps are opened, on
//! Forgeron Cloud. A server of one's own has them in its `host.toml`.

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_term::{Term, pad};

use crate::cli::{DomainAddArgs, DomainArgs, DomainCommand, DomainListArgs};
use crate::deploy::{Cloud, answer};
use crate::failure::Failure;
use crate::instance::target;
use crate::observe::{encoded, event, list, shown, text};

pub fn run(term: &Term, command: &DomainCommand) -> Result<Exit, Failure> {
    match command {
        DomainCommand::Add(args) => add(term, args),
        DomainCommand::List(args) => show_all(term, args),
        DomainCommand::Check(args) => check(term, args),
        DomainCommand::Primary(args) => primary(term, args),
        DomainCommand::Remove(args) => remove(term, args),
    }
}

/// The Organization's domains at the deploy API.
fn domains_of(term: &Term, command: &str, at: &DomainListArgs) -> Result<(Cloud, String), Failure> {
    let cloud = Cloud::new()?;
    let org = target(&cloud, at.org.as_deref(), &at.instance, None)?.address;
    term.header(command, &format!("in {org}"), json!({ "where": org }));
    let base = format!("/v1/orgs/{org}/domains");
    Ok((cloud, base))
}

fn add(term: &Term, args: &DomainAddArgs) -> Result<Exit, Failure> {
    let (cloud, base) = domains_of(term, "domain add", &args.at)?;
    let domain = cloud.post_ok(&base, &json!({ "app": args.app, "host": args.host }))?;
    Ok(one(term, &domain))
}

fn check(term: &Term, args: &DomainArgs) -> Result<Exit, Failure> {
    let (cloud, base) = domains_of(term, "domain check", &args.at)?;
    let path = format!("{base}/{}/check", encoded(&args.host));
    let domain = cloud.post_ok(&path, &json!({}))?;
    Ok(one(term, &domain))
}

fn primary(term: &Term, args: &DomainArgs) -> Result<Exit, Failure> {
    let (cloud, base) = domains_of(term, "domain primary", &args.at)?;
    let path = format!("{base}/{}/primary", encoded(&args.host));
    let domain = cloud.post_ok(&path, &json!({}))?;
    Ok(one(term, &domain))
}

fn remove(term: &Term, args: &DomainArgs) -> Result<Exit, Failure> {
    let (cloud, base) = domains_of(term, "domain remove", &args.at)?;
    let path = format!("{base}/{}", encoded(&args.host));
    let (status, body) = cloud.raw("DELETE", &path, &[], "application/json")?;
    answer(status, &body)?;
    term.line("  Removed. You can take its line out of your DNS.");
    Ok(term.end(Exit::Done, json!({ "removed": args.host })))
}

fn show_all(term: &Term, args: &DomainListArgs) -> Result<Exit, Failure> {
    let (cloud, base) = domains_of(term, "domain list", args)?;
    let found = cloud.get(&base)?;
    let domains = list(&found, "domains");
    for domain in domains {
        term.event(&event("domain", domain));
        show(term, domain);
    }
    if domains.is_empty() {
        term.line("  No domain of your own.");
        term.next(
            "stackforge domain add support.example.com --app <app>",
            "to open an app at one",
        );
    }
    Ok(term.end(Exit::Done, json!({ "domains": domains.len() })))
}

/// A domain after a change: where it stands, and what its owner does next.
fn one(term: &Term, domain: &Value) -> Exit {
    show(term, domain);
    if text(domain, "state") != "live" {
        let host = shown(text(domain, "host"));
        term.next(
            &format!("stackforge domain check {host}"),
            "to look again now; Forgeron Cloud does it by itself too",
        );
    }
    term.end(Exit::Done, json!({ "domain": domain }))
}

fn state(domain: &Value) -> &'static str {
    match text(domain, "state") {
        "live" => "live",
        "checking" => "certificate on its way",
        "broken" => "out of service",
        _ => "waiting for your DNS",
    }
}

fn show(term: &Term, domain: &Value) {
    let p = term.paint();
    let main = domain.get("main") == Some(&Value::Bool(true));
    term.line(&format!(
        "  {} {} {}{}",
        pad(&shown(text(domain, "host")), 34),
        pad(&shown(text(domain, "app")), 24),
        state(domain),
        if main { ", main" } else { "" },
    ));
    let reason = text(domain, "reason");
    if !reason.is_empty() {
        term.line(&p.dim(&format!("    {}", shown(reason))));
    }
    if matches!(text(domain, "state"), "waiting" | "broken") {
        for line in list(domain, "dns") {
            term.line(&format!(
                "    {}  {}  {}",
                shown(text(line, "name")),
                text(line, "type"),
                shown(text(line, "value")),
            ));
        }
    }
}
