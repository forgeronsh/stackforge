//! Installs, updates and rolls back sealed bundles on a server's disk, with a stand-in runtime
//! that applies migrations the way the host does. The bundles are built and sealed here, with a
//! test key listed in a self-hosted trust root (C9 `trust-root/valid/self-hosted.json`, own key).

#![cfg(test)]

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use chrono::{DateTime, Duration, Utc};
use ed25519_dalek::{Signer as _, SigningKey};
use serde_json::{Value, json};
use sf_bundle::Files;
use sf_install::seal::{ed25519_spki, pre_auth_encoding};
use sf_install::{Installer, Outcome, Policy, Release, Rollback, Runtime, Update};

const APP: &str = "moreau.notes";
const ORG: &str = "moreau";
const KEY_ID: &str = "moreau-root";

fn key() -> SigningKey {
    SigningKey::from_bytes(&[7u8; 32])
}

fn now() -> DateTime<Utc> {
    DateTime::parse_from_rfc3339("2026-12-17T12:00:00Z")
        .map(|t| t.with_timezone(&Utc))
        .unwrap()
}

fn policy(developer_mode: bool) -> Policy {
    let root = json!({
        "format": "stackforge.trust-root/1",
        "version": 1,
        "issuedAt": "2026-12-17T09:00:00Z",
        "expiresAt": "2027-12-17T09:00:00Z",
        "authorities": [{
            "id": KEY_ID,
            "role": "organization",
            "owner": ORG,
            "key": { "alg": "ed25519", "spki": ed25519_spki(&key().verifying_key()) },
            "validFrom": "2026-12-17T09:00:00Z"
        }],
        "logs": []
    });
    Policy {
        root: serde_json::from_value(root).unwrap(),
        revoked: BTreeSet::new(),
        stolen_since: std::collections::BTreeMap::new(),
        organization: ORG.into(),
        developer_mode,
        only_trusted: false,
        official_builds_only: false,
        instance: None,
        isolation: None,
    }
}

struct Version<'a> {
    version: &'a str,
    migrations: &'a [(&'a str, &'a str)],
    permissions: Value,
}

fn files(v: &Version<'_>) -> Files {
    let mut files = Files::new();
    let manifest =
        json!({ "app": { "id": APP, "version": v.version }, "permissions": v.permissions });
    files.insert(
        "manifest.json".into(),
        serde_json::to_vec(&manifest).unwrap(),
    );
    files.insert(
        "worker/index.js".into(),
        format!("export default {{}} // {}", v.version).into_bytes(),
    );
    for (name, sql) in v.migrations {
        files.insert(format!("migrations/{name}"), sql.as_bytes().to_vec());
    }
    let listed: Vec<Value> = files
        .iter()
        .map(|(path, bytes)| json!({ "path": path, "size": bytes.len(), "digest": sf_bundle::sha256(bytes) }))
        .collect();
    let index = json!({
        "format": "stackforge.bundle/1",
        "kind": "app",
        "id": APP,
        "version": v.version,
        "build": { "sdk": "0.1.0", "builder": "0.1.0", "sourceDateEpoch": 1797465600 },
        "requires": { "manifest": 4, "host-api": 1 },
        "entry": { "worker": "worker/index.js" },
        "files": listed
    });
    files.insert("bundle.json".into(), serde_json::to_vec(&index).unwrap());
    files
}

/// Gives the bundle another app id, its index rebuilt.
fn rename_app(files: &mut Files, id: &str) {
    let mut manifest: Value = serde_json::from_slice(&files["manifest.json"]).unwrap();
    manifest["app"]["id"] = json!(id);
    files.insert(
        "manifest.json".into(),
        serde_json::to_vec(&manifest).unwrap(),
    );
    let mut index: Value = serde_json::from_slice(&files["bundle.json"]).unwrap();
    index["id"] = json!(id);
    index["files"] = files
        .iter()
        .filter(|(path, _)| *path != "bundle.json")
        .map(|(path, bytes)| json!({ "path": path, "size": bytes.len(), "digest": sf_bundle::sha256(bytes) }))
        .collect();
    files.insert("bundle.json".into(), serde_json::to_vec(&index).unwrap());
}

/// Sets a key of the manifest, the index rebuilt.
fn set_manifest(files: &mut Files, key: &str, value: Value) {
    let mut manifest: Value = serde_json::from_slice(&files["manifest.json"]).unwrap();
    manifest[key] = value;
    files.insert(
        "manifest.json".into(),
        serde_json::to_vec(&manifest).unwrap(),
    );
    let mut index: Value = serde_json::from_slice(&files["bundle.json"]).unwrap();
    index["files"] = files
        .iter()
        .filter(|(path, _)| *path != "bundle.json")
        .map(|(path, bytes)| json!({ "path": path, "size": bytes.len(), "digest": sf_bundle::sha256(bytes) }))
        .collect();
    files.insert("bundle.json".into(), serde_json::to_vec(&index).unwrap());
}

