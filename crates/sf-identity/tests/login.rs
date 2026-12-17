//! login, whoami (with its renewal) and logout against a stand-in of the account service that
//! answers as `account.<domain>` does and checks each signature of the device.
#![cfg(test)]

use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use chrono::{DateTime, TimeZone as _, Utc};
use ed25519_dalek::{Signature, Verifier as _, VerifyingKey};
use serde_json::{Value, json};
use sf_identity::{Client, IdentityError, KeyStore, Settings, current, login, logout, signed_call};

fn now() -> DateTime<Utc> {
    std::time::SystemTime::now().into()
}

#[derive(Default)]
struct Service {
    public_key: Option<VerifyingKey>,
    polls: u32,
    approved: bool,
    renewals: u32,
    revoked: bool,
    issued_at: i64,
}

fn verify(key: Option<&VerifyingKey>, message: &str, signature: &str) -> bool {
    let (Some(key), Ok(bytes)) = (key, URL_SAFE_NO_PAD.decode(signature)) else {
        return false;
    };
    let Ok(signature) = Signature::from_slice(&bytes) else {
        return false;
    };
    key.verify(message.as_bytes(), &signature).is_ok()
}

fn issued(service: &Service) -> Value {
    let from = Utc.timestamp_opt(service.issued_at, 0).unwrap();
    let until = from + chrono::Duration::days(7);
    json!({
        "ok": true,
        "certificate": STANDARD.encode(format!("cert {}", service.renewals)),
        "identity": {
            "format": "stackforge.identity/1",
            "subject": {
                "kind": "person",
                "account": "acct_01JF0000000000000000000ADA",
                "handle": "lea",
                "name": "Léa Moreau",
                "device": { "id": "dev_01JF0000000000000000000ADA", "name": "laptop" }
            },
            "organizations": [],
            "issuedAt": from.format("%Y-%m-%dT%H:%M:%SZ").to_string(),
            "expiresAt": until.format("%Y-%m-%dT%H:%M:%SZ").to_string(),
        }
    })
}

/// A call signed by the device: the stand-in checks it as the account service does.
fn signed(service: &Service, path: &str, headers: &[(String, String)], raw: &[u8]) -> (u16, Value) {
    let header = |name: &str| {
        headers
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.clone())
            .unwrap_or_default()
    };
    let digest: String = <sha2::Sha256 as sha2::Digest>::digest(raw)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let message = format!(
        "stackforge-call\nPOST {path}\n{digest}\n{}\n{}",
        header("x-stackforge-device"),
        header("x-stackforge-at")
    );
    if !verify(
        service.public_key.as_ref(),
        &message,
        &header("x-stackforge-signature"),
    ) {
        return (401, json!({ "ok": false, "reason": "bad_proof" }));
    }
    let body: Value = serde_json::from_slice(raw).unwrap_or(Value::Null);
    if body["handle"] == "hub" {
        return (400, json!({ "ok": false, "reason": "reserved_handle" }));
    }
    (
        200,
        json!({ "ok": true, "organization": { "handle": body["handle"] } }),
    )
}

fn answer(
    service: &mut Service,
    path: &str,
    headers: &[(String, String)],
    raw: &[u8],
) -> (u16, Value) {
    if path.starts_with("/v1/organizations/") {
        return signed(service, path, headers, raw);
    }
    let body: Value = serde_json::from_slice(raw).unwrap_or(Value::Null);
    let text = |k: &str| body[k].as_str().unwrap_or_default().to_owned();
    let refuse = |reason: &str| (400, json!({ "ok": false, "reason": reason }));
    match path {
        "/v1/device/code" => {
            let raw = URL_SAFE_NO_PAD.decode(text("publicKey")).unwrap();
            service.public_key = Some(VerifyingKey::from_bytes(&raw.try_into().unwrap()).unwrap());
            (
                200,
                json!({
                    "ok": true, "deviceCode": "dc", "userCode": "BCDFGHJK",
                    "verificationUri": "https://account.test/device",
                    "verificationUriComplete": "https://account.test/device?code=BCDFGHJK",
                    "expiresIn": 600, "interval": 5
                }),
            )
        }
        "/v1/device/token" => {
            if !verify(
                service.public_key.as_ref(),
                "stackforge-device-token\ndc",
                &text("signature"),
            ) {
                return refuse("bad_proof");
            }
            service.polls += 1;
            match service.polls {
                1 => refuse("authorization_pending"),
                2 => refuse("slow_down"),
                _ if !service.approved => refuse("authorization_pending"),
                _ => (200, issued(service)),
            }
        }
        "/v1/identity/renew" => {
            let message = format!(
                "stackforge-identity-renew\n{}\n{}",
                text("device"),
                text("at")
            );
            if !verify(service.public_key.as_ref(), &message, &text("signature")) {
                return refuse("bad_proof");
            }
            if service.revoked {
                return refuse("revoked");
            }
            service.renewals += 1;
            service.issued_at = DateTime::parse_from_rfc3339(&text("at"))
                .unwrap()
                .timestamp();
            (200, issued(service))
        }
        "/v1/device/revoke" => {
            let message = format!(
                "stackforge-device-revoke\n{}\n{}",
                text("device"),
                text("at")
            );
            if !verify(service.public_key.as_ref(), &message, &text("signature")) {
                return refuse("bad_proof");
            }
            service.revoked = true;
            (200, json!({ "ok": true }))
        }
        _ => (
            404,
            json!({ "ok": false, "error": { "code": "NOT_FOUND" } }),
        ),
    }
}

