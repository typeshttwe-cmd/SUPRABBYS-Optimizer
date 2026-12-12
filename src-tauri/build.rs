fn main() {
    // Changing tweaks.json must rebuild the embedded database.
    println!("cargo:rerun-if-changed=data");
    tauri_build::build()
}
