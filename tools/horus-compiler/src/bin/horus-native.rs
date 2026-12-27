//! One bounded request per process. No filesystem, shell, network or JIT.
#[path = "horus-native/llvm.rs"]
mod llvm;

use horus_compiler::{lower_adaptive_json, lower_json, Artifact, MAX_BYTES};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fmt::Write;
use std::io::{self, Read};
use stim_rs::{Circuit, Sampler, SamplerOptions};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    ir: Value,
    shots: usize,
    seed: u32,
    #[serde(default)]
    adaptive: bool,
}

type Counts = BTreeMap<String, usize>;

fn simulate(artifact: &Artifact, shots: usize, seed: u32) -> Result<Option<Counts>, String> {
    let Some(text) = artifact.stim.as_ref() else {
        return Ok(None);
    };
    let results = artifact.manifest["results"]
        .as_array()
        .ok_or("Missing result map")?;
    let circuit = Circuit::from_text(text).map_err(|_| "Stim rejected the generated circuit")?;
    if circuit.count_measurements().ok() != Some(results.len()) {
        return Err("Stim measurement count disagrees with QIR".into());
    }
    if shots == 0 || results.is_empty() {
        return Ok(None);
    }

    // Stim returns measurement *instruction* order. Display only the measured
    // classical slots in descending order, including when slots are sparse.
    let mut order: Vec<_> = (0..results.len()).collect();
    order.sort_by_key(|&i| std::cmp::Reverse(results[i]["flatClbit"].as_u64()));
    let options = SamplerOptions {
        seed: Some(seed.into()),
        ..Default::default()
    };
    let rows = Sampler::new(&circuit, options)
        .and_then(|mut s| s.sample(shots))
        .map_err(|_| "Stim sampling failed")?;
    if rows.len() != shots || rows.iter().any(|r| r.len() != results.len()) {
        return Err("Invalid Stim sample dimensions".into());
    }

    let mut counts = Counts::new();
    for row in rows {
        let key = order
            .iter()
            .map(|&i| if row[i] { '1' } else { '0' })
            .collect();
        *counts.entry(key).or_default() += 1;
    }
    Ok(Some(counts))
}

fn compile(input: &[u8]) -> Result<Value, String> {
    if input.len() > MAX_BYTES {
        return Err("Request exceeds 4 MiB".into());
    }
    let req: Request = serde_json::from_slice(input).map_err(|_| "Invalid compiler request")?;
    if req.shots > 4096 {
        return Err("Maximum 4096 shots".into());
    }
    let ir = serde_json::to_vec(&req.ir).map_err(|_| "Invalid IR")?;
    let artifact = if req.adaptive {
        if req.shots != 0 {
            return Err("Adaptive QIR export requires zero native shots".into());
        }
        lower_adaptive_json(&ir)?
    } else {
        lower_json(&ir)?
    };
    let bytes = llvm::assemble(&artifact)?;
    let mut hex = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        write!(&mut hex, "{byte:02x}").unwrap();
    }
    let counts = simulate(&artifact, req.shots, req.seed)?;
    Ok(json!({
        "manifest": artifact.manifest,
        "llvmIr": artifact.llvm_ir,
        "bitcodeHex": hex,
        "stim": artifact.stim,
        "counts": counts,
    }))
}

fn main() {
    let mut input = Vec::new();
    let output = io::stdin()
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut input)
        .map_err(|_| "Unable to read request".to_owned())
        .and_then(|_| compile(&input))
        .unwrap_or_else(|error| json!({"error": error}));
    println!("{output}");
}

// Bookworm static libstdc++ can reference arc4random (glibc 2.36).
// Amazon Linux 2023 ships glibc 2.34. Its getentropy fills the whole word
// from the OS or fails. Keep this compatibility shim separate from Stim's seed.
#[unsafe(no_mangle)]
extern "C" fn __wrap_arc4random() -> u32 {
    unsafe extern "C" {
        fn getentropy(buf: *mut u8, length: usize) -> i32;
    }
    let mut bytes = [0u8; 4];
    // SAFETY: bytes is a live writable buffer of exactly the supplied length.
    if unsafe { getentropy(bytes.as_mut_ptr(), bytes.len()) } != 0 {
        std::process::abort();
    }
    u32::from_ne_bytes(bytes)
}
