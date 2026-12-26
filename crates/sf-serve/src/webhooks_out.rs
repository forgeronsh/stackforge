//! The webhooks the apps of a server send: the addresses are with its members, their secrets in
//! its Vault. The server reads them at each send, so a change made beside it (`stackforge
//! webhooks`) counts at once.

use std::sync::Arc;

use sf_core::host::{ErrorKind, HostError};
use sf_host::{OLD_SECRET_SECONDS, WebhookTarget, WebhookTargets, refused_webhook, webhook_secret};
use sf_members::{LastTry, MemberError, Members, WebhookChange};

use crate::outside::private_hosts;
use crate::sign_in::{Org, now};
use crate::vault::{Vault, VaultError};

/// The label the secrets are kept under: no app can be called this.
const LABEL: &str = "sf:webhooks";

/// The name of a secret in the Vault: the one in use, or the one it replaced.
fn slot(id: &str, before: bool) -> String {
    format!("{id}.{}", if before { "before" } else { "now" })
}

/// Why a change was not made.
#[derive(Debug, thiserror::Error)]
pub enum WebhookError {
    #[error(transparent)]
    Members(#[from] MemberError),
    #[error(transparent)]
    Vault(#[from] VaultError),
    #[error("no randomness: {0}")]
    Random(#[from] getrandom::Error),
}

/// A secret just made: shown once.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewSecret {
    pub id: String,
    pub secret: String,
}

/// Makes one change; a new secret is told here and never again.
///
/// # Errors
/// `MemberError::Refused`, in a sentence for whoever asked; or when a store fails.
pub fn change_webhook(
    members: &Members,
    vault: &Vault,
    change: &WebhookChange,
    by: &str,
) -> Result<Option<NewSecret>, WebhookError> {
    if let WebhookChange::Add { url, .. } = change {
        let open = private_hosts();
        let private = |host: &str| open.iter().any(|o| o.eq_ignore_ascii_case(host));
        if let Some(why) = refused_webhook(url, private) {
            return Err(MemberError::Refused(why).into());
        }
    }
    let id = members.change_webhook(change, by, now())?;
    match change {
        WebhookChange::Remove { .. } => forget(vault, &id, by)?,
        WebhookChange::Add { .. } | WebhookChange::NewSecret { .. } => {
            if let Some(old) = vault.get(LABEL, None, &slot(&id, false))? {
                vault.set(LABEL, None, &slot(&id, true), &old, by)?;
            }
            let mut random = [0_u8; 32];
            getrandom::fill(&mut random)?;
            let secret = webhook_secret(random);
            vault.set(LABEL, None, &slot(&id, false), &secret, by)?;
            return Ok(Some(NewSecret { id, secret }));
        }
        _ => {}
    }
    Ok(None)
}

pub(crate) fn forget(vault: &Vault, id: &str, by: &str) -> Result<(), VaultError> {
    for before in [false, true] {
        vault.delete(LABEL, None, &slot(id, before), by)?;
    }
    Ok(())
}

/// The addresses of one app of the server.
struct AppWebhooks {
    org: Arc<Org>,
    app: String,
}

pub(crate) fn for_app(org: &Arc<Org>, app: &str) -> Arc<dyn WebhookTargets> {
    Arc::new(AppWebhooks {
        org: Arc::clone(org),
        app: app.to_owned(),
    })
}

fn failed(error: impl std::fmt::Display) -> HostError {
    HostError::new(ErrorKind::Internal, error.to_string())
}

impl WebhookTargets for AppWebhooks {
    fn listening(&self, event: &str) -> Result<Vec<String>, HostError> {
        let members = self.org.members();
        members.webhooks_listening(&self.app, event).map_err(failed)
    }

    fn open(&self, id: &str, event: &str) -> Result<Option<WebhookTarget>, HostError> {
        if !self.listening(event)?.iter().any(|one| one == id) {
            return Ok(None);
        }
        let found = self.org.members().webhook_address(id).map_err(failed)?;
        let Some((url, renewed)) = found else {
            return Ok(None);
        };
        let vault = self.org.vault().map_err(failed)?;
        let read = |before| vault.get(LABEL, None, &slot(id, before)).map_err(failed);
        let mut secrets: Vec<String> = read(false)?.into_iter().collect();
        if renewed.is_some_and(|at| now() - at < OLD_SECRET_SECONDS) {
            secrets.extend(read(true)?);
        }
        Ok((!secrets.is_empty()).then_some(WebhookTarget { url, secrets }))
    }

    fn tried(&self, id: &str, at: &str, status: Option<u16>) -> Result<(), HostError> {
        let last = LastTry {
            at: at.to_owned(),
            status,
        };
        self.org.members().webhook_tried(id, &last).map_err(failed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sign_in::{AppInfo, SignInConfig};

    #[test]
    fn an_address_signs_with_its_secret_then_with_both() {
        let dir = tempfile::tempdir().unwrap();
        let crm = AppInfo {
            leaving: vec!["deal.won".to_owned()],
            ..AppInfo::default()
        };
        let apps = [("crm".to_owned(), crm)].into();
        let org = Org::open(
            dir.path(),
            "moreau.test",
            SignInConfig::default(),
            apps,
            |_| {},
        );
        let org = Arc::new(org.unwrap());
        let vault = org.vault().unwrap();
        let change = |change| {
            let made = change_webhook(&org.members(), &vault, &change, "cli");
            made.unwrap()
        };
        let first = change(WebhookChange::Add {
            app: "crm".into(),
            url: "https://hooks.example.com/crm".into(),
            events: vec!["deal.won".into()],
        })
        .unwrap();
        let targets = for_app(&org, "crm");
        let secrets = || {
            let open = targets.open(&first.id, "deal.won").unwrap();
            open.map(|target| target.secrets)
        };
        assert_eq!(targets.listening("deal.won").unwrap(), [first.id.as_str()]);
        assert_eq!(secrets(), Some(vec![first.secret.clone()]));
        assert!(
            for_app(&org, "erp")
                .open(&first.id, "deal.won")
                .unwrap()
                .is_none()
        );

        let id = first.id.clone();
        let second = change(WebhookChange::NewSecret { id }).unwrap();
        assert_eq!(secrets(), Some(vec![second.secret, first.secret.clone()]));

        // The app leaves the server: the address and its secrets go with it.
        org.forget_app("crm");
        assert_eq!(secrets(), None);
        for before in [false, true] {
            let kept = vault.get(LABEL, None, &slot(&first.id, before)).unwrap();
            assert_eq!(kept, None);
        }
    }
}
