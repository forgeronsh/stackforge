//! `host.toml`: what a self-hosted server is. Written by `stackforge host init`, read by every
//! `stackforge host` command. It holds no secret: a password is in a file of its own that it
//! names. An unknown or misspelt setting is refused, never ignored.

use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Deserialize;
use sf_diagnostics::Finding;
use sf_serve::acme::{AcmeConfig, LETS_ENCRYPT};
use sf_serve::backup::{BackupConfig, RecoveryKey};
use sf_serve::door::Tls;
use sf_serve::install::InstallConfig;
use sf_serve::mail_server::ReceiveConfig;
use sf_serve::serve::{AppConfig, ServeConfig, TrustFiles};
use sf_serve::server::ServerConfig;
use sf_serve::sign_in::SignInConfig;
use sf_serve::smtp::{Security, SmtpConfig};

use crate::codes;
use crate::failure::Failure;
use crate::seal::Keys;

/// Where a Linux server keeps it.
pub const DEFAULT_PATH: &str = "/etc/stackforge/host.toml";
/// Where a Linux server keeps its data.
pub const DEFAULT_STATE: &str = "/var/lib/stackforge";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HostFile {
    pub instance: Instance,
    pub organization: Organization,
    pub server: Server,
    #[serde(default)]
    pub https: Https,
    pub mail: Option<Mail>,
    pub trust: Trust,
    pub backup: Option<Backup>,
    /// Settings of one app, by the first label of its address.
    #[serde(default)]
    pub apps: BTreeMap<String, App>,
}

