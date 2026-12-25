//! `stackforge verify`: who sealed a version, for whom, how it was built and what it may do, in
//! words. A `.sfb` file, or a version an Organization keeps, fetched as the `.sfb` it installed.
//!
//! The checks are the server's own (`sf_install::seal`, C9), against Forgeron Cloud's trust root
//! or one given by `--root` (a self-hosted Organization's, or offline). What this computer cannot
//! check, it says: the public record of seals and Clearances, and revocations when Forgeron's list
//! cannot be read, are left to the server that installs.

use std::path::{Path, PathBuf};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use sf_contract::revocations::Revocations;
use sf_contract::trust_root::TrustRoot;
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_identity::RawCall;
use sf_install::certificate::IdentityCertificate;
use sf_install::seal::{self, Asks};
use sf_install::{Distribution, Policy, TrustLevel};
use sf_term::Term;

use crate::cli::VerifyArgs;
use crate::codes;
use crate::deploy::{Cloud, answer};
use crate::failure::Failure;
use crate::identity::{failure, settings};

/// The largest bundle fetched from an Organization.
const BUNDLE_BYTES: u64 = 256 * 1024 * 1024;

pub fn run(term: &Term, args: &VerifyArgs, verbose: bool) -> Result<Exit, Failure> {
    term.header("verify", &args.target, json!({ "target": args.target }));

    let step = term.step("Bundle", "reading");
    let read = open(args).and_then(|opened| {
        let index = sf_bundle::index(&opened.files).map_err(|e| unusable(&args.target, &e))?;
        Ok((opened, index))
    });
    let (Opened { files, from }, index) = match read {
        Ok(read) => read,
        Err(error) => {
            term.fail(step, "not readable");
            return Err(error);
        }
    };
    let problems = sf_bundle::verify(&index, &files);
    if !problems.is_empty() {
        term.fail(step, "does not match its bundle.json");
        let finding = Finding::error(
            codes::BUNDLE_MISMATCH,
            "The bundle was changed after it was built",
        );
        return Err(Failure::new(
            problems
                .iter()
                .take(5)
                .fold(finding, |f, p| f.note(p.describe())),
        ));
    }
    let digest = sf_bundle::digest(&index).map_err(|e| unusable(&args.target, &e.into()))?;
    let listed = index
        .get("files")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    let manifest: Value = files
        .get("manifest.json")
        .and_then(|bytes| serde_json::from_slice(bytes).ok())
        .unwrap_or(Value::Null);
    let app = text(&manifest, "/app/id").unwrap_or_default();
    let version = text(&manifest, "/app/version").unwrap_or_default();
    // Good seals on another version would say nothing of the one asked for.
    if let Some(sent) = &from
        && (sent.app != app || sent.version != version)
    {
        term.fail(step, "another version");
        return Err(Failure::new(Finding::error(
            codes::BUNDLE_MISMATCH,
            format!(
                "{} answered {} with {app}@{version}",
                sent.organization, args.target
            ),
        )));
    }
    term.ok(step, &format!("{listed} files, all match bundle.json"));

    let step = term.step("Seals", "checking");
    let root = match trust_root(args.root.as_deref()) {
        Ok(root) => root,
        Err(error) => {
            term.fail(step, "no trust root to check them against");
            return Err(error);
        }
    };
    let signature = files.get(sf_bundle::BUNDLE_SIGNATURE).map(Vec::as_slice);
    let known: Vec<String> = authority_ids(&root);
    // Sealed for the Organization that keeps it; a file alone is read for the one it names.
    let organization = from
        .map(|sent| sent.organization)
        .or_else(|| args.org.clone())
        .or_else(|| {
            text(
                &statement(signature, |key| {
                    known.iter().any(|k| k == key) || key.starts_with("identity-certificate:")
                })?,
                "/predicate/signedFor",
            )
        });
    let permissions = seal::permission_ids(&manifest);
    let (exceptional, usual): (Vec<String>, Vec<String>) = permissions
        .into_iter()
        .partition(|p| p.starts_with("system.") || p.starts_with("feature."));
    // Forgeron's list says nothing of another trust root.
    let revocations = if args.root.is_none() {
        revocations(&root)
    } else {
        None
    };
    let policy = Policy {
        root,
        revoked: revocations
            .as_ref()
            .map(Policy::revoked_from)
            .unwrap_or_default(),
        stolen_since: revocations
            .as_ref()
            .map(Policy::stolen_from)
            .unwrap_or_default(),
        organization: organization.unwrap_or_default(),
        // A development version is read as what it is, not refused.
        developer_mode: true,
        only_trusted: false,
        // What an instance asks for on top is its own to check.
        instance: None,
        official_builds_only: false,
        isolation: None,
    };
    let asks = Asks {
        app_id: &app,
        version: &version,
        // Clearances travel with an install, not in the bundle.
        permissions: &usual,
    };
    let verified = match seal::verify(&digest, signature, &asks, &[], &policy, sf_identity::now()) {
        Ok(verified) if verified.distribution == Distribution::Unverified => {
            term.fail(step, "none this trust root knows");
            return Err(Failure::new(
                Finding::error(
                    codes::NO_TRUSTED_SEAL,
                    "The bundle has no seal this trust root knows",
                )
                .note(if signature.is_none() {
                    "it is not sealed at all: `stackforge build` makes such bundles"
                } else {
                    "it is sealed, by keys that are not in the trust root"
                })
                .help("it installs only as Unverified, where an owner allows it"),
            ));
        }
        Ok(verified) => verified,
        Err(refusal) => {
            term.fail(step, "refused");
            let finding = Finding::error(refusal.code, refusal.message.clone());
            return Err(Failure::new(
                refusal
                    .details
                    .iter()
                    .fold(finding, |f, line| f.note(line.clone())),
            ));
        }
    };
    let release =
        statement(signature, |key| verified.relies.iter().any(|r| r == key)).unwrap_or(Value::Null);
    let level = match verified.level {
        TrustLevel::Official => "Official, by Forgeron",
        TrustLevel::Partner => "a Partner's app",
        TrustLevel::Developer => "a developer's app",
    };
    term.ok(step, &format!("good · {level}"));

    let of = |path: &str| text(&release, path).unwrap_or_default();
    let signed_for = text(&release, "/predicate/signedFor");
    let owner = of("/predicate/owner/handle");
    row(
        term,
        "Publisher",
        &match &signed_for {
            Some(org) if *org != owner => format!("@{owner}, for {org}"),
            _ => format!("@{owner}"),
        },
    );
    let signer = of("/predicate/signer/identity");
    let via = of("/predicate/signer/via");
    row(
        term,
        "Build",
        &match via.as_str() {
            "build-worker" => format!(
                "Forgeron Cloud, from source ({})",
                signer.trim_start_matches("forgeron-build/")
            ),
            "ci" => format!("a CI job: {signer}"),
            "service-key" => format!("a CI job, by a service key: {signer}"),
            _ => match &verified.publisher {
                Some(by) => format!("@{}'s computer", by.handle),
                None => format!("a developer's computer: {signer}"),
            },
        },
    );
    let sensitive = manifest
        .get("permissions")
        .and_then(Value::as_object)
        .map_or(0, |all| {
            all.values()
                .filter(|p| p.get("level").and_then(Value::as_str) == Some("sensitive"))
                .count()
        });
    row(
        term,
        "Permissions",
        &format!(
            "{} · {sensitive} sensitive · {} that need a Clearance",
            usual.len() + exceptional.len(),
            exceptional.len()
        ),
    );
    if verbose {
        row(term, "Digest", &digest);
        row(term, "Keys", &verified.sealed_by.join(", "));
        row(
            term,
            "Trust root",
            &format!(
                "version {}, until {}",
                policy.root.version,
                policy.root.expires_at.format("%Y-%m-%d")
            ),
        );
    }

    let p = term.paint();
    let place = signed_for
        .as_ref()
        .map_or("in any Organization".to_owned(), |org| {
            format!("only in {org}")
        });
    let (label, what) = match verified.distribution {
        Distribution::Internal => (p.green("Internal"), format!("installs {place}")),
        Distribution::Catalog => (p.green("Catalog"), format!("installs {place}")),
        Distribution::Development => (
            p.yellow("Development"),
            format!(
                "installs {place}, in developer mode, until {}",
                verified.expires_at.as_deref().unwrap_or("it expires")
            ),
        ),
        Distribution::Unverified => (p.red("Unverified"), String::new()),
    };
    term.line("");
    term.line(&format!("  {label} {}", p.dim(&format!("· {what}"))));
    term.line(&format!(
        "  {}",
        p.dim(if revocations.is_some() {
            "Not checked here: the public record and Clearances."
        } else {
            "Not checked here: the public record, revocations and Clearances."
        })
    ));
    Ok(term.end(
        Exit::Done,
        json!({
            "app": asks.app_id,
            "version": asks.version,
            "digest": digest,
            "level": verified.level.as_str(),
            "distribution": verified.distribution.as_str(),
            "publisher": owner,
            "signedFor": signed_for,
            "signer": release.pointer("/predicate/signer"),
            "sealedBy": verified.sealed_by,
            "expiresAt": verified.expires_at,
            "clearancesNeeded": exceptional,
            "notChecked": if revocations.is_some() {
                json!(["record", "clearances"])
            } else {
                json!(["record", "revocations", "clearances"])
            },
        }),
    ))
}

