//! An Organization's own trust root (C9): the keys it seals its apps with, for its own servers.
//!
//! `trust init-root` draws two Ed25519 keys and writes the root that lists them. The first seals
//! the Organization's releases; the second signs the Clearances of the system apps
//! (Administration, the hub) the Organization builds itself. Servers get the root alone: it holds
//! no secret. The keys stay where releases are sealed, on the server for a small Organization, on
//! another machine for one that wants a stolen server to be unable to approve an app.

use std::path::{Path, PathBuf};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use ed25519_dalek::{Signer as _, SigningKey};
use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_install::seal::{ed25519_spki, permission_ids, pre_auth_encoding};
use sf_term::Term;

use crate::cli::{InitRootArgs, TrustSealArgs};
use crate::codes;
use crate::failure::Failure;

const IN_TOTO: &str = "application/vnd.in-toto+json";
const CLEARANCE: &str = "application/vnd.stackforge.clearance+json";
/// How long a root is valid: it is made again well before, with the same keys.
const ROOT_DAYS: i64 = 3650;

/// The files of a trust folder.
pub struct Keys {
    pub dir: PathBuf,
}

impl Keys {
    pub fn at(dir: &Path) -> Self {
        Self {
            dir: dir.to_path_buf(),
        }
    }

    pub fn root(&self) -> PathBuf {
        self.dir.join("root.json")
    }

    fn key(&self, name: &str) -> PathBuf {
        self.dir.join(format!("{name}.key"))
    }

    /// Whether this machine can seal for the Organization.
    pub fn can_seal(&self) -> bool {
        self.key("release").is_file()
    }

    fn read(&self, name: &str) -> Result<SigningKey, Failure> {
        let path = self.key(name);
        let bytes = std::fs::read(&path).map_err(|e| Failure::io(&path, &e))?;
        let secret: [u8; 32] = bytes.try_into().map_err(|_| {
            Failure::new(Finding::error(
                codes::IO,
                format!(
                    "{} is not a key of `stackforge trust init-root`.",
                    path.display()
                ),
            ))
        })?;
        Ok(SigningKey::from_bytes(&secret))
    }
}

pub fn random<const N: usize>() -> Result<[u8; N], Failure> {
    let mut bytes = [0_u8; N];
    getrandom::fill(&mut bytes)
        .map_err(|e| Failure::bug(format!("the system has no randomness to give: {e}")))?;
    Ok(bytes)
}

/// A fresh id of the contracts (`inst_…`, `clr_…`).
pub fn new_id(prefix: &str) -> Result<String, Failure> {
    let millis = u64::try_from(now().timestamp_millis()).unwrap_or_default();
    Ok(format!(
        "{prefix}_{}",
        sf_core::access::ids::ulid(millis, random()?)
    ))
}

fn now() -> DateTime<Utc> {
    DateTime::from(std::time::SystemTime::now())
}

fn text(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Secs, true)
}

/// Draws the keys of `organization` into `dir` and writes its root, with the authorities of
/// `with` (Forgeron's root) beside its own.
pub fn init_root(organization: &str, dir: &Path, with: Option<&Path>) -> Result<Keys, Failure> {
    let keys = Keys::at(dir);
    let io = |path: &Path, e: std::io::Error| Failure::io(path, &e);
    if keys.root().exists() || keys.can_seal() {
        return Err(Failure::new(
            Finding::error(
                codes::FOLDER_NOT_EMPTY,
                format!("{} already holds a trust root.", dir.display()),
            )
            .help("its keys sealed the apps already installed: keep them"),
        ));
    }
    let mut authorities = Vec::new();
    if let Some(path) = with {
        let known: Value = std::fs::read_to_string(path)
            .map_err(|e| io(path, e))
            .and_then(|t| {
                serde_json::from_str(&t).map_err(|e| {
                    Failure::new(Finding::error(
                        codes::IO,
                        format!("{} is not a trust root: {e}", path.display()),
                    ))
                })
            })?;
        let listed = known.get("authorities").and_then(Value::as_array);
        authorities.extend(listed.cloned().unwrap_or_default());
    }
    sf_serve::private::folder(dir).map_err(|e| io(dir, e))?;
    let now = now();
    for (name, role) in [("release", "organization"), ("review", "review")] {
        let secret = random::<32>()?;
        let key = SigningKey::from_bytes(&secret);
        let path = keys.key(name);
        sf_serve::private::write(&path, &secret).map_err(|e| io(&path, e))?;
        let mut authority = json!({
            "id": format!("{organization}-{name}"),
            "role": role,
            "key": { "alg": "ed25519", "spki": ed25519_spki(&key.verifying_key()) },
            "validFrom": text(now - Duration::minutes(5)),
        });
        if role == "organization"
            && let Some(fields) = authority.as_object_mut()
        {
            fields.insert("owner".into(), json!(organization));
        }
        authorities.push(authority);
    }
    let root = json!({
        "format": "stackforge.trust-root/1",
        "version": 1,
        "issuedAt": text(now),
        "expiresAt": text(now + Duration::days(ROOT_DAYS)),
        "authorities": authorities,
        "logs": [],
    });
    // What the contract refuses must not reach a server.
    serde_json::from_value::<sf_contract::trust_root::TrustRoot>(root.clone())
        .map_err(|e| Failure::bug(format!("the trust root is not valid: {e}")))?;
    let pretty = serde_json::to_string_pretty(&root).unwrap_or_default();
    std::fs::write(keys.root(), format!("{pretty}\n")).map_err(|e| io(&keys.root(), e))?;
    Ok(keys)
}