/// This server: an Organization may have several.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Instance {
    pub id: String,
    /// For people; nothing is checked against it.
    pub name: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Organization {
    pub handle: String,
    pub name: String,
    /// The first person of the admin team, made on the first start.
    pub admin: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Server {
    /// The apps answer at `<app>.<domain>`.
    pub domain: String,
    pub state: PathBuf,
    pub listen: SocketAddr,
    /// The plain HTTP port beside HTTPS.
    pub plain_listen: Option<SocketAddr>,
    /// The port people type, when it is not the one listened on (a container's published port).
    pub public_port: Option<u16>,
    pub metrics_listen: Option<SocketAddr>,
    /// The JavaScript runtime of the apps (default: Bun, as found on this machine).
    pub js_runtime: Option<PathBuf>,
    /// Whether each app is confined to its own files and the host (Linux 6.7 or later).
    #[serde(default = "yes")]
    pub isolate_apps: bool,
    /// An app without a request for this long sleeps; 0 never lets one sleep.
    pub idle_minutes: Option<u64>,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Deserialize, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
#[value(rename_all = "lowercase")]
pub enum HttpsMode {
    /// Certificates obtained and renewed by the server (Let's Encrypt)
    #[default]
    Acme,
    /// The certificate files you give
    Files,
    /// A reverse proxy in front speaks HTTPS
    Proxy,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Https {
    #[serde(default)]
    pub mode: HttpsMode,
    pub contact: Option<String>,
    pub directory: Option<String>,
    pub ca: Option<PathBuf>,
    pub cert: Option<PathBuf>,
    pub key: Option<PathBuf>,
}

#[derive(Debug, Default, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MailSecurity {
    Tls,
    #[default]
    Starttls,
    None,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mail {
    pub host: String,
    pub port: Option<u16>,
    #[serde(default)]
    pub security: MailSecurity,
    pub from: String,
    pub user: Option<String>,
    pub password_file: Option<PathBuf>,
    pub ca: Option<PathBuf>,
    pub receive: Option<Receive>,
}

/// The mails that come to the apps, at `<box>.<app>@<domain>`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Receive {
    /// Its MX record names this server.
    pub domain: String,
    #[serde(default = "every_25")]
    pub listen: SocketAddr,
}

fn every_25() -> SocketAddr {
    SocketAddr::from((std::net::Ipv6Addr::UNSPECIFIED, 25))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Trust {
    /// The trust root the apps' seals are checked against.
    pub root: PathBuf,
    /// The folder of the Organization's keys, when this machine seals its apps.
    pub keys: Option<PathBuf>,
    /// The signed release of this version of Stackforge, for the runtime's self-check.
    pub runtime_release: Option<PathBuf>,
    /// Lets unsealed and development versions run: never on a server people work on.
    #[serde(default)]
    pub developer_mode: bool,
    /// Where Forgeron's signed revocation list is read, every fifteen minutes; empty never reads
    /// it. Without a Forgeron key in the root there is nothing to read.
    #[serde(default = "forgeron_list")]
    pub revocations: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Backup {
    pub folder: PathBuf,
    /// The recovery key, which opens them.
    pub key_file: PathBuf,
    /// The hour of the daily one, UTC; `never` makes them only when asked.
    #[serde(default = "daily")]
    pub at: String,
    /// How many are kept.
    #[serde(default = "a_month")]
    pub keep: usize,
    /// For how many days each is kept (default: whatever its age, `keep` alone decides).
    pub days: Option<u32>,
    /// A command run after each one, with its path as last argument.
    #[serde(default)]
    pub after: Vec<String>,
}

fn forgeron_list() -> String {
    format!("{}/v1/revocations", crate::identity::DEFAULT_ACCOUNT_URL)
}

const fn yes() -> bool {
    true
}

fn daily() -> String {
    "03:00".into()
}

const fn a_month() -> usize {
    30
}

/// `03:00`, in minutes after midnight.
fn minutes(at: &str) -> Option<u32> {
    let (hours, minutes) = at.split_once(':')?;
    let (hours, minutes): (u32, u32) = (hours.parse().ok()?, minutes.parse().ok()?);
    (hours < 24 && minutes < 60).then(|| hours.saturating_mul(60).saturating_add(minutes))
}

/// Reads a recovery key from its file.
pub fn recovery_key(path: &Path) -> Result<RecoveryKey, Failure> {
    let text = std::fs::read_to_string(path).map_err(|e| Failure::io(path, &e))?;
    RecoveryKey::parse(&text).ok_or_else(|| {
        wrong(
            path,
            "not a recovery key: it is a line that starts with sfrk_",
        )
    })
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct App {
    /// Started with the server, never asleep.
    #[serde(default)]
    pub always_on: bool,
    /// Domains of its own, `support.example.com`: the first is where people are, the others and
    /// `<app>.<domain>` lead there. The DNS of each names this server.
    #[serde(default)]
    pub domains: Vec<String>,
}

/// A name a browser can ask and a certificate can have: two labels at least.
fn is_domain(name: &str) -> bool {
    let label = |l: &str| {
        (1..=63).contains(&l.len())
            && !l.starts_with('-')
            && !l.ends_with('-')
            && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    };
    name.len() <= 253 && name.contains('.') && name.split('.').all(label)
        // An address by number is no name.
        && !name.bytes().all(|b| b.is_ascii_digit() || b == b'.')
}

fn wrong(path: &Path, why: impl std::fmt::Display) -> Failure {
    Failure::new(Finding::error(
        codes::IO,
        format!("{}: {why}", path.display()),
    ))
}

impl HostFile {
    pub fn read(path: &Path) -> Result<Self, Failure> {
        let text = std::fs::read_to_string(path).map_err(|e| {
            let mut failure = Failure::io(path, &e);
            if e.kind() == std::io::ErrorKind::NotFound {
                *failure.finding = failure
                    .finding
                    .help("`stackforge host init` makes a server; --config names its file");
            }
            failure
        })?;
        let mut file: Self =
            toml::from_str(&text).map_err(|e| wrong(path, e.to_string().trim_end()))?;
        // Paths are relative to the file, whatever the folder the command runs in.
        let base = std::path::absolute(path)
            .ok()
            .and_then(|p| p.parent().map(Path::to_path_buf))
            .unwrap_or_default();
        let full = |p: &mut PathBuf| *p = base.join(&*p);
        full(&mut file.server.state);
        full(&mut file.trust.root);
        for p in [
            &mut file.trust.keys,
            &mut file.trust.runtime_release,
            &mut file.https.ca,
            &mut file.https.cert,
            &mut file.https.key,
        ]
        .into_iter()
        .flatten()
        {
            full(p);
        }
        if let Some(mail) = &mut file.mail {
            for p in [&mut mail.password_file, &mut mail.ca]
                .into_iter()
                .flatten()
            {
                full(p);
            }
        }
        if let Some(backup) = &mut file.backup {
            full(&mut backup.folder);
            full(&mut backup.key_file);
        }
        Ok(file)
    }

    /// How this server, whose file is `path`, is backed up.
    pub fn backup(&self, path: &Path) -> Result<Option<BackupConfig>, Failure> {
        let Some(backup) = &self.backup else {
            return Ok(None);
        };
        let at = match backup.at.as_str() {
            "never" => None,
            at => Some(minutes(at).ok_or_else(|| {
                wrong(
                    path,
                    format!("[backup] at = \"{at}\": write 03:00, or never"),
                )
            })?),
        };
        let mut files = vec![std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf())];
        let mail = self.mail.as_ref();
        files.extend(
            [
                mail.and_then(|m| m.password_file.clone()),
                mail.and_then(|m| m.ca.clone()),
                self.https.ca.clone(),
                self.https.cert.clone(),
                self.https.key.clone(),
                Some(self.trust.root.clone()),
                self.trust.runtime_release.clone(),
            ]
            .into_iter()
            .flatten(),
        );
        Ok(Some(BackupConfig {
            instance: self.instance.id.clone(),
            organization: self.organization.handle.clone(),
            folder: backup.folder.clone(),
            key: recovery_key(&backup.key_file)?,
            keep: backup.keep,
            days: backup.days,
            at,
            after: backup.after.clone(),
            files,
        }))
    }

    /// The Organization's keys, when this machine has them.
    pub fn keys(&self) -> Option<Keys> {
        self.trust
            .keys
            .as_deref()
            .map(Keys::at)
            .filter(Keys::can_seal)
    }

    pub fn admin_socket(&self) -> PathBuf {
        self.server.state.join("admin.sock")
    }

    pub fn admin_token(&self) -> PathBuf {
        self.server.state.join("admin.token")
    }

    fn tls(&self, path: &Path) -> Result<Tls, Failure> {
        let given = |file: &Option<PathBuf>, name: &str| {
            file.clone()
                .ok_or_else(|| wrong(path, format!("[https] mode = \"files\" needs `{name}`")))
        };
        Ok(match self.https.mode {
            HttpsMode::Proxy => Tls::Proxy,
            HttpsMode::Files => Tls::Files {
                cert: given(&self.https.cert, "cert")?,
                key: given(&self.https.key, "key")?,
            },
            HttpsMode::Acme => Tls::Acme(AcmeConfig {
                directory: self
                    .https
                    .directory
                    .clone()
                    .unwrap_or_else(|| LETS_ENCRYPT.to_owned()),
                contact: self.https.contact.clone(),
                ca: self.https.ca.clone(),
            }),
        })
    }

    /// This program, which confines the apps; tried first, so that a system that cannot do it is
    /// known at once, not at the first request.
    fn sandbox(&self, path: &Path) -> Result<Option<PathBuf>, Failure> {
        if !self.server.isolate_apps {
            return Ok(None);
        }
        let own = std::env::current_exe()
            .map_err(|e| Failure::bug(format!("cannot find this program: {e}")))?;
        let tried = std::process::Command::new(&own)
            .args(["sandbox", "--app", "--"])
            .arg(&own)
            .arg("--version")
            .output()
            .map_err(|e| Failure::io(&own, &e))?;
        // Confined, it may not read itself where it is installed: only the walls count.
        let words = [tried.stdout, tried.stderr].concat();
        if String::from_utf8_lossy(&words).contains(codes::NO_SANDBOX) {
            return Err(Failure::new(
                Finding::error(
                    codes::NO_SANDBOX,
                    "This system cannot confine the apps to their own files.",
                )
                .note("without it, the code of an app reads what the server reads: keys, other apps' data")
                .help(format!(
                    "use Linux 6.7 or later with Landlock, or write isolate_apps = false under [server] in {}",
                    path.display()
                )),
            ));
        }
        Ok(Some(own))
    }

    /// The domains of the apps, as the server compares them.
    fn domains(&self, path: &Path) -> Result<BTreeMap<String, Vec<String>>, Failure> {
        let own = self.server.domain.to_lowercase();
        let mut seen = std::collections::BTreeSet::new();
        let mut domains = BTreeMap::new();
        for (app, settings) in self.apps.iter().filter(|(_, a)| !a.domains.is_empty()) {
            let names: Vec<String> = settings.domains.iter().map(|d| d.to_lowercase()).collect();
            for name in &names {
                let why = if !is_domain(name) {
                    "is not a domain name: write it as in support.example.com"
                } else if *name == own || name.ends_with(&format!(".{own}")) {
                    "is under the domain of this server, whose names are the apps' own"
                } else if !seen.insert(name.clone()) {
                    "is given twice"
                } else {
                    continue;
                };
                return Err(wrong(path, format!("[apps.{app}] domains: {name} {why}")));
            }
            domains.insert(app.clone(), names);
        }
        Ok(domains)
    }

    fn smtp(&self) -> Result<Option<SmtpConfig>, Failure> {
        let Some(mail) = &self.mail else {
            return Ok(None);
        };
        let password = match &mail.password_file {
            Some(file) => Some(
                std::fs::read_to_string(file)
                    .map_err(|e| Failure::io(file, &e))?
                    .trim_end_matches(['\r', '\n'])
                    .to_owned(),
            ),
            None => None,
        };
        let (security, port) = match mail.security {
            MailSecurity::Tls => (Security::Tls, 465),
            MailSecurity::Starttls => (Security::StartTls, 587),
            MailSecurity::None => (Security::None, 25),
        };
        Ok(Some(SmtpConfig {
            host: mail.host.clone(),
            port: mail.port.unwrap_or(port),
            security,
            user: mail.user.clone(),
            password,
            from: mail.from.clone(),
            ca: mail.ca.clone(),
        }))
    }

    /// The server as sf-serve runs it.
    pub fn serve(&self, path: &Path, js_runtime: PathBuf) -> Result<ServeConfig, Failure> {
        let root = std::fs::read_to_string(&self.trust.root)
            .map_err(|e| Failure::io(&self.trust.root, &e))?;
        let root = serde_json::from_str(&root)
            .map_err(|e| wrong(&self.trust.root, format!("not a trust root: {e}")))?;
        let token = std::fs::read_to_string(self.admin_token())
            .map_err(|e| Failure::io(&self.admin_token(), &e))?;
        let tls = self.tls(path)?;
        let public = self.server.public_port.or(match tls {
            Tls::Proxy => Some(443),
            _ => None,
        });
        let idle = match self.server.idle_minutes {
            Some(0) => None,
            Some(minutes) => Some(Duration::from_secs(minutes.saturating_mul(60))),
            None => sf_supervisor::slot::Policy::default().idle_stop,
        };
        Ok(ServeConfig {
            apps: self
                .apps
                .iter()
                .map(|(name, app)| AppConfig {
                    name: name.clone(),
                    bundle_dir: PathBuf::new(),
                    secrets: BTreeMap::new(),
                    always_on: app.always_on,
                })
                .collect(),
            state_dir: self.server.state.clone(),
            listen: self.server.listen,
            base_domain: Some(self.server.domain.clone()),
            js_runtime,
            policy: sf_supervisor::slot::Policy {
                idle_stop: idle,
                ..Default::default()
            },
            trust: self
                .trust
                .runtime_release
                .clone()
                .map(|runtime_release| TrustFiles {
                    root: self.trust.root.clone(),
                    runtime_release,
                }),
            install: Some(InstallConfig {
                policy: sf_install::Policy {
                    root,
                    revoked: Default::default(),
                    stolen_since: Default::default(),
                    organization: self.organization.handle.clone(),
                    developer_mode: self.trust.developer_mode,
                    only_trusted: false,
                    instance: Some(self.instance.id.clone()),
                    official_builds_only: false,
                    isolation: None,
                },
                admin_socket: Some(self.admin_socket()),
                admin_token: Some(token.trim().to_owned()),
            }),
            sign_in: Some(SignInConfig {
                scheme: "https".into(),
                port: public,
                org_name: self.organization.name.clone(),
                domains: self.domains(path)?,
                ..SignInConfig::default()
            }),
            server: Some(ServerConfig {
                instance: Some(self.instance.id.clone()),
                tls,
                plain_listen: self.server.plain_listen,
                mail: self.smtp()?,
                receive: self
                    .mail
                    .as_ref()
                    .and_then(|m| m.receive.as_ref())
                    .map(|r| ReceiveConfig {
                        domain: r.domain.to_lowercase(),
                        listen: r.listen,
                        resolver: None,
                    }),
                metrics_listen: self.server.metrics_listen,
                backup: self.backup(path)?,
                sandbox: self.sandbox(path)?,
                revocations: Some(self.trust.revocations.clone()).filter(|u| !u.is_empty()),
            }),
        })
    }
}

/// What `host init` writes in the file.
pub struct Fresh<'a> {
    pub instance: &'a str,
    pub instance_name: &'a str,
    pub handle: &'a str,
    pub name: &'a str,
    pub admin: &'a str,
    pub domain: &'a str,
    pub state: &'a Path,
    pub https: HttpsMode,
    pub cert: Option<&'a Path>,
    pub key: Option<&'a Path>,
    pub mail: Option<FreshMail<'a>>,
    pub root: &'a Path,
    pub keys: Option<&'a Path>,
    /// The file of the recovery key.
    pub recovery: &'a Path,
    pub backups: &'a Path,
}

pub struct FreshMail<'a> {
    pub host: &'a str,
    pub user: Option<&'a str>,
    pub from: &'a str,
    pub password_file: &'a Path,
}

/// The file of a new server, with a word on each setting.
pub fn write(fresh: &Fresh<'_>) -> String {
    // A JSON string is a TOML basic string.
    let q = |text: &str| serde_json::Value::from(text).to_string();
    let p = |path: &Path| q(&path.display().to_string());
    let (listen, plain) = match fresh.https {
        HttpsMode::Proxy => ("127.0.0.1:8080", "# plain_listen = \"[::]:80\""),
        _ => ("[::]:443", "plain_listen = \"[::]:80\""),
    };
    let https = match fresh.https {
        HttpsMode::Acme => format!(
            "# Certificates from Let's Encrypt, one per address, renewed by the server. Every\n\
             # `<app>.{}` must point here, and port 80 be open.\n\
             mode = \"acme\"\ncontact = {}\n",
            fresh.domain,
            q(fresh.admin)
        ),
        HttpsMode::Files => format!(
            "# Your certificate, for `*.{}`; read again when the files change.\n\
             mode = \"files\"\ncert = {}\nkey = {}\n",
            fresh.domain,
            p(fresh.cert.unwrap_or(Path::new(""))),
            p(fresh.key.unwrap_or(Path::new("")))
        ),
        HttpsMode::Proxy => {
            "# A proxy in front speaks HTTPS: it must pass Host, and set X-Forwarded-For.\n\
             mode = \"proxy\"\n"
                .to_owned()
        }
    };
    let mail = match &fresh.mail {
        Some(mail) => format!(
            "[mail]\nhost = {}\n# starttls (587), tls (465), or none for a relay on this machine.\n\
             security = \"starttls\"\nfrom = {}\n{}password_file = {}\n\n\
             # The apps receive mail at `<box>.<app>@<domain>`: its MX record names this machine, and\n\
             # port 25 is open. Never the domain your people have their mail at.\n\
             # [mail.receive]\n# domain = {}\n",
            q(mail.host),
            q(mail.from),
            mail.user
                .map(|u| format!("user = {}\n", q(u)))
                .unwrap_or_default(),
            p(mail.password_file),
            q(&format!("in.{}", fresh.domain)),
        ),
        None => "# Without a mail provider nobody receives a sign-in code: fill this in.\n\
                 # [mail]\n# host = \"smtp.example.com\"\n# security = \"starttls\"\n\
                 # from = \"apps@example.com\"\n# user = \"apps@example.com\"\n\
                 # password_file = \"smtp.password\"\n"
            .to_owned(),
    };
    let keys = fresh.keys.map_or_else(
        || "# keys = \"trust\"  # only when this machine seals the apps\n".to_owned(),
        |k| {
            format!(
                "# The keys that seal your apps. Moved to another machine, a stolen server cannot\n\
                 # approve an app: seal there with `stackforge trust seal`, and remove this line.\n\
                 keys = {}\n",
                p(k)
            )
        },
    );
    format!(
        "# A Stackforge server. `stackforge host start` reads this file; restart it after a change.\n\n\
         [instance]\n# This server's identity: never change it.\nid = {}\nname = {}\n\n\
         [organization]\nhandle = {}\nname = {}\nadmin = {}\n\n\
         [server]\n# Each app answers at `<app>.<domain>`.\ndomain = {}\nstate = {}\n\
         listen = \"{listen}\"\n{plain}\n# Prometheus /metrics and /healthz: never on a public address.\n\
         metrics_listen = \"127.0.0.1:9464\"\n\n\
         [https]\n{https}\n{mail}\n\
         [trust]\nroot = {}\n{keys}\n\
         [backup]\n# Encrypted with the recovery key: without it nobody opens them, you included.\n\
         folder = {}\nkey_file = {}\n\
         # Each day at this hour, UTC (or \"never\"), and how many are kept.\nat = \"03:00\"\nkeep = 30\n\
         # A disk that dies takes the backups beside it: copy them elsewhere. The path comes last.\n\
         # after = [\"/usr/local/bin/copy-backup\"]\n\n\
         # An app at a domain of its own, whose DNS names this server.\n\
         # [apps.helpdesk]\n# domains = [\"support.example.com\"]\n",
        q(fresh.instance),
        q(fresh.instance_name),
        q(fresh.handle),
        q(fresh.name),
        q(fresh.admin),
        q(fresh.domain),
        p(fresh.state),
        p(fresh.root),
        p(fresh.backups),
        p(fresh.recovery),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fresh(https: HttpsMode, mail: bool) -> String {
        write(&Fresh {
            instance: "inst_01JF0000000000000000000000",
            instance_name: "Main \"server\"",
            handle: "acme",
            name: "Acme",
            admin: "ada@acme.test",
            domain: "apps.acme.test",
            state: Path::new("/var/lib/stackforge"),
            https,
            cert: Some(Path::new("cert.pem")),
            key: Some(Path::new("key.pem")),
            mail: mail.then_some(FreshMail {
                host: "smtp.acme.test",
                user: Some("apps"),
                from: "apps@acme.test",
                password_file: Path::new("smtp.password"),
            }),
            root: Path::new("root.json"),
            keys: Some(Path::new("trust")),
            recovery: Path::new("recovery.key"),
            backups: Path::new("/var/lib/stackforge/backups"),
        })
    }

    #[test]
    fn what_init_writes_is_read_back() {
        for https in [HttpsMode::Acme, HttpsMode::Files, HttpsMode::Proxy] {
            for mail in [true, false] {
                let file: HostFile = toml::from_str(&fresh(https, mail)).unwrap();
                assert_eq!(file.instance.name, "Main \"server\"");
                assert_eq!(file.https.mode, https);
                assert_eq!(file.mail.is_some(), mail);
            }
        }
    }

    #[test]
    fn the_mails_of_the_apps_come_in_on_port_25() {
        // As the comment of the file says it, without its `#`.
        let text = fresh(HttpsMode::Acme, true)
            .replace("# [mail.receive]\n# domain", "[mail.receive]\ndomain");
        let file: HostFile = toml::from_str(&text).unwrap();
        let receive = file.mail.unwrap().receive.unwrap();
        assert_eq!(receive.domain, "in.apps.acme.test");
        assert_eq!(receive.listen.to_string(), "[::]:25");
    }

    #[test]
    fn a_domain_of_an_app_is_a_name_of_its_own() {
        let read = |line: &str| {
            let text = format!(
                "{}\n[apps.crm]\ndomains = {line}\n",
                fresh(HttpsMode::Acme, true)
            );
            let file: HostFile = toml::from_str(&text).unwrap();
            file.domains(Path::new("host.toml"))
        };
        assert_eq!(
            read("[\"CRM.acme.example\", \"acme-crm.example\"]").unwrap()["crm"],
            ["crm.acme.example", "acme-crm.example"]
        );
        for wrong in [
            "[\"crm\"]",
            "[\"https://crm.acme.example\"]",
            "[\"*.acme.example\"]",
            "[\"192.0.2.1\"]",
            "[\"crm.apps.acme.test\"]",
            "[\"a.example\", \"A.example\"]",
        ] {
            assert!(read(wrong).is_err(), "{wrong}");
        }
    }

    #[test]
    fn an_hour_is_read_or_refused() {
        assert_eq!(minutes("03:00"), Some(180));
        assert_eq!(minutes("23:59"), Some(1439));
        for wrong in ["", "3", "24:00", "03:60", "a:b", "-1:00"] {
            assert_eq!(minutes(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn a_misspelt_setting_is_refused() {
        let text = fresh(HttpsMode::Acme, false).replace("contact", "contacts");
        let error = toml::from_str::<HostFile>(&text).unwrap_err().to_string();
        assert!(error.contains("contacts"), "{error}");
    }
}