fn row(term: &Term, label: &str, value: &str) {
    term.line(&format!("    {}{value}", sf_term::pad(label, 13)));
}

fn text(value: &Value, path: &str) -> Option<String> {
    value.pointer(path)?.as_str().map(str::to_owned)
}

fn unusable(target: &str, error: &sf_bundle::BundleError) -> Failure {
    Failure::new(Finding::error(
        codes::BUNDLE_MISMATCH,
        format!("{target} cannot be used: {error}"),
    ))
}

/// What was asked for, and the version it has to be when an Organization sent it.
struct Opened {
    files: sf_bundle::Files,
    from: Option<Sent>,
}

/// What an Organization was asked for.
struct Sent {
    organization: String,
    app: String,
    version: String,
}

fn open(args: &VerifyArgs) -> Result<Opened, Failure> {
    let path = PathBuf::from(&args.target);
    if path.is_file() || args.target.ends_with(".sfb") {
        let files = sf_bundle::read_sfb(&path).map_err(|e| unusable(&args.target, &e))?;
        return Ok(Opened { files, from: None });
    }
    let Some((app, version)) = args.target.split_once('@') else {
        let mut failure = Failure::new(
            Finding::error(
                codes::USAGE,
                format!("{} is neither a file nor an app's version", args.target),
            )
            .help("give a .sfb file, or a version an Organization keeps: moreau.crm@2.4.0"),
        );
        failure.exit = Exit::Usage;
        return Err(failure);
    };
    let cloud = Cloud::new()?;
    let to = crate::instance::target(&cloud, args.org.as_deref(), &args.instance, None)?;
    let org = &to.address;
    let (status, body) = cloud.call(&RawCall {
        method: "GET",
        path: &format!("/v1/orgs/{org}/apps/{app}/versions/{version}/bundle"),
        body: &[],
        content_type: "application/json",
        limit: BUNDLE_BYTES,
    })?;
    if !(200..300).contains(&status) {
        answer(status, &body)?;
    }
    let files = sf_bundle::read_sfb_bytes(&body).map_err(|e| unusable(&args.target, &e))?;
    Ok(Opened {
        files,
        from: Some(Sent {
            organization: to.organization,
            app: app.to_owned(),
            version: version.to_owned(),
        }),
    })
}

