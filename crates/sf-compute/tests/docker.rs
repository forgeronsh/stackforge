//! Real jobs in real boxes. They need Docker and gVisor, and the first one builds the box from the
//! Internet. Docker's own socket is refused on a server, so they speak to it by its address:
//! `DOCKER_HOST=tcp://127.0.0.1:2375 cargo test -p sf-compute -- --ignored`.
#![cfg(test)]

use std::time::{Duration, Instant};

use sf_compute::{Boxes, Ended, Job, Size, Tools, open_output};

struct Run {
    ended: Ended,
    folder: tempfile::TempDir,
}

impl Run {
    fn output(&self, name: &str) -> String {
        let (file, _) = open_output(&self.folder.path().join("work"), name).unwrap();
        std::io::read_to_string(file).unwrap()
    }
}

async fn run(script: &str, seconds: u64, wanted: impl Fn() -> bool) -> Run {
    let folder = tempfile::tempdir().unwrap();
    let boxes = Boxes::new(folder.path(), true);
    let work = folder.path().join("work");
    std::fs::create_dir(&work).unwrap();
    std::fs::write(work.join("sales.csv"), "day,amount\n1,10\n2,32\n").unwrap();
    std::fs::write(folder.path().join("script.py"), script).unwrap();
    boxes.prepare(Tools::Python).await.unwrap();
    let ended = boxes
        .run(
            &Job {
                tools: Tools::Python,
                size: Size::Small,
                timeout: Duration::from_secs(seconds),
                work: &work,
                script: &folder.path().join("script.py"),
            },
            wanted,
        )
        .await;
    Run { ended, folder }
}

#[tokio::test]
#[ignore = "needs Docker and gVisor"]
async fn a_script_reads_its_files_and_leaves_its_results() {
    let run = run(
        "import json, pandas as pd, numpy, scipy, openpyxl
json.dump({'total': int(pd.read_csv('sales.csv').amount.sum())}, open('output.json', 'w'))",
        120,
        || true,
    )
    .await;
    assert_eq!(run.ended, Ended::Done);
    assert_eq!(run.output("output.json"), r#"{"total": 42}"#);
}

#[tokio::test]
#[ignore = "needs Docker and gVisor"]
async fn a_script_reaches_neither_the_internet_nor_the_machine() {
    let run = run(
        "import json, os, socket
def refused(act):
    try: act(); return False
    except OSError: return True
json.dump([
    refused(lambda: socket.create_connection(('1.1.1.1', 443), 3)),
    refused(lambda: open('/etc/mine', 'w')),
    refused(lambda: open('/script.py', 'a')),
    os.path.exists('/var/run/docker.sock'),
], open('output.json', 'w'))",
        120,
        || true,
    )
    .await;
    assert_eq!(run.ended, Ended::Done);
    assert_eq!(run.output("output.json"), "[true, true, true, false]");
}

#[tokio::test]
#[ignore = "needs Docker and gVisor"]
async fn a_script_that_goes_wrong_says_why() {
    let ended = run("raise ValueError('no sales')", 120, || true)
        .await
        .ended;
    let Ended::Failed { why, log } = ended else {
        panic!("{ended:?}");
    };
    assert_eq!(why, "ValueError: no sales");
    assert!(log.starts_with("Traceback"));

    let greedy = "x = []\nwhile True: x.append(bytearray(b'x' * 2**28))";
    let ended = run(greedy, 120, || true).await.ended;
    let Ended::Failed { why, .. } = ended else {
        panic!("{ended:?}");
    };
    assert!(why.to_lowercase().contains("memory"), "{why}");
}

#[tokio::test]
#[ignore = "needs Docker and gVisor"]
async fn a_script_too_long_or_not_wanted_any_more_is_stopped() {
    let sleep = "import time; time.sleep(600)";
    let from = Instant::now();
    let ended = run(sleep, 3, || true).await.ended;
    let Ended::Failed { why, .. } = ended else {
        panic!("{ended:?}");
    };
    assert_eq!(why, "it took more than its 3 seconds");
    let by = Instant::now() + Duration::from_secs(3);
    let ended = run(sleep, 600, || Instant::now() < by).await.ended;
    assert_eq!(ended, Ended::Unwanted);
    assert!(from.elapsed() < Duration::from_mins(1));
}
