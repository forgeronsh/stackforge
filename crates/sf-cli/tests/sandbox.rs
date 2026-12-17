//! `stackforge sandbox`: the confinement the cloud builder runs a build in. The confined program
//! reads and writes only where it is told, and opens no TCP connection. Where the kernel cannot
//! enforce it, the command refuses to run the program at all (SF0017).
#![cfg(test)]
#![cfg(target_os = "linux")]

use std::net::TcpListener;
use std::process::{Command, Output};

fn sandbox(read: &[&std::path::Path], write: &[&std::path::Path], program: &[&str]) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_stackforge"));
    command.arg("sandbox");
    for path in read {
        command.arg("--read").arg(path);
    }
    for path in write {
        command.arg("--write").arg(path);
    }
    command.arg("--").args(program).output().unwrap()
}

/// Whether this kernel refused to confine: then the program must not have run.
fn refused(output: &Output) -> bool {
    let refused = String::from_utf8_lossy(&output.stderr).contains("SF0017")
        || String::from_utf8_lossy(&output.stdout).contains("SF0017");
    if refused {
        eprintln!("this kernel cannot confine: the sandbox refused, as it must");
        assert!(!output.status.success());
    }
    refused
}

#[test]
fn reads_and_writes_only_its_folders() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("source");
    let out = dir.path().join("out");
    std::fs::create_dir_all(&source).unwrap();
    std::fs::create_dir_all(&out).unwrap();
    std::fs::write(source.join("app.ts"), "inside").unwrap();
    let outside = dir.path().join("outside.txt");
    std::fs::write(&outside, "outside").unwrap();
    let script = format!(
        "cat {src}/app.ts; echo; echo written > {out}/bundle && echo wrote-out; \
         cat {outside} 2>/dev/null && echo LEAK-read || echo read-denied; \
         echo x > {src}/new 2>/dev/null && echo LEAK-write || echo write-denied",
        src = source.display(),
        out = out.display(),
        outside = outside.display(),
    );
    let output = sandbox(&[&source], &[&out], &["/bin/sh", "-c", &script]);
    if refused(&output) {
        return;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    assert_eq!(
        text.lines().collect::<Vec<_>>(),
        ["inside", "wrote-out", "read-denied", "write-denied"],
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(
        std::fs::read_to_string(out.join("bundle")).unwrap(),
        "written\n"
    );
    assert!(!source.join("new").exists());
}

#[test]
fn opens_no_tcp_connection() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    let script = format!(
        "import socket\ntry:\n    socket.create_connection(('127.0.0.1', {port}), 2)\n    print('LEAK-tcp')\nexcept OSError as e:\n    print('tcp-denied', e.errno)\n"
    );
    let output = sandbox(&[], &[], &["/usr/bin/python3", "-I", "-c", &script]);
    if refused(&output) {
        return;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(
        text.starts_with("tcp-denied"),
        "{text} {}",
        String::from_utf8_lossy(&output.stderr)
    );
    // Nothing reached the listener.
    assert!(listener.accept().is_err());
}
