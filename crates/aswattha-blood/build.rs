use std::path::PathBuf;

fn main() {
    println!("cargo:rustc-check-cfg=cfg(has_blood_wasm)");
    let wasm = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap())
        .join("artifacts")
        .join("aswattha_blood.wasm");
    println!("cargo:rerun-if-changed={}", wasm.display());
    if wasm.exists() {
        println!("cargo:rustc-cfg=has_blood_wasm");
    }
}
