//! `stackforge login`, `whoami` and `logout`: the Identity of this computer in the developer's
//! Forgeron Cloud account (C9). The work is in sf-identity; here the address, the folder, and
//! what a person reads.

use std::path::PathBuf;

use serde_json::json;
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_identity::{Client, IdentityError, IdentitySubject, KeyStore, Prompt, Saved, Settings};
use sf_term::Term;

use crate::cli::LoginArgs;
use crate::codes;
use crate::failure::Failure;

/// Another address for Forgeron Cloud's console (a test deployment).
const ACCOUNT_URL: &str = "STACKFORGE_ACCOUNT_URL";
/// Where Forgeron Cloud's console answers.
pub const DEFAULT_ACCOUNT_URL: &str = "https://console.forgeron.sh";

fn home() -> Result<PathBuf, Failure> {
    let var = |name: &str| {
        std::env::var_os(name)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    };
    var("STACKFORGE_HOME")
        .or_else(|| var("XDG_CONFIG_HOME").map(|p| p.join("stackforge")))
        .or_else(|| var("APPDATA").map(|p| p.join("stackforge")))
        .or_else(|| var("HOME").map(|p| p.join(".config").join("stackforge")))
        .ok_or_else(|| {
            Failure::new(Finding::error(
                codes::IO,
                "No folder for the Identity: set STACKFORGE_HOME.",
            ))
        })
}

/// The handle `me` stands for here: the person signed in on this computer, if any.
pub(crate) fn my_handle() -> Option<String> {
    sf_identity::saved_handle(&home().ok()?)
}

pub(crate) fn settings() -> Result<(Settings, Client), Failure> {
    // Forgeron Cloud's console, unless another address is set (a test deployment).
    let account_url = std::env::var(ACCOUNT_URL)
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| DEFAULT_ACCOUNT_URL.to_owned());
    let client = Client::new(&account_url).map_err(failure)?;
    let home = home()?;
    let store = KeyStore::default_for(&home);
    Ok((
        Settings {
            account_url,
            home,
            store,
        },
        client,
    ))
}

pub(crate) fn failure(error: IdentityError) -> Failure {
    let finding = match &error {
        IdentityError::NotSignedIn => Finding::error(
            codes::NOT_SIGNED_IN,
            "This computer is not signed in to Forgeron Cloud.",
        )
        .help("run `stackforge login`"),
        IdentityError::Expired(_) => Finding::error(codes::CLOUD_REFUSED, error.to_string())
            .help("run `stackforge login` again"),
        IdentityError::Refused(reason) => Finding::error(
            codes::CLOUD_REFUSED,
            match reason.as_str() {
                "access_denied" => "The sign-in was denied in the browser.".to_owned(),
                "expired_token" => "The code expired before it was approved.".to_owned(),
                other => format!("Forgeron Cloud refused: {other}."),
            },
        )
        .help("run `stackforge login` again"),
        IdentityError::Unreachable(_) => {
            Finding::error(codes::CLOUD_UNREACHABLE, error.to_string())
        }
        IdentityError::Store(_)
        | IdentityError::Io(_)
        | IdentityError::Corrupt(_)
        | IdentityError::Random(_) => Finding::error(codes::IO, error.to_string()),
    };
    Failure::new(finding)
}

/// This computer's name, as the account lists it.
fn host_name() -> String {
    let from_env = ["HOSTNAME", "COMPUTERNAME"]
        .iter()
        .find_map(|v| std::env::var(v).ok().filter(|n| !n.trim().is_empty()));
    from_env
        .or_else(|| {
            std::fs::read_to_string("/etc/hostname")
                .ok()
                .map(|n| n.trim().to_owned())
                .filter(|n| !n.is_empty())
        })
        .unwrap_or_else(|| "This computer".to_owned())
}

fn who(saved: &Saved) -> (String, serde_json::Value) {
    let identity = serde_json::to_value(&saved.identity).unwrap_or_default();
    let until = saved.identity.expires_at.format("%Y-%m-%d %H:%M UTC");
    let text = match &saved.identity.subject {
        IdentitySubject::Person {
            handle,
            name,
            device,
            ..
        } => format!(
            "{} ({}), on {}, until {until}",
            handle.as_str(),
            name.as_str(),
            device.name.as_str()
        ),
        _ => format!("Identity until {until}"),
    };
    (text, identity)
}

pub fn login(term: &Term, args: &LoginArgs) -> Result<Exit, Failure> {
    let (settings, client) = settings()?;
    let name = args.name.clone().unwrap_or_else(host_name);
    term.header("login", &settings.account_url, json!({ "device": name }));
    let mut show = |prompt: &Prompt| {
        let code = format!(
            "{}-{}",
            prompt.user_code.get(..4).unwrap_or_default(),
            prompt.user_code.get(4..).unwrap_or_default()
        );
        term.line(&format!("  Your code: {code}"));
        term.link("Open", &prompt.verification_uri_complete);
        term.line(&format!(
            "  Approve this computer with your passkey within {} minutes.\n",
            prompt.expires_in / 60
        ));
        term.event(&json!({
            "event": "device-code",
            "userCode": prompt.user_code,
            "verificationUri": prompt.verification_uri,
            "verificationUriComplete": prompt.verification_uri_complete,
            "expiresIn": prompt.expires_in,
        }));
    };
    let step = term.step("Wait", "for your approval in the browser");
    let saved = sf_identity::login(
        &settings,
        &client,
        &name,
        &mut show,
        &mut std::thread::sleep,
    );
    let saved = match saved {
        Ok(saved) => saved,
        Err(error) => {
            term.fail(step, "not signed in");
            return Err(failure(error));
        }
    };
    let (text, identity) = who(&saved);
    term.ok(step, &text);
    Ok(term.end(Exit::Done, json!({ "identity": identity })))
}

pub fn whoami(term: &Term) -> Result<Exit, Failure> {
    let (settings, client) = settings()?;
    let saved = sf_identity::current(&settings, &client, sf_identity::now()).map_err(failure)?;
    let (text, identity) = who(&saved);
    term.line(&text);
    if saved.renewed {
        term.line("Renewed just now.");
    }
    Ok(term.end(
        Exit::Done,
        json!({ "identity": identity, "renewed": saved.renewed }),
    ))
}

pub fn logout(term: &Term) -> Result<Exit, Failure> {
    let (settings, client) = settings()?;
    let forgot = sf_identity::logout(&settings, &client, sf_identity::now()).map_err(failure)?;
    term.line(if forgot {
        "Signed out: this computer's key is forgotten."
    } else {
        "This computer was not signed in."
    });
    Ok(term.end(Exit::Done, json!({ "signedOut": forgot })))
}
