use std::path::Path;
use std::process::Command;

/// Evaluate the same TypeScript config as the Host, including computed product IDs.
/// The reverse-DNS app ID belongs to the installer and need not share the store ID.
pub fn product_id(app: &Path) -> String {
    let output = Command::new("node")
        .current_dir(app)
        .args([
            "--input-type=module",
            "--eval",
            "import brand from './brand.config.ts'; process.stdout.write(JSON.stringify(brand.productId))",
        ])
        .output()
        .expect("Node is required to read brand.config.ts");
    assert!(
        output.status.success(),
        "cannot load brand.config.ts: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let id: String =
        serde_json::from_slice(&output.stdout).expect("brand.productId must be a string");
    assert!(
        !id.is_empty()
            && id.trim() == id
            && !id.ends_with('.')
            && !id.chars().any(|ch| ch.is_control()
                || matches!(ch, '/' | '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*')),
        "brand.productId must be a portable product ID"
    );
    id
}
