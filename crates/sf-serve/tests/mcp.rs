//! The Organization's MCP address end to end (P2-16): a client finds the authorization server,
//! a member signs in and agrees, the client gets a token, lists the tools of two apps with the
//! member's levels (an admin sees more), calls one as the member, and every call lands in the
//! audit log of the app it reached. A refresh token rotates; an ended connection stops at once.
//! Needs Bun on the PATH (`scripts/setup`), or STACKFORGE_TEST_JS.

#![cfg(test)]
#![cfg(unix)]

use std::collections::BTreeMap;
use std::io::{Read as _, Write as _};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use serde_json::{Value, json};
use sf_core::access::{Grant, Method, Subject};
use sf_serve::mcp::ClientDocuments;
use sf_serve::serve::{AppConfig, ServeConfig, quick_policy, serve};
use sf_serve::sign_in::SignInConfig;
use sha2::{Digest, Sha256};

const CLIENT: &str = "https://claude.test/oauth/client.json";
const CALLBACK: &str = "http://localhost:33418/callback";
const VERIFIER: &str = "a-verifier-of-forty-three-characters-or-more-0123";

struct Reply {
    status: u16,
    headers: Vec<(String, String)>,
    body: String,
}

impl Reply {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(n, _)| n.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    fn cookie(&self, name: &str) -> Option<String> {
        self.headers
            .iter()
            .filter(|(n, _)| n.eq_ignore_ascii_case("set-cookie"))
            .filter_map(|(_, v)| v.split(';').next()?.split_once('='))
            .find(|(n, _)| *n == name)
            .map(|(_, v)| v.to_owned())
    }

    fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap_or_else(|_| panic!("not JSON: {}", self.body))
    }
}

fn request(
    url: &str,
    host: &str,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &str,
) -> Reply {
    let address = url.trim_start_matches("http://");
    let mut stream = TcpStream::connect(address).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(30)))
        .unwrap();
    let extra: String = headers
        .iter()
        .map(|(n, v)| format!("{n}: {v}\r\n"))
        .collect();
    write!(
        stream,
        "{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n{extra}Content-Length: {}\r\n\r\n{body}",
        body.len()
    )
    .unwrap();
    let mut response = String::new();
    let _read = stream.read_to_string(&mut response);
    let (head, rest) = response.split_once("\r\n\r\n").unwrap();
    let mut lines = head.split("\r\n");
    let status = lines
        .next()
        .and_then(|l| l.get(9..12))
        .and_then(|s| s.parse().ok())
        .unwrap();
    let headers: Vec<(String, String)> = lines
        .filter_map(|l| l.split_once(':'))
        .map(|(n, v)| (n.trim().to_owned(), v.trim().to_owned()))
        .collect();
    let chunked = headers
        .iter()
        .any(|(n, v)| n.eq_ignore_ascii_case("transfer-encoding") && v.contains("chunked"));
    let body = if chunked {
        rest.split("\r\n")
            .collect::<Vec<_>>()
            .chunks(2)
            .filter_map(|pair| pair.get(1).copied())
            .collect()
    } else {
        rest.to_owned()
    };
    Reply {
        status,
        headers,
        body,
    }
}

fn split(location: &str) -> (String, String) {
    let rest = location.trim_start_matches("http://");
    let (host, path) = rest.split_once('/').unwrap();
    (host.to_owned(), format!("/{path}"))
}

fn encode(text: &str) -> String {
    text.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                char::from(b).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

fn query(location: &str) -> BTreeMap<String, String> {
    location
        .split_once('?')
        .map_or("", |(_, q)| q)
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .map(|(k, v)| {
            let mut out = Vec::new();
            let bytes = v.as_bytes();
            let mut i = 0;
            while i < bytes.len() {
                if bytes[i] == b'%' {
                    out.push(u8::from_str_radix(&v[i + 1..i + 3], 16).unwrap());
                    i += 3;
                } else {
                    out.push(bytes[i]);
                    i += 1;
                }
            }
            (k.to_owned(), String::from_utf8(out).unwrap())
        })
        .collect()
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_dir(&entry.path(), &target);
        } else {
            std::fs::copy(entry.path(), target).unwrap();
        }
    }
}

