//! Reads the app id from `nsh-app/nsh.json`, its only source, so the updater checks the id the package was built with.

use std::path::Path;

fn main() {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../nsh.json");
    println!("cargo:rerun-if-changed={}", manifest.display());
    let text = std::fs::read_to_string(&manifest)
        .unwrap_or_else(|err| panic!("cannot read {}: {err}", manifest.display()));
    let app: serde_json::Value = serde_json::from_str(&text)
        .unwrap_or_else(|err| panic!("invalid {}: {err}", manifest.display()));
    let id = app
        .get("id")
        .and_then(serde_json::Value::as_str)
        .filter(|id| !id.is_empty())
        .unwrap_or_else(|| panic!("{} needs a non-empty \"id\"", manifest.display()));
    println!("cargo:rustc-env=BYOK_APP_ID={id}");
}