fn seal(files: &mut Files, version: &str, distribution: &str, signer: &SigningKey) {
    let index: Value = serde_json::from_slice(files.get("bundle.json").unwrap()).unwrap();
    let app = index["id"].as_str().unwrap().to_owned();
    let digest = sf_bundle::digest(&index).unwrap();
    let mut predicate = json!({
        "app": { "id": app, "version": version },
        "distribution": distribution,
        "owner": { "kind": "organization", "handle": ORG },
        "signedFor": ORG,
        "signer": { "identity": KEY_ID, "via": "workstation" },
        "manifest": { "digest": sf_bundle::sha256(files.get("manifest.json").unwrap()), "permissions": sf_bundle::sha256(b"{}") },
        "grants": []
    });
    if distribution == "development" {
        predicate["expiresAt"] = json!("2026-12-24T12:00:00Z");
    }
    let statement = json!({
        "_type": "https://in-toto.io/Statement/v1",
        "subject": [{ "name": "bundle.json", "digest": { "sha256": digest.trim_start_matches("sha256:") } }],
        "predicateType": "https://github.com/forgeronsh/stackforge/attestation/release/v1",
        "predicate": predicate
    });
    let payload = serde_json::to_vec(&statement).unwrap();
    let sig = signer.sign(&pre_auth_encoding("application/vnd.in-toto+json", &payload));
    let signature = json!({
        "format": "stackforge.signature/1",
        "subject": digest,
        "signatures": [{
            "role": "publisher",
            "mediaType": "application/vnd.dev.sigstore.bundle.v0.3+json",
            "verificationMaterial": { "publicKey": { "hint": KEY_ID }, "tlogEntries": [] },
            "dsseEnvelope": {
                "payload": STANDARD.encode(&payload),
                "payloadType": "application/vnd.in-toto+json",
                "signatures": [{ "sig": STANDARD.encode(sig.to_bytes()), "keyid": KEY_ID }]
            }
        }]
    });
    files.insert(
        "signature.json".into(),
        serde_json::to_vec(&signature).unwrap(),
    );
}

fn sfb(dir: &Path, files: &Files) -> PathBuf {
    let out = dir.join(format!(
        "{}.sfb",
        sf_bundle::sha256(files.get("bundle.json").unwrap()).trim_start_matches("sha256:")
    ));
    sf_bundle::pack(files, &out).unwrap();
    out
}

fn sealed(dir: &Path, v: &Version<'_>) -> PathBuf {
    let mut f = files(v);
    seal(&mut f, v.version, "internal", &key());
    sfb(dir, &f)
}

/// Applies migrations the way sf-host does (one transaction each, noted in
/// `_stackforge_migrations`), and serves nothing.
struct FakeRuntime {
    db: PathBuf,
    running: Option<PathBuf>,
    fail_on: Option<String>,
    /// Called once migrations are applied, before resume returns: to stop the world there.
    after_migrate: Option<Box<dyn FnMut()>>,
    in_use: Vec<String>,
    lost_settings: Vec<String>,
}

impl FakeRuntime {
    fn new(db_dir: &Path) -> Self {
        Self {
            db: db_dir.join("main.sqlite"),
            running: None,
            fail_on: None,
            after_migrate: None,
            in_use: Vec::new(),
            lost_settings: Vec::new(),
        }
    }

    fn conn(&self) -> rusqlite::Connection {
        std::fs::create_dir_all(self.db.parent().unwrap()).unwrap();
        rusqlite::Connection::open(&self.db).unwrap()
    }

    fn running_version(&self) -> Option<String> {
        let dir = self.running.as_ref()?;
        let manifest: Value =
            serde_json::from_slice(&std::fs::read(dir.join("manifest.json")).ok()?).ok()?;
        manifest
            .pointer("/app/version")?
            .as_str()
            .map(str::to_owned)
    }
}

impl Runtime for FakeRuntime {
    fn pause(&mut self) -> Result<(), String> {
        self.running = None;
        Ok(())
    }

    fn lost_settings(&self, _next: &Value) -> Vec<String> {
        self.lost_settings.clone()
    }

    fn in_use(&self) -> Vec<String> {
        self.in_use.clone()
    }

