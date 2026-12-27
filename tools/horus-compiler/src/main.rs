use horus_compiler::{lower_json, Artifact, MAX_BYTES};
use std::error::Error;
use std::fs::{DirBuilder, OpenOptions};
use std::io::{self, Read, Write};
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::PathBuf;
use std::process::{Command, ExitCode, Stdio};

// Compiler data crosses stdin only. The embedded verifier never JITs bitcode.
fn assemble(artifact: &Artifact) -> Result<Vec<u8>, Box<dyn Error>> {
    let mut child = Command::new("python3")
        .args(["-I", "-c", include_str!("verify.py")])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let request = serde_json::json!({
        "ir":artifact.llvm_ir, "manifest":artifact.manifest, "stim":artifact.stim,
    });
    let mut input = child.stdin.take().ok_or("verifier has no stdin")?;
    let written = input.write_all(&serde_json::to_vec(&request)?);
    drop(input);
    let output = child.wait_with_output()?;
    written?;
    if !output.status.success() || !output.stdout.starts_with(b"BC\xc0\xde") {
        return Err("PyQIR bitcode or Stim validation failed".into());
    }
    Ok(output.stdout)
}

fn run() -> Result<(), Box<dyn Error>> {
    let mut args = std::env::args_os().skip(1);
    let dir = PathBuf::from(
        args.next()
            .filter(|_| args.next().is_none())
            .ok_or("usage: horus-compiler NEW_DIRECTORY < CompileResult.json")?,
    );
    let mut bytes = Vec::new();
    io::stdin()
        .take((MAX_BYTES + 1) as u64)
        .read_to_end(&mut bytes)?;
    let artifact = lower_json(&bytes)?;
    let bc = assemble(&artifact)?;
    #[cfg(feature = "stim-rs")]
    if let Some(text) = &artifact.stim {
        let shots = horus_compiler::sample_stim(text)?;
        let width = artifact.manifest["results"]
            .as_array()
            .ok_or("missing result map")?
            .len();
        if shots.len() != 128 || shots.iter().any(|row| row.len() != width) {
            return Err("stim-rs sample dimensions do not match result slots".into());
        }
        eprintln!("[SIM] stim-rs validated 128 shots of {width} results");
    }
    let manifest = serde_json::to_vec_pretty(&artifact.manifest)?;
    let mut directory = DirBuilder::new();
    let mut file = OpenOptions::new();
    file.write(true).create_new(true);
    #[cfg(unix)]
    {
        directory.mode(0o700);
        file.mode(0o600);
    }
    directory.create(&dir)?;
    let write = |name: &str, data: &[u8]| file.open(dir.join(name))?.write_all(data);
    write("circuit.ll", artifact.llvm_ir.as_bytes())?;
    write("circuit.bc", &bc)?;
    if let Some(text) = &artifact.stim {
        write("circuit.stim", text.as_bytes())?;
    } else {
        eprintln!("Stim skipped: {}", artifact.manifest["stim"]["reason"]);
    }
    write("manifest.json", &manifest)?;
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("horus-compiler: {error}");
            ExitCode::FAILURE
        }
    }
}
