//! Reads `name` and the trailing `id` segment from `nsh-app/nsh.json` at build time
//! so `byok-shell` and its tests use the configured product name and product id.

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=../../nsh-app/nsh.json");

    let app: serde_json::Value = serde_json::from_str(include_str!("../../nsh-app/nsh.json"))
        .unwrap_or_else(|err| panic!("invalid nsh.json: {err}"));

    let name = app
        .get("name")
        .and_then(serde_json::Value::as_str)
        .filter(|value| {
            !value.is_empty()
                && value.trim() == *value
                && !value
                    .chars()
                    .any(|ch| matches!(ch, '\r' | '\n' | '\0' | '/' | '\\'))
        })
        .expect("nsh.json needs a non-empty single-line \"name\"");

    let id = app
        .get("id")
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.is_empty())
        .expect("nsh.json needs a non-empty \"id\"");

    let product_id = id
        .rsplit_once('.')
        .filter(|(prefix, tail)| {
            !prefix.is_empty()
                && !tail.is_empty()
                && tail
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        })
        .map(|(_, tail)| tail)
        .expect("nsh.json \"id\" must be a reverse-DNS id ending in a portable productId segment");

    println!("cargo:rustc-env=BYOK_PRODUCT_NAME={name}");
    println!("cargo:rustc-env=BYOK_PRODUCT_ID={product_id}");
}