/// The server, its address, and the hosts the test talks to.
struct Org {
    server: sf_serve::serve::ServeHandle,
    url: String,
    mcp: String,
    sign_in: String,
    root: PathBuf,
}

fn start(name: &str) -> Org {
    let root = std::env::temp_dir().join(format!("sf-mcp-{name}-{}", std::process::id()));
    let _fresh = std::fs::remove_dir_all(&root).is_ok();
    std::fs::create_dir_all(&root).unwrap();
    let crate_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let _pinned = std::fs::copy(
        crate_dir.join("../../.prototools"),
        root.join(".prototools"),
    )
    .is_ok();
    let apps = ["notes", "tasks"]
        .iter()
        .map(|name| {
            let bundle = root.join("bundles").join(name);
            copy_dir(&crate_dir.join("tests/app"), &bundle);
            AppConfig {
                name: (*name).to_owned(),
                bundle_dir: bundle,
                secrets: BTreeMap::from([("NOTES_KEY".to_owned(), "k".to_owned())]),
                always_on: false,
            }
        })
        .collect();
    // Claude's metadata document, as its address would serve it.
    let documents = ClientDocuments(Arc::new(|url: &str| {
        assert_eq!(url, CLIENT);
        Ok(json!({
            "client_id": CLIENT,
            "client_name": "Claude",
            "redirect_uris": [CALLBACK],
            "token_endpoint_auth_method": "none",
        }))
    }));
    let config = ServeConfig {
        server: None,
        apps,
        state_dir: root.join("state"),
        listen: "127.0.0.1:0".parse().unwrap(),
        base_domain: Some("acme.localhost".into()),
        js_runtime: std::env::var_os("STACKFORGE_TEST_JS")
            .map_or_else(|| "bun".into(), PathBuf::from),
        policy: quick_policy(None),
        trust: None,
        install: None,
        sign_in: Some(SignInConfig {
            scheme: "http".into(),
            org_name: "Acme".into(),
            client_documents: documents,
            mcp_tools: sf_serve::McpTools::Classic,
            ..SignInConfig::default()
        }),
    };
    let server = serve(config, |_| {}).expect("the server starts (is Bun on the PATH?)");
    let url = server.url().to_owned();
    let port = url.rsplit(':').next().unwrap().to_owned();
    Org {
        server,
        url,
        mcp: format!("mcp.acme.localhost:{port}"),
        sign_in: format!("sign-in.acme.localhost:{port}"),
        root,
    }
}

fn challenge() -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(VERIFIER.as_bytes()))
}