/// The trust root of the file given, else Forgeron Cloud's: asked for each time, and kept beside
/// the Identity, for when it cannot be reached and so that an older one is never taken (SF6011).
fn trust_root(given: Option<&Path>) -> Result<TrustRoot, Failure> {
    let parse = |bytes: &[u8], from: &str| -> Result<TrustRoot, Failure> {
        serde_json::from_slice(bytes).map_err(|e| {
            Failure::new(Finding::error(
                codes::IO,
                format!("{from} is not a trust root: {e}"),
            ))
        })
    };
    let root = if let Some(path) = given {
        let bytes = std::fs::read(path).map_err(|e| Failure::io(path, &e))?;
        parse(&bytes, &path.display().to_string())?
    } else {
        let (settings, client) = settings()?;
        let path = settings.home.join("trust-root.json");
        let kept = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<TrustRoot>(&bytes).ok());
        match (client.public("/v1/trust-root"), kept) {
            (Ok(fresh), kept) => {
                let bytes = fresh.to_string();
                let root = parse(bytes.as_bytes(), "What Forgeron Cloud sent")?;
                if kept.is_some_and(|kept| kept.version > root.version) {
                    return Err(Failure::new(
                        Finding::error(
                            codes::OLD_TRUST_ROOT,
                            "Forgeron Cloud sent an older trust root than the one this computer knows",
                        )
                        .at(path.display().to_string(), None, None),
                    ));
                }
                std::fs::create_dir_all(&settings.home)
                    .and_then(|()| std::fs::write(&path, bytes))
                    .map_err(|e| Failure::io(&path, &e))?;
                root
            }
            (Err(_), Some(kept)) => kept,
            (Err(error), None) => {
                let mut failure = failure(error);
                failure.finding = Box::new(
                    (*failure.finding)
                        .clone()
                        .help("offline, give the trust root as a file: --root <file>"),
                );
                return Err(failure);
            }
        }
    };
    if root.expires_at <= sf_identity::now() {
        return Err(Failure::new(Finding::error(
            codes::OLD_TRUST_ROOT,
            format!(
                "The trust root expired on {}",
                root.expires_at.format("%Y-%m-%d")
            ),
        )));
    }
    Ok(root)
}

