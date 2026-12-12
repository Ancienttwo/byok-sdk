#[path = "src/brand.rs"]
mod brand;

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=src/brand.rs");
    println!("cargo:rerun-if-changed=../../brand.config.ts");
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

    assert!(
        id.rsplit_once('.').is_some_and(|(prefix, tail)| {
            !prefix.is_empty()
                && !tail.is_empty()
                && tail
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        }),
        "nsh.json needs a reverse-DNS app id"
    );
    let product_id = brand::product_id(std::path::Path::new("../.."));

    println!("cargo:rustc-env=BYOK_PRODUCT_NAME={name}");
    println!("cargo:rustc-env=BYOK_PRODUCT_ID={product_id}");
}
