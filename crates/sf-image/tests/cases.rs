//! The cases that the WebAssembly module of the cloud passes too (`fixtures/image/cases.json`).

use std::path::Path;

use serde::Deserialize;
use sf_image::{Fit, Format, ImageError, Resize, resize};
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
struct Cases {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    file: String,
    ask: Ask,
    expect: serde_json::Value,
}

#[derive(Deserialize)]
struct Ask {
    width: Option<u32>,
    height: Option<u32>,
    fit: String,
    format: Option<String>,
    quality: u8,
}

#[test]
fn gives_the_pictures_of_the_cloud() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/image");
    let read = |file: &str| std::fs::read(dir.join(file)).unwrap();
    let Cases { cases } = serde_json::from_slice(&read("cases.json")).unwrap();
    for Case {
        name,
        file,
        ask,
        expect,
    } in cases
    {
        let ask = Resize {
            width: ask.width,
            height: ask.height,
            fit: if ask.fit == "cover" {
                Fit::Cover
            } else {
                Fit::Inside
            },
            format: ask.format.map(|format| match format.as_str() {
                "jpeg" => Format::Jpeg,
                "png" => Format::Png,
                _ => Format::Webp,
            }),
            quality: ask.quality,
        };
        let got = match resize(read(&file), &ask) {
            Ok(small) => serde_json::json!({
                "width": small.width,
                "height": small.height,
                "type": small.format.media_type(),
                "bytes": small.bytes.len(),
                "sha256": Sha256::digest(&small.bytes)
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<String>(),
            }),
            Err(error) => serde_json::json!({
                "refused": match error {
                    ImageError::TooLarge { .. } | ImageError::TooHeavy => "too_large",
                    _ => "constraint_failed",
                },
                "message": error.to_string(),
            }),
        };
        assert_eq!(got, expect, "{name}");
    }
}

#[test]
fn leaves_out_where_a_photo_was_taken() {
    let photo = include_bytes!("../../../fixtures/image/phone.jpg");
    let holds = |bytes: &[u8]| bytes.windows(4).any(|w| w == b"Exif");
    let ask = Resize {
        width: None,
        height: None,
        fit: Fit::Inside,
        format: None,
        quality: 80,
    };
    let small = resize(photo.to_vec(), &ask).unwrap();
    assert!(holds(photo) && !holds(&small.bytes));
}
