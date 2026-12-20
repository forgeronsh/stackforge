//! What the tests of the host share: a host opened on a recording header (in memory, with its
//! clock fixed), as the recordings and the conformance guarantees describe it.

use std::sync::Arc;

use serde_json::Value;
use sf_core::host::{Actor, ResourceKind};
use sf_host::{
    Clock, Directory, FixedSecrets, Host, Integrity, Mailbox, Migration, People, Person,
    PersonKind, Resource, Setup, Storage, TicketBook, Vault,
};
use sf_jobs::Jobs;

/// A host for a recording header (`fixtures/host-api`) or a guarantee's header.
pub fn host_for(header: &Value) -> Host {
    let resources = header["resources"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| {
            let mut resource = Resource::new(
                ResourceKind::parse(r["kind"].as_str().unwrap()).unwrap(),
                r["name"].as_str().unwrap(),
            );
            resource.data_domain = r["data_domain"].as_str().map(str::to_owned);
            resource.read_only = r["data_mode"].as_str() == Some("read");
            resource.per_person = r["scope"].as_str() == Some("person");
            resource.migrations = r["migrations"]
                .as_array()
                .map(|m| {
                    m.iter()
                        .enumerate()
                        .map(|(i, sql)| Migration {
                            name: format!("{i:04}"),
                            sql: sql.as_str().unwrap().to_owned(),
                        })
                        .collect()
                })
                .unwrap_or_default();
            resource
        })
        .collect();
    let tickets = header["tickets"].as_object().cloned().unwrap_or_default();
    let tickets = TicketBook::with(tickets.into_iter().map(|(ticket, actor)| {
        let id = actor["id"].as_str().unwrap().to_owned();
        let actor = if actor["kind"] == "user" {
            Actor::User(id)
        } else {
            Actor::Job(id)
        };
        (ticket, actor)
    }));
    let setup = Setup {
        app_id: header["app"]["id"].as_str().unwrap().to_owned(),
        app_version: header["app"]["version"].as_str().unwrap().to_owned(),
        host_version: "0.0.0".to_owned(),
        resources,
        agreements: header["agreements"]
            .as_array()
            .map(|a| a.iter().map(|d| d.as_str().unwrap().to_owned()).collect())
            .unwrap_or_default(),
        secrets: header["secrets"]
            .as_object()
            .map(|s| {
                s.iter()
                    .map(|(k, v)| (k.clone(), v.as_str().unwrap().to_owned()))
                    .collect()
            })
            .unwrap_or_default(),
        vault: Some(Vault(Arc::new(FixedSecrets {
            person: header["person_secrets"]
                .as_object()
                .map(|people| {
                    people
                        .iter()
                        .map(|(person, values)| {
                            let values = values
                                .as_object()
                                .unwrap()
                                .iter()
                                .map(|(k, v)| (k.clone(), v.as_str().unwrap().to_owned()))
                                .collect();
                            (person.clone(), values)
                        })
                        .collect()
                })
                .unwrap_or_default(),
        }))),
        grants: header["grants"]
            .as_array()
            .map(|a| a.iter().map(|g| g.as_str().unwrap().to_owned()).collect())
            .unwrap_or_default(),
        people: People::Listed(directory(header)),
        integrity: Integrity::parse(header["integrity"].as_str().unwrap_or("development")).unwrap(),
        clock: Clock::Fixed(header["now"].as_str().unwrap().to_owned()),
    };
    let jobs = Arc::new(Jobs::memory().unwrap());
    Host::open(setup, &Storage::Memory, Arc::new(tickets), Some(jobs))
        .unwrap()
        .0
}

/// The directory of a header: its people and teams.
fn directory(header: &Value) -> Directory {
    let text = |v: &Value| v.as_str().map(str::to_owned);
    let people = header["people"]
        .as_object()
        .map(|p| {
            p.iter()
                .map(|(id, m)| {
                    let person = Person {
                        mailbox: Mailbox {
                            email: m["email"].as_str().unwrap().to_owned(),
                            name: text(&m["name"]),
                        },
                        kind: PersonKind::parse(m["kind"].as_str().unwrap_or("member")).unwrap(),
                        teams: m["teams"]
                            .as_array()
                            .map(|t| t.iter().map(|t| t.as_str().unwrap().to_owned()).collect())
                            .unwrap_or_default(),
                        locale: text(&m["locale"]),
                        time_zone: text(&m["time_zone"]),
                        disabled: m["disabled"].as_bool().unwrap_or(false),
                    };
                    (id.clone(), person)
                })
                .collect()
        })
        .unwrap_or_default();
    let teams = header["teams"]
        .as_object()
        .map(|t| {
            t.iter()
                .map(|(id, team)| (id.clone(), team["name"].as_str().unwrap().to_owned()))
                .collect()
        })
        .unwrap_or_default();
    Directory { people, teams }
}