/// The whole authorization of a member: the client opens `/authorize`, the member signs in
/// (an Organization session already open) and allows; the code becomes tokens.
fn connect(org: &Org, person: &str, client: &str, replay: bool) -> Value {
    let (_id, org_token) = org
        .server
        .org()
        .unwrap()
        .members()
        .start_session(person, Method::EmailCode, now())
        .unwrap();
    let resource = format!("http://{}/mcp", org.mcp);
    let authorize = format!(
        "/authorize?response_type=code&client_id={}&redirect_uri={}&code_challenge={}&code_challenge_method=S256&state=xyz&resource={}&scope=mcp",
        encode(client),
        encode(CALLBACK),
        challenge(),
        encode(&resource)
    );
    // Not signed in on the MCP address: off to sign in, as for an app.
    let first = request(&org.url, &org.mcp, "GET", &authorize, &[], "");
    assert_eq!(first.status, 303, "{}", first.body);
    let (host, path) = split(first.header("location").unwrap());
    assert_eq!(host, org.sign_in);
    assert!(path.starts_with("/?app=mcp&return="), "{path}");
    let cookie = format!("__Host-sf_org={org_token}");
    let handshake = request(
        &org.url,
        &org.sign_in,
        "GET",
        &path,
        &[("Cookie", &cookie)],
        "",
    );
    assert_eq!(handshake.status, 303, "{}", handshake.body);
    let (host, path) = split(handshake.header("location").unwrap());
    assert_eq!(host, org.mcp);
    let back = request(&org.url, &org.mcp, "GET", &path, &[], "");
    assert_eq!(back.status, 303);
    assert_eq!(back.header("location"), Some(authorize.as_str()));
    let session = format!(
        "__Host-sf_session={}",
        back.cookie("__Host-sf_session").unwrap()
    );

    // The consent screen names the client and the apps.
    let consent = request(
        &org.url,
        &org.mcp,
        "GET",
        &authorize,
        &[("Cookie", &session)],
        "",
    );
    assert_eq!(consent.status, 200, "{}", consent.body);
    assert!(
        consent.body.contains("asks to use your apps of Acme"),
        "{}",
        consent.body
    );
    assert!(
        consent.body.contains("<li>notes</li><li>tasks</li>"),
        "{}",
        consent.body
    );
    assert!(
        consent.body.contains("you go back to <strong>"),
        "{}",
        consent.body
    );
    let csrf = consent
        .body
        .split("name=\"csrf\" value=\"")
        .nth(1)
        .unwrap()
        .split('"')
        .next()
        .unwrap()
        .to_owned();
    let form = |decision: &str, csrf: &str| {
        format!(
            "client_id={}&redirect_uri={}&response_type=code&code_challenge={}&code_challenge_method=S256&state=xyz&resource={}&csrf={csrf}&decision={decision}",
            encode(client),
            encode(CALLBACK),
            challenge(),
            encode(&resource)
        )
    };
    let form_headers = [
        ("Cookie", session.as_str()),
        ("Content-Type", "application/x-www-form-urlencoded"),
    ];
    // A forged form (no csrf) is refused.
    let forged = request(
        &org.url,
        &org.mcp,
        "POST",
        "/authorize",
        &form_headers,
        &form("allow", "x"),
    );
    assert_eq!(forged.status, 400);
    let allowed = request(
        &org.url,
        &org.mcp,
        "POST",
        "/authorize",
        &form_headers,
        &form("allow", &csrf),
    );
    assert_eq!(allowed.status, 303, "{}", allowed.body);
    let location = allowed.header("location").unwrap();
    assert!(location.starts_with(CALLBACK), "{location}");
    let answer = query(location);
    assert_eq!(answer["state"], "xyz");
    assert_eq!(answer["iss"], format!("http://{}", org.mcp));
    let token_form = format!(
        "grant_type=authorization_code&code={}&redirect_uri={}&client_id={}&code_verifier={VERIFIER}&resource={}",
        encode(&answer["code"]),
        encode(CALLBACK),
        encode(client),
        encode(&resource)
    );
    let tokens = request(
        &org.url,
        &org.mcp,
        "POST",
        "/token",
        &[("Content-Type", "application/x-www-form-urlencoded")],
        &token_form,
    );
    assert_eq!(tokens.status, 200, "{}", tokens.body);
    if !replay {
        return tokens.json();
    }
    // The code works once; played again, it ends what it gave.
    let again = request(
        &org.url,
        &org.mcp,
        "POST",
        "/token",
        &[("Content-Type", "application/x-www-form-urlencoded")],
        &token_form,
    );
    assert_eq!(again.json()["error"], "invalid_grant");
    let token = tokens.json()["access_token"].as_str().unwrap().to_owned();
    let ended = mcp(org, &token, "ping", json!({}));
    assert_eq!(ended.status, 401);
    tokens.json()
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
        .try_into()
        .unwrap()
}

/// One MCP request, revision 2026-07-28.
fn mcp(org: &Org, token: &str, method: &str, params: Value) -> Reply {
    let body = json!({ "jsonrpc": "2.0", "id": 7, "method": method, "params": params });
    let bearer = format!("Bearer {token}");
    request(
        &org.url,
        &org.mcp,
        "POST",
        "/mcp",
        &[
            ("Authorization", &bearer),
            ("Content-Type", "application/json"),
            ("Accept", "application/json, text/event-stream"),
            ("MCP-Protocol-Version", "2026-07-28"),
            ("Mcp-Method", method),
        ],
        &body.to_string(),
    )
}

