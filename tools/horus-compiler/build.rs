// The offline CLI still uses PyQIR. Only the hosted worker links LLVM.
use std::{env, fs, path::PathBuf, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-env-changed=LLVM_CONFIG");
    if env::var_os("CARGO_FEATURE_NATIVE_LLVM").is_none()
        || env::var_os("CARGO_FEATURE_STIM_RS").is_none()
    {
        return;
    }
    let query = |args: &[&str]| {
        let tool = env::var_os("LLVM_CONFIG").unwrap_or_else(|| "llvm-config-19".into());
        let out = Command::new(tool)
            .args(args)
            .output()
            .expect("install llvm-19-dev");
        assert!(out.status.success(), "llvm-config {args:?} failed");
        String::from_utf8(out.stdout).unwrap().trim().to_owned()
    };
    assert!(query(&["--version"]).starts_with("19."), "LLVM 19 required");
    println!("cargo:rustc-link-search=native={}", query(&["--libdir"]));
    // stim-rs and cxx request -lstdc++ before any per-bin linker flags.
    // Redirect those lookups to the build host's static archive so the
    // deployed worker does not require matching GLIBCXX runtime symbols.
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    fs::write(out.join("libstdc++.so"), "INPUT(-l:libstdc++.a)\n").unwrap();
    println!("cargo:rustc-link-search=native={}", out.display());
    let arg = |flag: &str| println!("cargo:rustc-link-arg-bin=horus-native={flag}");
    arg("-Wl,--wrap=arc4random");
    arg("-Wl,--start-group,-Bstatic");
    for flag in query(&[
        "--link-static",
        "--libs",
        "irreader",
        "bitwriter",
        "bitreader",
        "core",
    ])
    .split_whitespace()
    {
        assert!(flag.starts_with("-lLLVM"));
        arg(flag);
    }
    for flag in [
        "-lz",
        "-lzstd",
        "-lstdc++",
        "-Wl,-Bdynamic,--end-group",
        "-lm",
        "-ldl",
    ] {
        arg(flag);
    }
}
