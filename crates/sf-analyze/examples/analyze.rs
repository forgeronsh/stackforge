//! Prints what the Static Analyser reads in a project: `cargo run -p sf-analyze --example analyze -- <root>`.
#![expect(clippy::print_stdout, reason = "an example prints")]

use std::path::PathBuf;
use std::time::Instant;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let root = std::env::args()
        .nth(1)
        .map_or_else(|| PathBuf::from("."), PathBuf::from);
    let start = Instant::now();
    let analysis = sf_analyze::analyze(&root)?;
    let elapsed = start.elapsed();
    let out = serde_json::json!({
        "skeleton": analysis.skeleton,
        "diagnostics": analysis.diagnostics,
        "files_checked": analysis.files_checked,
        "duration_us": elapsed.as_micros(),
    });
    println!("{}", serde_json::to_string_pretty(&out)?);
    Ok(())
}
