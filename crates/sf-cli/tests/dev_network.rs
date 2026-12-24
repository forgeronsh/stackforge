//! The internet in `stackforge dev`, with the real binary: `ctx.http.fetch` reaches a service of
//! the developer's machine that app.ts declares, and the global fetch reaches nothing, as on
//! Forgeron Cloud.
//!
//! It needs Bun, as the CI has: it never skips.

#![cfg(test)]
#![cfg(unix)]

#[expect(dead_code, reason = "this test needs neither MCP nor the end event")]
mod common;

use std::io::{Read, Write};
use std::net::TcpListener;
use std::time::Duration;

use common::{DevProcess, http, stackforge};

const ACTION: &str = r#"import { action, z } from "@stackforge/sdk";

export const sayHello = action(
  {
    name: "greetings.sayHello",
    description: "Call an address.",
    access: "write",
    input: z.object({ url: z.string(), own: z.boolean().optional() }),
  },
  async ({ url, own }, ctx) => {
    if (own) {
      try {
        await fetch(url);
        return { said: "open" };
      } catch (error) {
        return { said: String(error) };
      }
    }
    const reply = await ctx.http.fetch(url);
    return { said: await reply.text() };
  },
);
"#;

#[test]
fn the_app_reaches_what_it_declares_and_only_through_the_host() {
    let service = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = service.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for mut stream in service.incoming().map_while(Result::ok) {
            let _read = stream.read(&mut [0; 4096]);
            let _sent = stream.write_all(
                b"HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\noutside",
            );
        }
    });

    let work = tempfile::tempdir().unwrap();
    let (code, events) = stackforge(work.path(), &["create", "hello-net", "--owner", "me"]);
    assert_eq!(code, 0, "create: {events:#?}");
    let project = work.path().join("hello-net");
    let app = project.join("app.ts");
    let source = std::fs::read_to_string(&app).unwrap();
    let declared = source.replace(
        "  permissions: {",
        "  permissions: {\n    \"network.fetch\": { level: \"sensitive\", why: \"Call a service.\", targets: [\"127.0.0.1\"] },",
    );
    assert_ne!(declared, source);
    std::fs::write(&app, declared).unwrap();
    std::fs::write(
        project.join("modules/greetings/actions/say-hello.action.ts"),
        ACTION,
    )
    .unwrap();

    let mut dev = DevProcess::start(&project);
    let url = dev.ready_url(Duration::from_secs(120));
    let call = |body: String| http(&url, "POST", "/api/greetings.sayHello", Some(&body));

    let said = call(format!(r#"{{"url":"http://127.0.0.1:{port}/"}}"#));
    assert_eq!(said["result"]["said"], "outside", "{said}");

    let said = call(format!(
        r#"{{"url":"http://127.0.0.1:{port}/","own":true}}"#
    ));
    let error = said["result"]["said"].as_str().unwrap_or_default();
    assert!(error.contains("ctx.http.fetch"), "{said}");

    let refused = call(r#"{"url":"https://example.com/"}"#.to_owned());
    assert_eq!(refused["error"]["code"], "FORBIDDEN", "{refused}");
    dev.stop();
}
