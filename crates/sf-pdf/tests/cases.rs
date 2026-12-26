//! The cases of `fixtures/pdf`, which the module of the cloud reads too: both write the same bytes.

use std::{fmt::Write as _, fs, path::PathBuf};

use serde::Deserialize;
use sf_pdf::{Ask, Files, Refusal, write};
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
struct Case {
    name: String,
    ask: Ask,
    #[serde(default)]
    images: Vec<String>,
    /// Of the PDF.
    #[serde(default)]
    sha256: Option<String>,
    /// What the refusal says.
    #[serde(default)]
    refused: Option<String>,
}

fn folder() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/pdf")
}

#[test]
fn every_case_gives_what_it_says() {
    let cases: Vec<Case> =
        serde_json::from_slice(&fs::read(folder().join("cases.json")).unwrap()).unwrap();
    let mut wrong = String::new();
    for case in cases {
        let images = case
            .images
            .iter()
            .map(|name| (name.clone(), fs::read(folder().join(name)).unwrap()))
            .collect();
        let fonts = Vec::new();
        match (write(&case.ask, Files { images, fonts }), &case.refused) {
            (Ok(pdf), None) => {
                assert!(pdf.starts_with(b"%PDF-"), "{}", case.name);
                let mut sha256 = String::new();
                for byte in Sha256::digest(&pdf) {
                    write!(sha256, "{byte:02x}").unwrap();
                }
                if let Ok(out) = std::env::var("SF_PDF_OUT") {
                    fs::write(PathBuf::from(out).join(format!("{}.pdf", case.name)), &pdf).unwrap();
                }
                if case.sha256.as_deref() != Some(&sha256) {
                    writeln!(wrong, "{}: sha256 {sha256}", case.name).unwrap();
                }
            }
            (Err(Refusal::Wrong(why) | Refusal::TooLarge(why)), Some(said)) => {
                assert!(why.contains(said.as_str()), "{}: {why}", case.name);
            }
            (answer, _) => panic!("{}: {:?}", case.name, answer.map(|pdf| pdf.len())),
        }
    }
    assert!(wrong.is_empty(), "\n{wrong}");
}