/// `stackforge trust init-root`.
pub fn run_init_root(term: &Term, args: &InitRootArgs) -> Result<Exit, Failure> {
    term.header(
        "trust init-root",
        &args.org,
        json!({ "organization": args.org }),
    );
    let keys = init_root(&args.org, &args.out, args.with.as_deref())?;
    term.line(&format!("  Root  {}", keys.root().display()));
    term.line("  Give the root to each server. The .key files seal your apps: keep them off the");
    term.line("  servers if you can, back them up, and never commit them.");
    Ok(term.end(
        Exit::Done,
        json!({ "root": keys.root().display().to_string() }),
    ))
}

/// What a bundle says of itself.
pub struct Release {
    pub app_id: String,
    pub version: String,
    pub permissions: Vec<String>,
    pub sealed: bool,
}

impl Release {
    pub fn of(files: &sf_bundle::Files) -> Result<Self, Failure> {
        let read = |name: &str| -> Result<Value, Failure> {
            files
                .get(name)
                .and_then(|b| serde_json::from_slice(b).ok())
                .ok_or_else(|| {
                    Failure::new(Finding::error(
                        codes::BUNDLE_MISMATCH,
                        format!("The bundle has no readable {name}."),
                    ))
                })
        };
        let (index, manifest) = (read("bundle.json")?, read("manifest.json")?);
        let field = |key: &str| {
            index
                .get(key)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned()
        };
        Ok(Self {
            app_id: field("id"),
            version: field("version"),
            permissions: permission_ids(&manifest),
            sealed: files.contains_key(sf_bundle::BUNDLE_SIGNATURE),
        })
    }

    /// The label the app answers at: its id after the owner.
    pub fn label(&self) -> &str {
        self.app_id.rsplit('.').next().unwrap_or(&self.app_id)
    }
}

pub fn read_bundle(path: &Path) -> Result<sf_bundle::Files, Failure> {
    sf_bundle::read_sfb(path).map_err(|e| {
        Failure::new(
            Finding::error(
                codes::BUNDLE_MISMATCH,
                format!("{} is not a bundle: {e}", path.display()),
            )
            .help("`stackforge build` writes one"),
        )
    })
}

