fn main() {
    let mut attributes = tauri_build::Attributes::new();

    // On Windows, tauri-build embeds the app manifest (Common Controls v6) into
    // the app binary only, so `cargo test` binaries that link Tauri fail to start
    // with STATUS_ENTRYPOINT_NOT_FOUND. Embed the same manifest via linker args
    // instead, which apply to every target, tests included.
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_env = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    if target_os == "windows" && target_env == "msvc" {
        attributes = attributes.windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest());
        let manifest =
            std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("windows-app-manifest.xml");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    }

    if std::env::var_os("CARGO_FEATURE_STANDALONE").is_some() {
        embed_cli(&target_os);
    }

    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}

/// The Standalone build carries the `httpdesk` CLI in its program file (src/cli.rs).
/// Writes `$OUT_DIR/embedded_cli.rs`, the expression `cli::EMBEDDED` is: the program at
/// `HTTPDESK_EMBED_CLI` (relative to src-tauri/), which must then exist (the release
/// workflow sets it), else the one `scripts/build-cli.mjs --bundle` put in
/// `src-tauri/cli/`, else none (with a warning), so a Standalone `cargo test` or
/// `clippy` needn't build the CLI first.
fn embed_cli(target_os: &str) {
    println!("cargo:rerun-if-env-changed=HTTPDESK_EMBED_CLI");
    let required = std::env::var_os("HTTPDESK_EMBED_CLI").map(std::path::PathBuf::from);
    let program = if target_os == "windows" { "httpdesk.exe" } else { "httpdesk" };
    let folder = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("cli");
    let path = required.clone().unwrap_or_else(|| folder.join(program));
    // Watching a path that doesn't exist reruns this on every build, so the (git-ignored)
    // folder is made if it's missing and watched: a program built into it later is seen.
    if required.is_some() {
        println!("cargo:rerun-if-changed={}", path.display());
    } else if std::fs::create_dir_all(&folder).is_ok() {
        println!("cargo:rerun-if-changed={}", folder.display());
    }

    let expression = if path.is_file() {
        // include_bytes! reads a relative path from OUT_DIR; the build script runs in src-tauri/.
        let path = std::path::absolute(&path).unwrap_or(path);
        format!("Some(include_bytes!({:?}) as &[u8])", path.to_str().expect("the CLI's path is not UTF-8"))
    } else if required.is_some() {
        panic!("HTTPDESK_EMBED_CLI is {}, which is not a file: build the CLI first", path.display());
    } else {
        println!(
            "cargo:warning=This Standalone build carries no httpdesk CLI: {} doesn't exist \
             (`node scripts/build-cli.mjs --bundle` builds it)",
            path.display()
        );
        "None".to_owned()
    };
    let out = std::path::Path::new(&std::env::var("OUT_DIR").unwrap()).join("embedded_cli.rs");
    std::fs::write(out, expression).unwrap();
}
