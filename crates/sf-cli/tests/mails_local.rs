//! The mails of an app in `stackforge dev`, with the real binary and the SDK: a trigger receives
//! one and answers it, the answer to that answer comes back to its subject, and a mail returned
//! tells the app. All of it from another terminal (`stackforge simulate`), and nothing leaves.
//!
//! It needs Bun, as the CI has: it never skips.

#![cfg(test)]

#[expect(dead_code, reason = "this test needs a part of it")]
mod common;

use std::path::Path;
use std::time::Duration;

use common::{DevProcess, end, stackforge};
use serde_json::Value;

const TRIGGERS: &str = r#"import { on, trigger } from "@stackforge/sdk";

export const support = trigger(
  { name: "support-mail", on: on.mail({ address: "support" }) },
  async ({ data: mail }, { email, logger }) => {
    logger.info("received", { subject: mail.subject, reply: mail.reply, thread: mail.thread ?? "" });
    if (mail.thread === undefined)
      await email.reply(mail, { text: "We have it.", thread: `ticket-${mail.tag ?? 0}` });
  },
);

export const returned = trigger(
  { name: "returned", on: on.mailStatus({ status: ["bounced"] }) },
  async ({ data }, { logger }) => logger.info("returned", { thread: data.thread ?? "" }),
);
"#;

const PERMISSIONS: &str = r#"permissions: {
    "email.send": { level: "sensitive", why: "Answer the people who write." },
    "email.receive": { level: "sensitive", why: "Read what people write." },
    "jobs.background": { level: "sensitive", why: "Answer them right away." },"#;

/// Runs a command of `simulate` that must succeed: what it ends with.
fn simulate(project: &Path, args: &[&str]) -> Value {
    let (code, events) = stackforge(project, &[&["simulate"], args].concat());
    assert_eq!(code, 0, "{args:?}: {events:#?}");
    end(&events).clone()
}

#[test]
fn an_app_receives_answers_and_hears_of_a_mail_returned() {
    let work = tempfile::tempdir().unwrap();
    let (code, events) = stackforge(work.path(), &["create", "mails-e2e", "--owner", "me"]);
    assert_eq!(code, 0, "create: {events:#?}");
    let project = work.path().join("mails-e2e");
    let app = std::fs::read_to_string(project.join("app.ts")).unwrap();
    let app = app.replacen("permissions: {", PERMISSIONS, 1);
    std::fs::write(project.join("app.ts"), app).unwrap();
    let triggers = project.join("modules/greetings/triggers");
    std::fs::create_dir_all(&triggers).unwrap();
    std::fs::write(triggers.join("mails.trigger.ts"), TRIGGERS).unwrap();

    let mut dev = DevProcess::start(&project);
    dev.ready_url(Duration::from_secs(120));
    let soon = Duration::from_secs(60);
    let addresses = simulate(&project, &["mail"]);
    let own = "support.local.mails-e2e@apps.localhost";
    assert_eq!(addresses["addresses"][0]["address"], own, "{addresses}");

    // A mail comes in, and the app answers it.
    let mail = ["mail", "support+7", "--from", "lea@client.example"];
    let written = ["--subject", "Down", "--text", "Nothing works"];
    let answer = simulate(&project, &[&mail[..], &written[..]].concat());
    assert_eq!(answer["accepted"], true, "{answer}");
    let answered = dev.wait("the answer", soon, |e| e["kind"] == "mail");
    assert_eq!(answered["to"][0], "lea@client.example", "{answered}");
    assert_eq!(answered["subject"], "Re: Down", "{answered}");
    let eml = std::fs::read_to_string(answered["path"].as_str().unwrap()).unwrap();
    assert!(eml.contains(&format!("<{own}>\r\n")), "{eml}");
    assert!(eml.contains("Auto-Submitted: auto-replied\r\n"), "{eml}");

    // The person answers it: the app knows the subject, and reads their words alone.
    simulate(
        &project,
        &["mail", "--reply", "last", "--text", "Still down"],
    );
    // What the app logs: a line of JSON.
    let line = |event: &Value| -> Value {
        serde_json::from_str(event["line"].as_str().unwrap_or_default()).unwrap_or_default()
    };
    let logged = |message: &'static str| {
        move |e: &Value| {
            let line = line(e);
            line["message"] == message && line["fields"]["thread"] != ""
        }
    };
    let again = dev.wait("the reply", soon, logged("received"));
    let again = &line(&again)["fields"];
    assert_eq!(again["thread"], "ticket-7", "{again}");
    assert_eq!(again["reply"], "Still down", "{again}");
    assert_eq!(again["subject"], "Re: Down", "{again}");

    // A real mail, saved by a mail program; then one to an address the app does not have.
    let file = project.join("down.eml");
    let raw = "From: Max <max@client.example>\r\nSubject: =?utf-8?Q?En_pi=C3=A8ces?=\r\nMessage-ID: <1@client.example>\r\n\r\nPlus rien\r\n";
    std::fs::write(&file, raw).unwrap();
    simulate(&project, &["mail", "support", "--file", "down.eml"]);
    let answered = dev.wait("the answer to the file", soon, |e| e["kind"] == "mail");
    assert_eq!(answered["subject"], "Re: En pièces", "{answered}");
    let refused = simulate(&project, &["mail", "sales", "--text", "Hello"]);
    assert_eq!(refused["accepted"], false, "{refused}");

    // The server of the recipient sends the answer back.
    let id = answered["message_id"].as_str().unwrap();
    assert_eq!(simulate(&project, &["bounce", id])["status"], "bounced");
    let returned = dev.wait("the return", soon, logged("returned"));
    assert_eq!(
        line(&returned)["fields"]["thread"],
        "ticket-0",
        "{returned}"
    );
    let (code, _) = stackforge(&project, &["simulate", "bounce", id]);
    assert_eq!(code, 1);
    dev.stop();

    // What became of them all, the latest first: never their content.
    let (code, listed) = stackforge(&project, &["mail", "list"]);
    assert_eq!(code, 0);
    let mails: Vec<&Value> = listed.iter().filter(|e| e["event"] == "mail").collect();
    let of = |direction: &str| mails.iter().filter(|m| m["direction"] == direction).count();
    assert_eq!((of("sent"), of("received")), (2, 3), "{mails:?}");
    let bounced = mails.iter().find(|m| m["status"] == "bounced").unwrap();
    assert_eq!(bounced["email"], "max@client.example");
}
