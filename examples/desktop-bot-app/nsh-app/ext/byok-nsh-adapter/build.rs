//! Reads the app id from `nsh-app/nsh.json`, its only source, so the updater checks the id the package was built with.

fn main() {
    // NSH can generate a new Cargo.toml that still points at this build script.
    let app: serde_json::Value = serde_json::from_str(include_str!("../../nsh.json"))
        .unwrap_or_else(|err| panic!("invalid nsh.json: {err}"));
    let id = app
        .get("id")
        .and_then(serde_json::Value::as_str)
        .filter(|id| !id.is_empty())
        .expect("nsh.json needs a non-empty \"id\"");
    println!("cargo:rustc-env=BYOK_APP_ID={id}");
}
