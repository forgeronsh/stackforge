//! Where an Organization's machines and webhooks are kept: with a server on this computer
//! (`--state`), changed while it runs too, or on Forgeron Cloud (`--cloud`, `--org`).

use std::path::PathBuf;

use serde_json::json;
use sf_diagnostics::Finding;
use sf_members::{MemberError, Members};
use sf_term::Term;

use crate::cli::{AiWhere, InstanceArg};
use crate::codes;
use crate::deploy::Cloud;
use crate::failure::Failure;

pub enum Place {
    Here {
        members: Box<Members>,
        state: PathBuf,
    },
    /// `path`: what the control plane calls it, `/v1/orgs/<org>/<what>`.
    Cloud { cloud: Box<Cloud>, path: String },
}

impl Place {
    /// `what` is the command, and its name in the control plane. `dev` says what to do in
    /// development.
    pub fn find(term: &Term, at: &AiWhere, what: &str, dev: &str) -> Result<Self, Failure> {
        let header = |place: &str| term.header(what, place, json!({ "where": place }));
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
                path: format!("/v1/orgs/{org}/{what}"),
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
                .help(format!("pass --state <folder> for a server on this computer, --cloud for Forgeron Cloud; {dev}")),
            ));
        };
        header(&state.display().to_string());
        Ok(Self::Here {
            members: Box::new(members),
            state,
        })
    }
}

/// What the store refused is the command's mistake; the rest is the computer's.
pub fn failed(error: &MemberError) -> Failure {
    let code = match error {
        MemberError::Refused(_) => codes::USAGE,
        _ => codes::IO,
    };
    Failure::new(Finding::error(code, error.to_string()))
}