/// The stand-in, on a port of this machine; it serves until the test ends.
fn serve(service: Arc<Mutex<Service>>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let path = line.split(' ').nth(1).unwrap_or_default().to_owned();
            let mut length = 0;
            let mut headers = Vec::new();
            loop {
                let mut header = String::new();
                reader.read_line(&mut header).unwrap();
                if header.trim().is_empty() {
                    break;
                }
                if let Some((name, value)) = header.split_once(':') {
                    headers.push((name.trim().to_lowercase(), value.trim().to_owned()));
                }
                if let Some(v) = header.to_lowercase().strip_prefix("content-length:") {
                    length = v.trim().parse().unwrap();
                }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let (status, reply) = answer(&mut service.lock().unwrap(), &path, &headers, &body);
            let reply = reply.to_string();
            write!(
                stream,
                "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}",
                reply.len()
            )
            .unwrap();
        }
    });
    address
}

#[test]
fn logs_in_by_the_device_flow_renews_by_itself_and_logs_out() {
    let home = tempfile::tempdir().unwrap();
    let service = Arc::new(Mutex::new(Service {
        issued_at: now().timestamp(),
        ..Service::default()
    }));
    let base = serve(Arc::clone(&service));
    let settings = Settings {
        account_url: base.clone(),
        home: home.path().to_path_buf(),
        store: KeyStore::File(home.path().join("identity").join("device.key")),
    };
    let client = Client::new(&base).unwrap();
    assert!(matches!(
        current(&settings, &client, now()),
        Err(IdentityError::NotSignedIn)
    ));

    let mut shown = Vec::new();
    let mut waits = Vec::new();
    let saved = login(
        &settings,
        &client,
        "laptop",
        &mut |prompt| shown.push(prompt.user_code.clone()),
        &mut |wait| {
            waits.push(wait);
            // The person approves while the CLI waits.
            if waits.len() == 3 {
                service.lock().unwrap().approved = true;
            }
        },
    )
    .unwrap();
    assert_eq!(shown, ["BCDFGHJK"]);
    // 5 s, then 10 s once the service said slow_down.
    assert_eq!(
        waits,
        [
            Duration::from_secs(5),
            Duration::from_secs(5),
            Duration::from_secs(10)
        ]
    );
    assert_eq!(
        saved.device().as_deref(),
        Some("dev_01JF0000000000000000000ADA")
    );
    let key = home.path().join("identity").join("device.key");
    assert_eq!(std::fs::read(&key).unwrap().len(), 32);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        assert_eq!(
            std::fs::metadata(&key).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    // Fresh: whoami does not ask the service.
    let at = now();
    let fresh = current(&settings, &client, at).unwrap();
    assert!(!fresh.renewed);
    assert_eq!(service.lock().unwrap().renewals, 0);

    // 6 days later, less than 2 days are left: renewed, signed by the device key.
    let later = at + chrono::Duration::days(6);
    let renewed = current(&settings, &client, later).unwrap();
    assert!(renewed.renewed);
    assert_eq!(renewed.certificate, b"cert 1");
    assert!(renewed.identity.expires_at > later + chrono::Duration::days(6));
    assert_eq!(service.lock().unwrap().renewals, 1);

    // A call in the name of this device: signed over its path and body, refusals carried.
    let created = signed_call(
        &settings,
        &client,
        "/v1/organizations/create",
        &json!({ "handle": "moreau" }),
        later,
    )
    .unwrap();
    assert_eq!(created["organization"]["handle"], "moreau");
    assert!(matches!(
        signed_call(
            &settings,
            &client,
            "/v1/organizations/create",
            &json!({ "handle": "hub" }),
            later,
        ),
        Err(IdentityError::Refused(reason)) if reason == "reserved_handle"
    ));

    // logout revokes the device and forgets everything; a second one has nothing to do.
    assert!(logout(&settings, &client, later).unwrap());
    assert!(service.lock().unwrap().revoked);
    assert!(!key.exists());
    assert!(matches!(
        current(&settings, &client, later),
        Err(IdentityError::NotSignedIn)
    ));
    assert!(!logout(&settings, &client, later).unwrap());
}

#[test]
fn an_expired_identity_that_cannot_renew_asks_for_login_and_offline_keeps_a_valid_one() {
    let home = tempfile::tempdir().unwrap();
    let service = Arc::new(Mutex::new(Service {
        issued_at: now().timestamp(),
        approved: true,
        ..Service::default()
    }));
    let base = serve(Arc::clone(&service));
    let settings = Settings {
        account_url: base.clone(),
        home: home.path().to_path_buf(),
        store: KeyStore::File(home.path().join("identity").join("device.key")),
    };
    let client = Client::new(&base).unwrap();
    login(&settings, &client, "box", &mut |_| {}, &mut |_| {}).unwrap();

    // Revoked from the browser: a certificate still valid is kept, an expired one is not.
    service.lock().unwrap().revoked = true;
    let soon = now() + chrono::Duration::days(6);
    assert!(!current(&settings, &client, soon).unwrap().renewed);
    let after = now() + chrono::Duration::days(8);
    assert!(matches!(
        current(&settings, &client, after),
        Err(IdentityError::Expired(reason)) if reason.contains("revoked")
    ));

    // Offline, a valid certificate still answers.
    let offline = Client::new("http://127.0.0.1:9").unwrap();
    assert!(current(&settings, &offline, soon).is_ok());
    // Nothing but HTTPS, except this machine.
    assert!(Client::new("http://account.example").is_err());
}