/// Seals `files` for the servers of `organization`: the publisher's seal of an `internal`
/// release.
pub fn seal(
    files: &mut sf_bundle::Files,
    keys: &Keys,
    organization: &str,
) -> Result<Release, Failure> {
    let release = Release::of(files)?;
    let index: Value = files
        .get("bundle.json")
        .and_then(|b| serde_json::from_slice(b).ok())
        .unwrap_or(Value::Null);
    let problems = sf_bundle::verify(&index, files);
    if let Some(first) = problems.first() {
        return Err(Failure::new(Finding::error(
            codes::BUNDLE_MISMATCH,
            format!("The bundle is damaged: {}", first.describe()),
        )));
    }
    let broken = |e: &dyn std::fmt::Display| {
        Failure::new(Finding::error(
            codes::BUNDLE_MISMATCH,
            format!("The bundle cannot be sealed: {e}"),
        ))
    };
    let digest = sf_bundle::digest(&index).map_err(|e| broken(&e))?;
    let manifest = files.get("manifest.json").cloned().unwrap_or_default();
    let asked: Value = serde_json::from_slice::<Value>(&manifest)
        .ok()
        .and_then(|m| m.get("permissions").cloned())
        .unwrap_or_else(|| json!({}));
    let asked = sf_bundle::canonical_json(&asked).map_err(|e| broken(&e))?;
    let key = keys.read("release")?;
    let id = format!("{organization}-release");
    let statement = json!({
        "_type": "https://in-toto.io/Statement/v1",
        "subject": [{
            "name": "bundle.json",
            "digest": { "sha256": digest.trim_start_matches("sha256:") },
        }],
        "predicateType": "https://github.com/forgeronsh/stackforge/attestation/release/v1",
        "predicate": {
            "app": { "id": release.app_id, "version": release.version },
            "distribution": "internal",
            "owner": { "kind": "organization", "handle": organization },
            "signedFor": organization,
            "signer": { "identity": id, "via": "workstation" },
            "manifest": {
                "digest": sf_bundle::sha256(&manifest),
                "permissions": sf_bundle::sha256(asked.as_bytes()),
            },
            "grants": [],
        },
    });
    let payload = statement.to_string().into_bytes();
    let sig = key.sign(&pre_auth_encoding(IN_TOTO, &payload));
    let envelope = json!({
        "format": "stackforge.signature/1",
        "subject": digest,
        "signatures": [{
            "role": "publisher",
            "mediaType": "application/vnd.dev.sigstore.bundle.v0.3+json",
            "verificationMaterial": { "publicKey": { "hint": id }, "tlogEntries": [] },
            "dsseEnvelope": {
                "payload": STANDARD.encode(&payload),
                "payloadType": IN_TOTO,
                "signatures": [{ "sig": STANDARD.encode(sig.to_bytes()), "keyid": id }],
            },
        }],
    });
    files.insert(
        sf_bundle::BUNDLE_SIGNATURE.into(),
        envelope.to_string().into_bytes(),
    );
    Ok(release)
}

/// The Clearance a system app of the Organization needs for its `system.*` and `feature.*`
/// permissions, signed by the review key; none for an ordinary app.
pub fn clearances(
    release: &Release,
    keys: &Keys,
    organization: &str,
) -> Result<Vec<Value>, Failure> {
    let exceptional: Vec<&String> = release
        .permissions
        .iter()
        .filter(|p| p.starts_with("system.") || p.starts_with("feature."))
        .collect();
    if exceptional.is_empty() {
        return Ok(Vec::new());
    }
    let clearance = json!({
        "format": "stackforge.clearance/1",
        "id": new_id("clr")?,
        "app": release.app_id,
        "organization": organization,
        "permissions": exceptional,
        "versions": { "from": release.version, "until": release.version },
        "submission": new_id("sub")?,
        "outcome": "T-201",
        "issuedAt": text(now()),
    });
    let payload = clearance.to_string().into_bytes();
    let sig = keys
        .read("review")?
        .sign(&pre_auth_encoding(CLEARANCE, &payload));
    Ok(vec![json!({
        "payloadType": CLEARANCE,
        "payload": STANDARD.encode(&payload),
        "signatures": [{
            "keyid": format!("{organization}-review"),
            "sig": STANDARD.encode(sig.to_bytes()),
        }],
    })])
}

/// `stackforge trust seal`: for an Organization that keeps its keys off its servers.
pub fn run_seal(term: &Term, args: &TrustSealArgs) -> Result<Exit, Failure> {
    let mut files = read_bundle(&args.bundle)?;
    let release = seal(&mut files, &Keys::at(&args.keys), &args.org)?;
    let out = args
        .out
        .clone()
        .unwrap_or_else(|| args.bundle.with_extension("sealed.sfb"));
    sf_bundle::pack(&files, &out)
        .map_err(|e| Failure::new(Finding::error(codes::IO, e.to_string())))?;
    let clearances = clearances(&release, &Keys::at(&args.keys), &args.org)?;
    if !clearances.is_empty() {
        let beside = clearances_beside(&out);
        std::fs::write(&beside, Value::Array(clearances).to_string())
            .map_err(|e| Failure::io(&beside, &e))?;
    }
    term.line(&format!(
        "  Sealed {} {} for {}: {}",
        release.app_id,
        release.version,
        args.org,
        out.display()
    ));
    Ok(term.end(
        Exit::Done,
        json!({ "app": release.app_id, "version": release.version, "out": out.display().to_string() }),
    ))
}

/// Where the Clearances of a sealed system app are kept, beside its bundle.
pub fn clearances_beside(bundle: &Path) -> PathBuf {
    bundle.with_extension("clearances.json")
}
