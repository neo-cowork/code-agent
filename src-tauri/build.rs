fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/demo_window.m");
        println!("cargo:rerun-if-changed=src/demo_replay.m");
        println!("cargo:rustc-link-lib=framework=ApplicationServices");
        cc::Build::new()
            .file("src/demo_window.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("demo_window");
    }
    tauri_build::build()
}