fn tool_names(reply: &Reply) -> Vec<String> {
    reply.json()["result"]["tools"]
        .as_array()
        .unwrap_or_else(|| panic!("{}", reply.body))
        .iter()
        .map(|t| t["name"].as_str().unwrap().to_owned())
        .collect()
}

fn audit(root: &Path, app: &str) -> Vec<Value> {
    let db = rusqlite::Connection::open(root.join(format!("state/apps/{app}/data/host.sqlite")))
        .unwrap();
    let mut statement = db.prepare("SELECT event FROM audit ORDER BY seq").unwrap();
    statement
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(|t| serde_json::from_str(&t.unwrap()).unwrap())
        .filter(|e: &Value| e["op"] == "mcp.call")
        .collect()
}

#[test]
fn one_address_for_every_app_with_the_members_rights_and_an_audit() {
    let org = start("rights");
    let members = || org.server.org().unwrap().members();
    let ada = members()
        .add_person("ada@acme.test", Some("Ada"), false, 0)
        .unwrap();
    let bob = members()
        .add_person("bob@acme.test", Some("Bob"), false, 0)
        .unwrap();
    members().add_to_team("admin", &bob).unwrap();
    // The test app declares no profile: everyone is given a level by hand, else no one but
    // admins opens it.
    for app in ["notes", "tasks"] {
        members()
            .set_app_grant(app, &Subject::Everyone, &Grant::Custom(vec!["read".into()]))
            .unwrap();
    }

    // A client without a token learns where to get one.
    let bare = mcp(&org, "", "tools/list", json!({}));
    assert_eq!(bare.status, 401);
    let challenge_header = bare.header("www-authenticate").unwrap().to_owned();
    assert!(
        challenge_header.contains(&format!(
            "resource_metadata=\"http://{}/.well-known/oauth-protected-resource/mcp\"",
            org.mcp
        )),
        "{challenge_header}"
    );
    let metadata = request(
        &org.url,
        &org.mcp,
        "GET",
        "/.well-known/oauth-protected-resource/mcp",
        &[],
        "",
    )
    .json();
    assert_eq!(metadata["resource"], format!("http://{}/mcp", org.mcp));
    let server = request(
        &org.url,
        &org.mcp,
        "GET",
        "/.well-known/oauth-authorization-server",
        &[],
        "",
    )
    .json();
    assert_eq!(server["issuer"], metadata["authorization_servers"][0]);
    assert_eq!(server["client_id_metadata_document_supported"], true);
    assert_eq!(server["code_challenge_methods_supported"], json!(["S256"]));

    let ada_tokens = connect(&org, &ada, CLIENT, false);
    let bob_tokens = connect(&org, &bob, CLIENT, false);
    let ada_token = ada_tokens["access_token"].as_str().unwrap();
    let bob_token = bob_tokens["access_token"].as_str().unwrap();

    // One address, the tools of both apps, each with the member's rights.
    let discovered = mcp(&org, ada_token, "server/discover", json!({})).json();
    assert!(
        discovered["result"]["supportedVersions"]
            .as_array()
            .unwrap()
            .contains(&json!("2026-07-28"))
    );
    let ada_tools = tool_names(&mcp(&org, ada_token, "tools/list", json!({})));
    assert_eq!(ada_tools, ["notes_notes_whoami", "tasks_notes_whoami"]);
    let bob_tools = tool_names(&mcp(&org, bob_token, "tools/list", json!({})));
    assert_eq!(
        bob_tools,
        [
            "notes_notes_whoami",
            "notes_notes_purge",
            "tasks_notes_whoami",
            "tasks_notes_purge"
        ]
    );

    // A call acts for the member, with a ticket the app's host accepts.
    let called = mcp(
        &org,
        ada_token,
        "tools/call",
        json!({ "name": "tasks_notes_whoami", "arguments": { "q": 1 } }),
    )
    .json();
    assert_eq!(called["id"], 7);
    assert_eq!(called["result"]["structuredContent"]["id"], ada.as_str());
    assert_eq!(
        called["result"]["structuredContent"]["arguments"],
        json!({ "q": 1 })
    );
    assert_eq!(called["result"]["structuredContent"]["hostOk"], true);
    // What Ada may not do, she cannot call, nor reach another way.
    let refused = mcp(
        &org,
        ada_token,
        "tools/call",
        json!({ "name": "notes_notes_purge" }),
    )
    .json();
    assert_eq!(refused["error"]["code"], -32602, "{refused}");
    let nowhere = mcp(&org, ada_token, "tools/call", json!({ "name": "crm_x" })).json();
    assert_eq!(nowhere["error"]["code"], -32602);
    let purged = mcp(
        &org,
        bob_token,
        "tools/call",
        json!({ "name": "notes_notes_purge", "arguments": { "fail": true } }),
    )
    .json();
    assert_eq!(purged["result"]["isError"], true);
    // The 2025 handshake still answers.
    let init = mcp(&org, ada_token, "initialize", json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "old", "version": "1" } })).json();
    assert_eq!(init["result"]["protocolVersion"], "2025-06-18");

    // A refresh token rotates; the old one played again ends the connection.
    let refresh = |token: &str| {
        request(
            &org.url,
            &org.mcp,
            "POST",
            "/token",
            &[("Content-Type", "application/x-www-form-urlencoded")],
            &format!(
                "grant_type=refresh_token&refresh_token={}&client_id={}",
                encode(token),
                encode(CLIENT)
            ),
        )
    };
    let renewed = refresh(ada_tokens["refresh_token"].as_str().unwrap());
    assert_eq!(renewed.status, 200, "{}", renewed.body);
    let new_access = renewed.json()["access_token"].as_str().unwrap().to_owned();
    assert_eq!(mcp(&org, &new_access, "ping", json!({})).status, 200);
    assert_eq!(members().mcp_connections(Some(&ada)).unwrap().len(), 1);
    let connection = members().mcp_connections(Some(&bob)).unwrap()[0].id.clone();
    members().revoke_mcp_connection(&connection).unwrap();
    let ended = mcp(&org, bob_token, "tools/list", json!({}));
    assert_eq!(ended.status, 401);
    assert!(
        ended
            .header("www-authenticate")
            .unwrap()
            .contains("invalid_token")
    );

    // A client may also register itself (RFC 7591).
    let registered = request(
        &org.url,
        &org.mcp,
        "POST",
        "/register",
        &[("Content-Type", "application/json")],
        &json!({ "client_name": "Inspector", "redirect_uris": [CALLBACK] }).to_string(),
    );
    assert_eq!(registered.status, 201, "{}", registered.body);
    let client_id = registered.json()["client_id"].as_str().unwrap().to_owned();
    assert!(client_id.starts_with("mcl_"));
    let carol = members()
        .add_person("carol@acme.test", Some("Carol"), false, 0)
        .unwrap();
    let _replayed = connect(&org, &carol, &client_id, true);
    let carol_tokens = connect(&org, &carol, &client_id, false);
    let carol_tools = tool_names(&mcp(
        &org,
        carol_tokens["access_token"].as_str().unwrap(),
        "tools/list",
        json!({}),
    ));
    assert_eq!(carol_tools, ["notes_notes_whoami", "tasks_notes_whoami"]);

    // Every call is in the audit log of the app it reached, with the member.
    let root = org.root.clone();
    drop(org);
    let tasks = audit(&root, "tasks");
    assert_eq!(tasks.len(), 1, "{tasks:#?}");
    assert_eq!(tasks[0]["actor"], json!({ "kind": "user", "id": ada }));
    assert_eq!(tasks[0]["resource"], "notes_whoami");
    assert_eq!(tasks[0]["decision"], "allow");
    assert_eq!(tasks[0]["permission"], "mcp.expose");
    let notes = audit(&root, "notes");
    let seen: Vec<(String, String, Value)> = notes
        .iter()
        .map(|e| {
            (
                e["actor"]["id"].as_str().unwrap().to_owned(),
                e["decision"].as_str().unwrap().to_owned(),
                e["reason"].clone(),
            )
        })
        .collect();
    assert_eq!(
        seen,
        [
            (ada.clone(), "deny".to_owned(), json!("refused")),
            (bob.clone(), "allow".to_owned(), json!("tool_error")),
        ]
    );
}
