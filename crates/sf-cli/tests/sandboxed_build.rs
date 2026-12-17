//! A build in the sandbox, as the cloud builder runs it: the same source gives the same bytes,
//! and an app whose code reaches for the network or for a file outside its folder at build time
//! does not build. Needs Bun, as the other end-to-end tests do.
#![cfg(test)]
#![cfg(target_os = "linux")]

use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

const BIN: &str = env!("CARGO_BIN_EXE_stackforge");

fn repo() -> PathBuf {
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
        .canonicalize()
        .unwrap()
}

/// Bun's own binary: `bun` on the PATH may be a shim (proto) that reads more than its binary,
/// so the build is told which one to run (`STACKFORGE_BUN`) and may read its folder.
fn bun() -> PathBuf {
    let output = Command::new("bun")
        .args(["-e", "console.log(process.execPath)"])
        .output()
        .unwrap();
    PathBuf::from(String::from_utf8_lossy(&output.stdout).trim())
}

/// `stackforge build` of `project` into `out`, confined to them, the workspace's packages (which
/// `create` links in node_modules), Bun and this binary.
fn sandboxed_build(project: &Path, out: &Path) -> Output {
    let repo = repo();
    std::fs::create_dir_all(project.join(".stackforge")).unwrap();
    std::fs::create_dir_all(out.parent().unwrap()).unwrap();
    let read = [
        project.to_path_buf(),
        repo.join("packages"),
        repo.join("node_modules"),
        bun().parent().unwrap().to_path_buf(),
        PathBuf::from(BIN),
    ];
    let mut command = Command::new(BIN);
    command.arg("sandbox");
    for path in &read {
        command.arg("--read").arg(path);
    }
    command
        .arg("--write")
        .arg(project.join(".stackforge"))
        .arg("--write")
        .arg(out.parent().unwrap())
        .arg("--")
        .arg(BIN)
        .arg("build")
        .arg("-C")
        .arg(project)
        .arg("-o")
        .arg(out)
        .arg("--json")
        .env("STACKFORGE_PACKAGES", repo.join("packages"))
        .env("STACKFORGE_BUN", bun())
        .output()
        .unwrap()
}

fn refused(output: &Output) -> bool {
    let refused = String::from_utf8_lossy(&output.stdout).contains("SF0017");
    if refused {
        eprintln!("this kernel cannot confine: the sandbox refused, as it must");
    }
    refused
}

fn project(work: &Path, name: &str) -> PathBuf {
    let created = Command::new(BIN)
        .args(["create", name, "--owner", "me", "--json"])
        .current_dir(work)
        .env("STACKFORGE_PACKAGES", repo().join("packages"))
        .output()
        .unwrap();
    assert!(
        created.status.success(),
        "create: {}",
        String::from_utf8_lossy(&created.stdout)
    );
    work.join(name)
}

#[test]
fn the_same_source_builds_to_the_same_bytes() {
    let work = tempfile::tempdir().unwrap();
    let app = project(work.path(), "same-bytes");
    let first = sandboxed_build(&app, &work.path().join("out/first.sfb"));
    if refused(&first) {
        return;
    }
    assert!(
        first.status.success(),
        "{}",
        String::from_utf8_lossy(&first.stdout)
    );
    let second = sandboxed_build(&app, &work.path().join("out/second.sfb"));
    assert!(
        second.status.success(),
        "{}",
        String::from_utf8_lossy(&second.stdout)
    );
    let a = std::fs::read(work.path().join("out/first.sfb")).unwrap();
    let b = std::fs::read(work.path().join("out/second.sfb")).unwrap();
    assert!(!a.is_empty());
    assert!(a == b, "two builds of one source differ");
}

#[test]
fn app_code_that_reaches_out_at_build_time_does_not_build() {
    let work = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    let secret = work.path().join("secret.txt");
    std::fs::write(&secret, "do-not-leak").unwrap();

    for (name, code) in [
        (
            "reads-network",
            format!("await fetch(\"http://127.0.0.1:{port}/\");\n"),
        ),
        (
            "reads-disk",
            format!(
                "import {{ readFileSync }} from \"node:fs\";\nreadFileSync({:?}, \"utf8\");\n",
                secret.display().to_string()
            ),
        ),
    ] {
        let app = project(work.path(), name);
        let module = app.join("modules/greetings/module.ts");
        let original = std::fs::read_to_string(&module).unwrap();
        std::fs::write(&module, format!("{code}{original}")).unwrap();
        let out = work.path().join(format!("out/{name}.sfb"));
        let built = sandboxed_build(&app, &out);
        if refused(&built) {
            return;
        }
        let text = String::from_utf8_lossy(&built.stdout);
        assert!(!built.status.success(), "{name} built: {text}");
        // It failed for what the app did, not because the build worker could not start.
        assert!(!text.contains("did not start"), "{name}: {text}");
        assert!(!out.exists(), "{name} wrote a bundle");
    }
    // Nothing reached the listener.
    assert!(listener.accept().is_err());
}