/// Forgeron's signed list of what it revoked, when it can be read, is signed by a key of `root`,
/// and is recent enough to say what is revoked today.
fn revocations(root: &TrustRoot) -> Option<Revocations> {
    let (_settings, client) = settings().ok()?;
    let now = sf_identity::now();
    let envelope = client.public("/v1/revocations").ok()?;
    let sf_install::revocations::Accepted { list, .. } =
        sf_install::revocations::accept(&envelope, root, 0, &[], now).ok()?;
    (!sf_install::revocations::stale(&list, now)).then_some(list)
}

fn authority_ids(root: &TrustRoot) -> Vec<String> {
    use sf_contract::trust_root::TrustAuthority;
    root.authorities
        .iter()
        .map(|a| match a {
            TrustAuthority::ForgeronAuthority(f) => format!("authority:{}", *f.id),
            TrustAuthority::OrganizationAuthority(o) => format!("authority:{}", *o.id),
        })
        .collect()
}

/// What made a seal, as `Verified::relies` names it: `authority:<id>`, or
/// `identity-certificate:<serial>`.
fn seal_key(entry: &Value) -> Option<String> {
    if let Some(hint) = text(entry, "/verificationMaterial/publicKey/hint") {
        return Some(format!("authority:{hint}"));
    }
    let der = text(entry, "/verificationMaterial/certificate/rawBytes")?;
    let certificate = IdentityCertificate::read(&STANDARD.decode(der).ok()?)?;
    Some(format!("identity-certificate:{}", certificate.serial))
}

/// The release statement of the first seal whose key `trusted` takes (a review says another
/// thing). Read here, believed only once `seal::verify` recognized that key's seal.
fn statement(signature: Option<&[u8]>, trusted: impl Fn(&str) -> bool) -> Option<Value> {
    let envelope: Value = serde_json::from_slice(signature?).ok()?;
    envelope
        .get("signatures")?
        .as_array()?
        .iter()
        .filter(|entry| entry.get("role").and_then(Value::as_str) != Some("review"))
        .find(|entry| seal_key(entry).is_some_and(|key| trusted(&key)))
        .and_then(|entry| {
            let payload = STANDARD
                .decode(text(entry, "/dsseEnvelope/payload")?)
                .ok()?;
            serde_json::from_slice(&payload).ok()
        })
}