    fn resume(&mut self, release: &Path, _version: &Release) -> Result<Vec<String>, String> {
        let conn = self.conn();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS _stackforge_migrations (name TEXT PRIMARY KEY)",
        )
        .map_err(|e| e.to_string())?;
        let mut names: Vec<String> = std::fs::read_dir(release.join("migrations"))
            .map(|d| {
                d.filter_map(|e| e.ok())
                    .map(|e| e.file_name().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default();
        names.sort();
        let mut applied = Vec::new();
        for name in names {
            let done: bool = conn
                .query_row(
                    "SELECT count(*) FROM _stackforge_migrations WHERE name = ?1",
                    [&name],
                    |r| r.get::<_, i64>(0),
                )
                .map(|n| n > 0)
                .map_err(|e| e.to_string())?;
            if done {
                continue;
            }
            if self.fail_on.as_deref() == Some(name.as_str()) {
                return Err(format!("migration {name} failed: no such table"));
            }
            let sql = std::fs::read_to_string(release.join("migrations").join(&name))
                .map_err(|e| e.to_string())?;
            conn.execute_batch(&format!(
                "BEGIN; {sql}; INSERT INTO _stackforge_migrations VALUES ('{name}'); COMMIT;"
            ))
            .map_err(|e| e.to_string())?;
            applied.push(name);
        }
        if let Some(hook) = self.after_migrate.as_mut() {
            hook();
        }
        self.running = Some(release.to_path_buf());
        Ok(applied)
    }
}

struct Server {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    db_dir: PathBuf,
    bundles: PathBuf,
}

fn server() -> Server {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("install");
    let db_dir = tmp.path().join("data").join("db");
    let bundles = tmp.path().join("bundles");
    std::fs::create_dir_all(&bundles).unwrap();
    Server {
        root,
        db_dir,
        bundles,
        _tmp: tmp,
    }
}

fn installer(s: &Server) -> Installer {
    Installer::open(&s.root, &s.db_dir, now()).unwrap()
}

const NOTES: (&str, &str) = (
    "20261201090000_notes.sql",
    "CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT)",
);
const TAGS: (&str, &str) = (
    "20261210090000_tags.sql",
    "ALTER TABLE notes ADD COLUMN tags TEXT",
);

fn v1() -> Version<'static> {
    Version {
        version: "1.0.0",
        migrations: &[NOTES],
        permissions: json!({ "notifications.in-app": { "level": "standard" } }),
    }
}

fn live_version(outcome: &Outcome) -> &str {
    match outcome {
        Outcome::Live { release, .. } => &release.version,
        other => panic!("expected live, got {other:?}"),
    }
}

#[test]
fn a_sealed_bundle_installs_and_an_altered_one_is_refused() {
    let s = server();
    let mut inst = installer(&s);
    let mut rt = FakeRuntime::new(&s.db_dir);

    // Altered after sealing: one byte of the worker changed, bundle.json untouched.
    let mut altered = files(&v1());
    seal(&mut altered, "1.0.0", "internal", &key());
    altered.insert(
        "worker/index.js".into(),
        b"export default { evil: true }".to_vec(),
    );
    let refused = inst
        .receive(
            &sfb(&s.bundles, &altered),
            &Update::default(),
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap_err();
    assert_eq!(refused.code, "SF6003");
    assert!(inst.state().current.is_none());

    // Sealed by a key the root does not list: no trusted seal.
    let mut stranger = files(&v1());
    seal(
        &mut stranger,
        "1.0.0",
        "internal",
        &SigningKey::from_bytes(&[9u8; 32]),
    );
    let refused = inst
        .receive(
            &sfb(&s.bundles, &stranger),
            &Update::default(),
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap_err();
    assert_eq!(
        refused.code, "SF6003",
        "a known key id with a wrong signature is a broken seal"
    );

    let outcome = inst
        .receive(
            &sealed(&s.bundles, &v1()),
            &Update::default(),
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap();
    assert_eq!(live_version(&outcome), "1.0.0");
    assert!(
        matches!(&outcome, Outcome::Live { migrated, .. } if migrated == &["20261201090000_notes.sql"])
    );
    assert_eq!(rt.running_version().as_deref(), Some("1.0.0"));
    let current = inst.state().current.clone().unwrap();
    assert_eq!(current.sealed_by, [KEY_ID]);
    assert!(
        inst.current_dir()
            .unwrap()
            .join("worker/index.js")
            .is_file()
    );

    // The same package again does nothing.
    let again = inst
        .receive(
            &sealed(&s.bundles, &v1()),
            &Update::default(),
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap();
    assert_eq!(again, Outcome::AlreadyLive);
}

#[test]
fn an_unsealed_bundle_runs_only_in_developer_mode() {
    let s = server();
    let mut inst = installer(&s);
    let mut rt = FakeRuntime::new(&s.db_dir);
    let bare = sfb(&s.bundles, &files(&v1()));
    assert_eq!(
        inst.receive(&bare, &Update::default(), &policy(false), &mut rt, now())
            .unwrap_err()
            .code,
        "SF6002"
    );
    let outcome = inst
        .receive(&bare, &Update::default(), &policy(true), &mut rt, now())
        .unwrap();
    assert!(
        matches!(outcome, Outcome::Live { release, .. } if release.distribution == sf_install::Distribution::Unverified)
    );
}

#[test]
fn a_development_version_expires() {
    let s = server();
    let mut inst = installer(&s);
    let mut rt = FakeRuntime::new(&s.db_dir);
    let mut dev = files(&v1());
    seal(&mut dev, "1.0.0", "development", &key());
    let path = sfb(&s.bundles, &dev);
    assert_eq!(
        inst.receive(&path, &Update::default(), &policy(false), &mut rt, now())
            .unwrap_err()
            .code,
        "SF7009"
    );
    let late = now() + Duration::days(8);
    assert_eq!(
        inst.receive(&path, &Update::default(), &policy(true), &mut rt, late)
            .unwrap_err()
            .code,
        "SF6009"
    );
    assert!(
        inst.receive(&path, &Update::default(), &policy(true), &mut rt, now())
            .is_ok()
    );
}

#[test]
fn a_version_adding_email_send_waits_for_an_admin() {
    let s = server();
    let mut inst = installer(&s);
    let mut rt = FakeRuntime::new(&s.db_dir);
    inst.receive(
        &sealed(&s.bundles, &v1()),
        &Update::default(),
        &policy(false),
        &mut rt,
        now(),
    )
    .unwrap();

    let v11 = Version {
        version: "1.1.0",
        migrations: &[NOTES],
        permissions: json!({ "notifications.in-app": { "level": "standard" }, "email.send": { "level": "sensitive", "why": "Reminders." } }),
    };
    let outcome = inst
        .receive(
            &sealed(&s.bundles, &v11),
            &Update {
                seq: Some(2),
                ..Update::default()
            },
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap();
    assert!(matches!(&outcome, Outcome::WaitingApproval { added, .. } if added == &["email.send"]));
    assert_eq!(inst.state().current.as_ref().unwrap().version, "1.0.0");
    assert_eq!(
        rt.running_version().as_deref(),
        Some("1.0.0"),
        "the live version keeps serving"
    );
    assert_eq!(inst.state().last_seq, 2);

    let approved = inst
        .approve("acct_admin", &policy(false), &mut rt, now())
        .unwrap();
    assert_eq!(live_version(&approved), "1.1.0");
    assert!(inst.state().pending.is_none());
    assert_eq!(
        inst.state().kept.first().map(|r| r.version.as_str()),
        Some("1.0.0")
    );
    let history: Vec<String> = inst
        .history()
        .iter()
        .filter_map(|l| l["action"].as_str().map(str::to_owned))
        .collect();
    assert_eq!(history, ["live", "waiting-approval", "live"]);

    // A package already applied is skipped.
    let skipped = inst
        .receive(
            &sealed(&s.bundles, &v11),
            &Update {
                seq: Some(2),
                ..Update::default()
            },
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap();
    assert_eq!(skipped, Outcome::Skipped);
}

#[test]
fn rollback_comes_back_to_the_version_before_with_its_data() {
    let s = server();
    let mut inst = installer(&s);
    let mut rt = FakeRuntime::new(&s.db_dir);
    inst.receive(
        &sealed(&s.bundles, &v1()),
        &Update::default(),
        &policy(false),
        &mut rt,
        now(),
    )
    .unwrap();
    rt.conn()
        .execute("INSERT INTO notes VALUES ('n1', 'before the update')", [])
        .unwrap();

    let v2 = Version {
        version: "2.0.0",
        migrations: &[NOTES, TAGS],
        permissions: v1().permissions,
    };
    let outcome = inst
        .receive(
            &sealed(&s.bundles, &v2),
            &Update::default(),
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap();
    assert!(
        matches!(&outcome, Outcome::Live { migrated, .. } if migrated == &["20261210090000_tags.sql"])
    );
    let point = inst
        .state()
        .current
        .as_ref()
        .unwrap()
        .restore_point
        .clone()
        .unwrap();
    assert_eq!(point.before, "20261210090000_tags.sql");
    rt.conn()
        .execute(
            "INSERT INTO notes VALUES ('n2', 'after the update', 'x')",
            [],
        )
        .unwrap();

    // The tags migration only added: 1.0.0 still runs on the new schema, so going back is a
    // code switch that keeps every row.
    let back = inst
        .rollback("1.0.0", Rollback::CodeOnly, &policy(false), &mut rt, now())
        .unwrap();
    assert_eq!(live_version(&back), "1.0.0");
    assert_eq!(rt.running_version().as_deref(), Some("1.0.0"));
    let count = |rt: &FakeRuntime| -> i64 {
        rt.conn()
            .query_row("SELECT count(*) FROM notes", [], |r| r.get(0))
            .unwrap()
    };
    assert_eq!(count(&rt), 2, "nothing written since the update is lost");
    assert_eq!(
        inst.state().applied.len(),
        2,
        "the data keeps the tags migration"
    );

    // Forward again: a newer version must extend what ran; the tags migration is not run twice.
    let v21 = Version {
        version: "2.1.0",
        migrations: &[NOTES, TAGS],
        permissions: v1().permissions,
    };
    let again = inst
        .receive(
            &sealed(&s.bundles, &v21),
            &Update::default(),
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap();
    assert!(matches!(&again, Outcome::Live { migrated, .. } if migrated.is_empty()));
    let without_tags = Version {
        version: "2.2.0",
        migrations: &[NOTES],
        permissions: v1().permissions,
    };
    let refused = inst
        .receive(
            &sealed(&s.bundles, &without_tags),
            &Update::default(),
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap_err();
    assert!(
        refused.message.contains("missing from the new version"),
        "{refused:?}"
    );

    // Asked for, the restore point brings the data back to before the tags migration.
    let restored = inst
        .rollback(
            "1.0.0",
            Rollback::BeforeMigration,
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap();
    assert_eq!(live_version(&restored), "1.0.0");
    let rows: Vec<String> = {
        let conn = rt.conn();
        let mut q = conn.prepare("SELECT id FROM notes ORDER BY id").unwrap();
        q.query_map([], |r| r.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    };
    assert_eq!(
        rows,
        ["n1"],
        "the data is the one from before the migration"
    );
    let columns: i64 = rt
        .conn()
        .query_row(
            "SELECT count(*) FROM pragma_table_info('notes') WHERE name = 'tags'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(columns, 0);
    assert_eq!(inst.state().applied.len(), 1);
}

#[test]
fn a_rollback_on_the_same_schema_needs_no_restore() {
    let s = server();
    let mut inst = installer(&s);
    let mut rt = FakeRuntime::new(&s.db_dir);
    inst.receive(
        &sealed(&s.bundles, &v1()),
        &Update::default(),
        &policy(false),
        &mut rt,
        now(),
    )
    .unwrap();
    let v101 = Version {
        version: "1.0.1",
        ..v1()
    };
    inst.receive(
        &sealed(&s.bundles, &v101),
        &Update::default(),
        &policy(false),
        &mut rt,
        now(),
    )
    .unwrap();
    rt.conn()
        .execute("INSERT INTO notes VALUES ('kept', 'x')", [])
        .unwrap();
    let back = inst
        .rollback("1.0.0", Rollback::CodeOnly, &policy(false), &mut rt, now())
        .unwrap();
    assert_eq!(live_version(&back), "1.0.0");
    let n: i64 = rt
        .conn()
        .query_row("SELECT count(*) FROM notes", [], |r| r.get(0))
        .unwrap();
    assert_eq!(n, 1, "nothing is lost when the schema did not move");
}

#[test]
fn a_failed_migration_leaves_the_old_version_and_its_data() {
    let s = server();
    let mut inst = installer(&s);
    let mut rt = FakeRuntime::new(&s.db_dir);
    inst.receive(
        &sealed(&s.bundles, &v1()),
        &Update::default(),
        &policy(false),
        &mut rt,
        now(),
    )
    .unwrap();
    rt.conn()
        .execute("INSERT INTO notes VALUES ('n1', 'x')", [])
        .unwrap();
    const BAD: (&str, &str) = ("20261211090000_bad.sql", "CREATE TABLE half (id TEXT)");
    let v2 = Version {
        version: "2.0.0",
        migrations: &[NOTES, TAGS, BAD],
        permissions: v1().permissions,
    };
    rt.fail_on = Some(BAD.0.into());
    let refused = inst
        .receive(
            &sealed(&s.bundles, &v2),
            &Update::default(),
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap_err();
    assert_eq!(refused.code, "SF7009");
    assert_eq!(inst.state().current.as_ref().unwrap().version, "1.0.0");
    assert_eq!(rt.running_version().as_deref(), Some("1.0.0"));
    let tags: i64 = rt
        .conn()
        .query_row(
            "SELECT count(*) FROM pragma_table_info('notes') WHERE name = 'tags'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(tags, 0, "the migration that did pass was undone too");
    let n: i64 = rt
        .conn()
        .query_row("SELECT count(*) FROM notes", [], |r| r.get(0))
        .unwrap();
    assert_eq!(n, 1);
}

#[test]
fn updates_never_go_back_nor_rewrite_a_migration() {
    let s = server();
    let mut inst = installer(&s);
    let mut rt = FakeRuntime::new(&s.db_dir);
    let v2 = Version {
        version: "2.0.0",
        ..v1()
    };
    inst.receive(
        &sealed(&s.bundles, &v2),
        &Update::default(),
        &policy(false),
        &mut rt,
        now(),
    )
    .unwrap();
    let older = inst
        .receive(
            &sealed(&s.bundles, &v1()),
            &Update::default(),
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap_err();
    assert_eq!(older.code, "SF7009");

    let rewritten = Version {
        version: "2.1.0",
        migrations: &[(NOTES.0, "CREATE TABLE notes (id TEXT)")],
        permissions: v1().permissions,
    };
    let refused = inst
        .receive(
            &sealed(&s.bundles, &rewritten),
            &Update::default(),
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap_err();
    assert_eq!(refused.code, "SF7009");
    assert!(refused.message.contains("changed after it ran"));

    let announced = Update {
        migrations: Some(
            "sha256:0000000000000000000000000000000000000000000000000000000000000000".into(),
        ),
        ..Update::default()
    };
    let v3 = Version {
        version: "3.0.0",
        ..v1()
    };
    assert_eq!(
        inst.receive(
            &sealed(&s.bundles, &v3),
            &announced,
            &policy(false),
            &mut rt,
            now()
        )
        .unwrap_err()
        .code,
        "SF7009"
    );
}

#[test]
fn a_destructive_migration_needs_its_mark_and_confirmation() {
    let s = server();
    let mut inst = installer(&s);
    let mut rt = FakeRuntime::new(&s.db_dir);
    inst.receive(
        &sealed(&s.bundles, &v1()),
        &Update::default(),
        &policy(false),
        &mut rt,
        now(),
    )
    .unwrap();
    rt.conn()
        .execute("INSERT INTO notes VALUES ('n1', 'x')", [])
        .unwrap();

    // Not declared: the rule of automatic updates refuses it (SF1030, drops a column).
    const DROP: (&str, &str) = (
        "20261217090000_drop_body.sql",
        "ALTER TABLE notes DROP COLUMN body",
    );
    let v2 = Version {
        version: "2.0.0",
        migrations: &[NOTES, DROP],
        permissions: v1().permissions,
    };
    let refused = inst
        .receive(
            &sealed(&s.bundles, &v2),
            &Update::default(),
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap_err();
    assert_eq!(refused.code, "SF1030", "{refused:?}");

    // Declared destructive: waits for its confirmation, then installs.
    const MARKED: (&str, &str) = (
        "20261217090000_drop_body.sql",
        "-- stackforge: destructive the body moves to blobs\nALTER TABLE notes DROP COLUMN body",
    );
    let v3 = Version {
        version: "3.0.0",
        migrations: &[NOTES, MARKED],
        permissions: v1().permissions,
    };
    let path = sealed(&s.bundles, &v3);
    let refused = inst
        .receive(&path, &Update::default(), &policy(false), &mut rt, now())
        .unwrap_err();
    assert_eq!(refused.code, "SF7006");
    assert_eq!(refused.details.len(), 1);
    assert!(
        refused.details[0].starts_with("20261217090000_drop_body.sql: "),
        "{refused:?}"
    );
    let confirmed = Update {
        confirmed: vec![MARKED.0.into()],
        ..Update::default()
    };
    assert_eq!(
        live_version(
            &inst
                .receive(&path, &confirmed, &policy(false), &mut rt, now())
                .unwrap()
        ),
        "3.0.0"
    );

    // 1.0.0 reads the dropped column: going back needs the restore point.
    let refused = inst
        .rollback("1.0.0", Rollback::CodeOnly, &policy(false), &mut rt, now())
        .unwrap_err();
    assert_eq!(refused.code, "SF7008");
    assert_eq!(refused.details, ["undoes 20261217090000_drop_body.sql"]);
    inst.rollback(
        "1.0.0",
        Rollback::BeforeMigration,
        &policy(false),
        &mut rt,
        now(),
    )
    .unwrap();
    let body: String = rt
        .conn()
        .query_row("SELECT body FROM notes WHERE id = 'n1'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(body, "x");
}

#[test]
fn an_install_cut_short_is_finished_backwards() {
    let s = server();
    let mut rt = FakeRuntime::new(&s.db_dir);
    {
        let mut inst = installer(&s);
        inst.receive(
            &sealed(&s.bundles, &v1()),
            &Update::default(),
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap();
    }
    rt.conn()
        .execute("INSERT INTO notes VALUES ('n1', 'x')", [])
        .unwrap();
    // The power goes out once the migration ran, before the switch is written: keep the files
    // as they are at that moment, and put them back after the call.
    let state = s.root.join("state.json");
    let frozen = s.root.join("frozen.json");
    let (st, fr) = (state.clone(), frozen.clone());
    rt.after_migrate = Some(Box::new(move || {
        std::fs::copy(&st, &fr).unwrap();
    }));
    let v2 = Version {
        version: "2.0.0",
        migrations: &[NOTES, TAGS],
        permissions: v1().permissions,
    };
    installer(&s)
        .receive(
            &sealed(&s.bundles, &v2),
            &Update::default(),
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap();
    rt.after_migrate = None;
    std::fs::copy(&frozen, &state).unwrap();

    let inst = installer(&s);
    assert_eq!(inst.state().current.as_ref().unwrap().version, "1.0.0");
    let tags: i64 = rt
        .conn()
        .query_row(
            "SELECT count(*) FROM pragma_table_info('notes') WHERE name = 'tags'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(tags, 0, "the data is back to the version that is live");
    assert_eq!(
        inst.history()
            .last()
            .and_then(|l| l["action"].as_str().map(str::to_owned))
            .as_deref(),
        Some("interrupted")
    );
}

#[test]
fn exceptional_access_needs_a_clearance_from_review() {
    let s = server();
    let mut inst = installer(&s);
    let mut rt = FakeRuntime::new(&s.db_dir);
    let review = SigningKey::from_bytes(&[11u8; 32]);
    let mut policy = policy(false);
    let mut root = serde_json::to_value(&policy.root).unwrap();
    root["authorities"].as_array_mut().unwrap().push(json!({
        "id": "forgeron-review-test",
        "role": "review",
        "key": { "alg": "ed25519", "spki": ed25519_spki(&review.verifying_key()) },
        "validFrom": "2026-12-17T09:00:00Z"
    }));
    policy.root = serde_json::from_value(root).unwrap();
    let v = Version {
        version: "1.0.0",
        migrations: &[NOTES],
        permissions: json!({ "system.usage.manage": { "level": "system" } }),
    };
    let path = sealed(&s.bundles, &v);
    assert_eq!(
        inst.receive(&path, &Update::default(), &policy, &mut rt, now())
            .unwrap_err()
            .code,
        "SF6037",
        "the organization's own key does not stand for a build made by Forgeron"
    );

    const SYSTEM: &str = "forgeron.administration";
    let mut system = files(&v);
    rename_app(&mut system, SYSTEM);
    seal(&mut system, "1.0.0", "internal", &key());
    let system = sfb(&s.bundles, &system);
    let clearance = |app: &str, org: &str| {
        let payload = serde_json::to_vec(&json!({
            "format": "stackforge.clearance/1",
            "id": "clr_01JFXAAAAAAAAAAAAAAAAAAAAA",
            "app": app,
            "organization": org,
            "permissions": ["system.usage.manage"],
            "submission": "sub_01JFXAAAAAAAAAAAAAAAAAAAAA",
            "outcome": "T-201",
            "issuedAt": "2026-12-17T09:00:00Z"
        }))
        .unwrap();
        let sig = review.sign(&pre_auth_encoding(
            "application/vnd.stackforge.clearance+json",
            &payload,
        ));
        serde_json::from_value(json!({
            "payloadType": "application/vnd.stackforge.clearance+json",
            "payload": STANDARD.encode(&payload),
            "signatures": [{ "keyid": "forgeron-review-test", "sig": STANDARD.encode(sig.to_bytes()) }]
        }))
        .unwrap()
    };
    let elsewhere = Update {
        clearances: vec![clearance(SYSTEM, "dupont")],
        ..Update::default()
    };
    assert_eq!(
        inst.receive(&system, &elsewhere, &policy, &mut rt, now())
            .unwrap_err()
            .code,
        "SF6007"
    );
    // A Clearance, even a valid one, does not replace the build Forgeron makes.
    let for_notes = Update {
        clearances: vec![clearance(APP, ORG)],
        ..Update::default()
    };
    assert_eq!(
        inst.receive(&path, &for_notes, &policy, &mut rt, now())
            .unwrap_err()
            .code,
        "SF6037"
    );
    let granted = Update {
        clearances: vec![clearance(SYSTEM, ORG)],
        ..Update::default()
    };
    assert_eq!(
        live_version(
            &inst
                .receive(&system, &granted, &policy, &mut rt, now())
                .unwrap()
        ),
        "1.0.0"
    );
}

#[test]
fn a_version_breaking_a_promise_of_the_live_one_waits_for_an_admin() {
    let s = server();
    let mut inst = installer(&s);
    let mut rt = FakeRuntime::new(&s.db_dir);
    let action = json!({ "effect": "write", "access": "member", "input": { "type": "object" }, "output": { "type": "object" } });
    let mut v1_files = files(&v1());
    set_manifest(
        &mut v1_files,
        "actions",
        json!({ "note.create": action, "note.archive": action }),
    );
    seal(&mut v1_files, "1.0.0", "internal", &key());
    inst.receive(
        &sfb(&s.bundles, &v1_files),
        &Update::default(),
        &policy(false),
        &mut rt,
        now(),
    )
    .unwrap();

    // 1.1.0 keeps both actions: nothing broken, it installs itself.
    let v11 = Version {
        version: "1.1.0",
        ..v1()
    };
    let mut v11_files = files(&v11);
    set_manifest(
        &mut v11_files,
        "actions",
        json!({ "note.create": action, "note.archive": action }),
    );
    seal(&mut v11_files, "1.1.0", "internal", &key());
    let outcome = inst
        .receive(
            &sfb(&s.bundles, &v11_files),
            &Update::default(),
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap();
    assert_eq!(live_version(&outcome), "1.1.0");

    // 1.2.0 drops note.archive: a page left open or an agent would fail, an admin decides.
    let v12 = Version {
        version: "1.2.0",
        ..v1()
    };
    let mut v12_files = files(&v12);
    set_manifest(&mut v12_files, "actions", json!({ "note.create": action }));
    seal(&mut v12_files, "1.2.0", "internal", &key());
    let outcome = inst
        .receive(
            &sfb(&s.bundles, &v12_files),
            &Update::default(),
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap();
    let Outcome::WaitingApproval { added, .. } = &outcome else {
        panic!("expected waiting, got {outcome:?}");
    };
    assert_eq!(added.len(), 1);
    assert!(added[0].starts_with("SF2004 note.archive:"), "{added:?}");
    assert_eq!(rt.running_version().as_deref(), Some("1.1.0"));
    assert_eq!(
        live_version(
            &inst
                .approve("acct_admin", &policy(false), &mut rt, now())
                .unwrap()
        ),
        "1.2.0"
    );
}

#[test]
fn an_admin_decides_when_a_setting_they_gave_would_stop_counting() {
    let s = server();
    let mut inst = installer(&s);
    let mut rt = FakeRuntime::new(&s.db_dir);
    let lost = "setting approval.above: 800 given to everyone is no longer accepted";
    // Nobody gave anything to an app that is not there yet.
    rt.lost_settings = vec![lost.to_owned()];
    let mut install = |version: &str, rt: &mut FakeRuntime| {
        let next = Version { version, ..v1() };
        let bundle = sealed(&s.bundles, &next);
        inst.receive(&bundle, &Update::default(), &policy(false), rt, now())
            .unwrap()
    };
    assert_eq!(live_version(&install("1.0.0", &mut rt)), "1.0.0");
    let Outcome::WaitingApproval { added, .. } = install("1.1.0", &mut rt) else {
        panic!("expected waiting");
    };
    assert_eq!(added, [lost]);
    rt.lost_settings.clear();
    assert_eq!(live_version(&install("1.2.0", &mut rt)), "1.2.0");
}

#[test]
fn a_version_still_needed_is_not_cleared_away() {
    let s = server();
    let mut inst = installer(&s);
    let mut rt = FakeRuntime::new(&s.db_dir);
    for patch in 0..12 {
        let next = Version {
            version: &format!("1.0.{patch}"),
            ..v1()
        };
        inst.receive(
            &sealed(&s.bundles, &next),
            &Update::default(),
            &policy(false),
            &mut rt,
            now(),
        )
        .unwrap();
        if patch == 0 {
            // A workflow started now rests until the end.
            rt.in_use = vec![inst.state().current.as_ref().unwrap().digest.clone()];
        }
    }
    let kept: Vec<&str> = inst
        .state()
        .kept
        .iter()
        .map(|r| r.version.as_str())
        .collect();
    assert_eq!(kept.len(), sf_install::KEPT_RELEASES);
    assert!(
        kept.contains(&"1.0.0") && !kept.contains(&"1.0.1"),
        "{kept:?}"
    );
}
