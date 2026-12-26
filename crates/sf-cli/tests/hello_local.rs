//! Phase 1, "hello local", end to end with the real binary: `create` a project from the hello
//! template, `build` it into a .sfb that matches the C1 and C2 JSON Schemas and bundle.json,
//! then `dev` it in the Local Runtime and call an action and a query over HTTP, open its page and
//! see the page change after an edit.
//!
//! It needs Bun, the project's runtime, as the CI has: it never skips.

#![cfg(test)]

mod common;

use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use common::{DevProcess, end, http, mcp, repo, stackforge};
use serde_json::Value;

fn schema(name: &str) -> jsonschema::Validator {
    let text = std::fs::read_to_string(repo().join("schemas").join(format!("{name}.schema.json")))
        .unwrap();
    jsonschema::validator_for(&serde_json::from_str(&text).unwrap()).unwrap()
}

#[test]
fn create_build_and_dev_the_hello_app() {
    let work = tempfile::tempdir().unwrap();

    // create
    let (code, events) = stackforge(work.path(), &["create", "hello-e2e", "--owner", "me"]);
    assert_eq!(code, 0, "create: {events:#?}");
    assert_eq!(end(&events)["app"], "local.hello-e2e");
    let project = work.path().join("hello-e2e");
    assert!(project.join("node_modules/@stackforge/build").exists());

    // a second create in the same folder is refused: SF0003, exit 1
    let (code, events) = stackforge(work.path(), &["create", "hello-e2e", "--owner", "me"]);
    assert_eq!(code, 1);
    assert!(events.iter().any(|e| e["code"] == "SF0003"), "{events:#?}");

    // build
    let (code, events) = stackforge(&project, &["build"]);
    assert_eq!(code, 0, "build: {events:#?}");
    let done = end(&events);
    let sfb = PathBuf::from(done["bundle"].as_str().unwrap());
    assert!(
        sfb.ends_with(".stackforge/dist/hello-e2e-0.1.0.sfb"),
        "{sfb:?}"
    );
    let files = sf_bundle::read_sfb(&sfb).unwrap();
    let index = sf_bundle::index(&files).unwrap();
    assert!(
        schema("bundle").is_valid(&index),
        "bundle.json against its schema"
    );
    assert_eq!(sf_bundle::verify(&index, &files), vec![]);
    let manifest: Value = serde_json::from_slice(&files["manifest.json"]).unwrap();
    let errors: Vec<String> = schema("manifest")
        .iter_errors(&manifest)
        .map(|e| e.to_string())
        .collect();
    assert!(
        errors.is_empty(),
        "manifest.json against its schema: {errors:#?}"
    );
    assert_eq!(done["digest"], sf_bundle::digest(&index).unwrap().as_str());

    // the route: listed in the manifest, and its path for the front doors
    assert_eq!(
        manifest["routes"]["greetings.export"]["path"], "/greetings.csv",
        "{manifest:#}"
    );
    assert_eq!(files["assets/_sf/routes.json"], b"[\"/greetings.csv\"]\n");

    // the page: listed in the manifest, bundled for the browser under assets/ with public/
    assert_eq!(manifest["pages"]["home"]["path"], "/", "{manifest:#}");
    let names: Vec<&String> = files.keys().collect();
    let pages_js = names
        .iter()
        .find(|n| n.starts_with("assets/_sf/pages/app-") && n.ends_with(".js"))
        .unwrap_or_else(|| panic!("no pages module: {names:?}"));
    assert!(
        names
            .iter()
            .any(|n| n.starts_with("assets/_sf/pages/app-") && n.ends_with(".css")),
        "{names:?}"
    );
    assert!(files.contains_key("assets/favicon.svg"), "{names:?}");
    let index_html = String::from_utf8_lossy(&files["assets/index.html"]).into_owned();
    assert!(
        index_html.contains(&format!(
            "src=\"/{}\"",
            pages_js.trim_start_matches("assets/")
        )),
        "{index_html}"
    );
    assert!(
        index_html.contains("id=\"sf-shell\"") && index_html.contains("id=\"sf-root\""),
        "{index_html}"
    );
    assert!(
        !String::from_utf8_lossy(&files["worker/index.js"]).contains("Who should we greet?"),
        "ui/ stays out of the worker"
    );
    assert_eq!(done["sealed"], false);

    // the same source builds the same bytes
    let first = std::fs::read(&sfb).unwrap();
    let (code, _) = stackforge(&project, &["build"]);
    assert_eq!(code, 0);
    assert_eq!(
        std::fs::read(&sfb).unwrap(),
        first,
        "a rebuild gives the same .sfb"
    );

    // dev: the Local Runtime, an action, a query
    let mut dev = DevProcess::start(&project);
    let url = dev.ready_url(Duration::from_secs(120));
    let said = http(
        &url,
        "POST",
        "/api/greetings.sayHello",
        Some(r#"{"name":"Ada"}"#),
    );
    assert_eq!(said["ok"], true, "{said}");
    assert_eq!(said["result"]["message"], "Hello, Ada!");
    let listed = http(&url, "GET", "/api/greetings.list", None);
    assert_eq!(listed["ok"], true, "{listed}");
    assert!(listed.to_string().contains("Ada"), "{listed}");

    // MCP: the same app, as tools for Claude (revision 2026-07-28, one POST per request)
    let tools = mcp(&url, "tools/list", r#"{}"#, None);
    let names: Vec<&str> = tools["result"]["tools"]
        .as_array()
        .unwrap_or_else(|| panic!("{tools}"))
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert_eq!(names, ["greetings_list", "greetings_sayHello"], "{tools}");
    let called = mcp(
        &url,
        "tools/call",
        r#"{"name":"greetings_sayHello","arguments":{"name":"Grace"}}"#,
        Some("greetings_sayHello"),
    );
    assert_eq!(
        called["result"]["structuredContent"]["message"], "Hello, Grace!",
        "{called}"
    );

    // the page: a page load gets index.html (with the dev reload script), its module is cached
    let (head, page) = raw(&url, "/", &[("Sec-Fetch-Mode", "navigate")]);
    assert!(head.starts_with("HTTP/1.1 200"), "{head}");
    assert!(page.contains("id=\"sf-root\""), "{page}");
    assert!(page.contains("/__stackforge/dev/reload"), "{page}");
    let script = script_of(&page);
    let (head, module) = raw(&url, &script, &[]);
    assert!(
        head.to_ascii_lowercase()
            .contains("cache-control: public, max-age=31536000, immutable"),
        "{head}"
    );
    assert!(
        module.contains("Who should we greet?"),
        "the page is in the module"
    );
    // a path no file has, opened in the browser: index.html, the page router decides
    let (head, other) = raw(&url, "/greetings/42", &[("Accept", "text/html")]);
    assert!(head.starts_with("HTTP/1.1 200") && other == page, "{head}");

    // the path of a route, opened in the browser: the app's answer, not the page
    let (head, file) = raw(&url, "/greetings.csv", &[("Sec-Fetch-Mode", "navigate")]);
    let head = head.to_ascii_lowercase();
    assert!(head.starts_with("http/1.1 200"), "{head}");
    assert!(head.contains("content-type: text/csv"), "{head}");
    assert!(head.contains("filename=\"greetings.csv\""), "{head}");
    assert!(
        file.contains("Name,Greeting,Said at") && file.contains("Ada,\"Hello, Ada!\","),
        "{file}"
    );

    // an edit of the page: rebuilt, reloaded, a new module is served
    let file = project.join("modules/greetings/ui/pages/home.page.tsx");
    let source = std::fs::read_to_string(&file).unwrap();
    std::fs::write(
        &file,
        source.replace("<h1>Hello</h1>", "<h1>Hello again</h1>"),
    )
    .unwrap();
    let deadline = Instant::now() + Duration::from_secs(60);
    let changed = loop {
        let (_, page) = raw(&url, "/", &[("Sec-Fetch-Mode", "navigate")]);
        let now = script_of(&page);
        if now != script {
            break now;
        }
        assert!(
            Instant::now() < deadline,
            "the page was not rebuilt in time"
        );
        std::thread::sleep(Duration::from_millis(200));
    };
    let (_, module) = raw(&url, &changed, &[]);
    assert!(module.contains("Hello again"));

    // what the app opens to anyone answers at its public address, and nothing else does
    let public = [("Host", "hello-e2e-public.localhost")];
    let (head, _) = raw(&url, "/greetings.csv", &public);
    assert!(head.starts_with("HTTP/1.1 404"), "{head}");
    let source = std::fs::read_to_string(project.join("app.ts")).unwrap();
    std::fs::write(
        project.join("modules/greetings/routes/welcome.route.ts"),
        r#"import { route } from "@stackforge/sdk";

export const welcome = route(
  {
    name: "greetings.welcome",
    description: "Says who asks.",
    method: "GET",
    path: "/welcome",
    access: "read",
    audience: "public",
    rateLimit: { per: "caller", max: 100, window: "1h" },
  },
  (_, { caller }) => new Response(`Welcome, ${caller.kind}`),
);
"#,
    )
    .unwrap();
    std::fs::write(
        project.join("app.ts"),
        source.replace(
            "permissions: {",
            r#"guests: { signUp: "open", keep: "12 months" },
  permissions: {
    "public.expose": { level: "sensitive", why: "Welcome anyone." },
    "guests.sign-in": { level: "sensitive", why: "Let the club in." },"#,
        ),
    )
    .unwrap();
    std::fs::write(
        project.join("modules/greetings/ui/pages/hall.page.tsx"),
        r#"import { page } from "@stackforge/sdk";

export const hall = page(
  { name: "hall", title: "Hall", path: "/hall/:name", access: "read", audience: "public" },
  () => <h1>The hall is open</h1>,
);
"#,
    )
    .unwrap();
    std::fs::write(
        project.join("modules/greetings/ui/pages/club.page.tsx"),
        r#"import { page } from "@stackforge/sdk";

export const club = page(
  { name: "club", title: "Club", path: "/club", access: "read", audience: "guests" },
  () => <h1>The club</h1>,
);
"#,
    )
    .unwrap();
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        let (head, body) = raw(&url, "/welcome", &public);
        if head.starts_with("HTTP/1.1 200") {
            assert_eq!(body, "Welcome, anyone");
            break;
        }
        assert!(
            Instant::now() < deadline,
            "nothing opened in time: {head} {body}"
        );
        std::thread::sleep(Duration::from_millis(200));
    }
    let (head, body) = raw(&url, "/greetings.csv", &public);
    assert!(head.starts_with("HTTP/1.1 404"), "{head}");
    assert!(!body.contains("Ada"), "{body}");
    // a page open to anyone comes with its own module, without the code of the others
    let (head, page) = raw(&url, "/hall/north", &public);
    assert!(head.starts_with("HTTP/1.1 200"), "{head}");
    let script = script_of(&page);
    assert!(script.starts_with("/_sf/public/pages/app-"), "{script}");
    let (head, module) = raw(&url, &script, &public);
    assert!(head.contains("immutable"), "{head}");
    assert!(module.contains("The hall is open"));
    assert!(!module.contains("Hello again"));
    // a page of the guests asks them to sign in first
    let (head, _) = raw(&url, "/club", &public);
    assert!(head.starts_with("HTTP/1.1 303"), "{head}");
    assert!(head.contains("/_sf/guest?return=/club"), "{head}");
    let (_, body) = raw(&url, "/_sf/guest?return=/club", &public);
    assert!(body.contains("Send me a code"), "{body}");
    for path in ["/", &changed, "/_sf/public/../pages/x.js", "/favicon.svg"] {
        let (head, _) = raw(&url, path, &public);
        assert!(head.starts_with("HTTP/1.1 404"), "{path}: {head}");
    }
    dev.stop();
}

/// The `src` of the pages' module in index.html.
fn script_of(page: &str) -> String {
    let start = page.find("<script type=\"module\" src=\"").unwrap() + 27;
    let end = page[start..].find('"').unwrap();
    page[start..start + end].to_owned()
}

/// A GET with `Connection: close`: the head and the body as text.
fn raw(base: &str, path: &str, headers: &[(&str, &str)]) -> (String, String) {
    let authority = base.trim_start_matches("http://").to_owned();
    let mut stream = TcpStream::connect(&authority).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(30)))
        .unwrap();
    let host = headers.iter().find(|(name, _)| *name == "Host");
    let host = host.map_or(authority.as_str(), |(_, host)| host);
    let extra: String = headers
        .iter()
        .filter(|(name, _)| *name != "Host")
        .map(|(k, v)| format!("{k}: {v}\r\n"))
        .collect();
    let request =
        format!("GET {path} HTTP/1.1\r\nHost: {host}\r\n{extra}Connection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    let (head, body) = response.split_once("\r\n\r\n").unwrap();
    (head.to_owned(), body.to_owned())
}
