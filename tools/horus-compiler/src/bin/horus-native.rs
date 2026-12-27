//! One bounded request per process. No filesystem, shell, network or JIT.
#[path = "horus-native/distance.rs"]
mod distance;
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
    noise: Option<String>,
    #[serde(default)]
    replay: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Family {
    distance: String,
    shots: usize,
    seed: u32,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Task {
    Circuit(Request),
    Family(Family),
    Refinement(distance::Refinement),
}

// Accept only our own one-instruction-per-gate lowering. The Workbench
// samples independent single-wire Paulis, not a correlated two-wire channel.
fn noisy_stim(ideal: &str, preset: &str) -> Result<String, String> {
    let (p1, half_p2, pm) = match preset {
        "heron" => ("0.001", "0.003", "0.012"),
        "qccd" => ("0.0003", "0.00075", "0.003"),
        _ => return Err("Unknown Stim noise model".into()),
    };
    let mut out = String::new();
    for line in ideal.lines() {
        let (gate, targets) = line.split_once(' ').ok_or("Invalid Stim instruction")?;
        if gate == "M" {
            writeln!(out, "M({pm}) {targets}").unwrap();
        } else {
            let rate = match gate {
                "CX" | "CZ" | "SWAP" => half_p2,
                "H" | "X" | "Y" | "Z" | "S" | "S_DAG" | "SQRT_X" => p1,
                _ => return Err("Unsupported noisy Stim instruction".into()),
            };
            writeln!(out, "{line}\nDEPOLARIZE1({rate}) {targets}").unwrap();
        }
    }
    Ok(out)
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
    let task: Task = serde_json::from_slice(input).map_err(|_| "Invalid compiler request")?;
    let req = match task {
        Task::Circuit(req) => req,
        Task::Refinement(batch) => return batch.run(),
        Task::Family(family) => {
            if !(1..=4096).contains(&family.shots) {
                return Err("Invalid distance sweep shots".into());
            }
            return distance::run(family.shots, family.seed, &family.distance);
        }
    };
    if req.replay && req.noise.is_none() {
        return Err("Replay requires a noisy Stim circuit".into());
    }
    if req.shots > 4096 {
        return Err("Maximum 4096 shots".into());
    }
    let ir = serde_json::to_vec(&req.ir).map_err(|_| "Invalid IR")?;
    let mut artifact = if req.adaptive {
        if req.shots != 0 {
            return Err("Adaptive QIR export requires zero native shots".into());
        }
        lower_adaptive_json(&ir)?
    } else {
        lower_json(&ir)?
    };
    if let Some(preset) = &req.noise {
        if req.shots == 0
            || artifact.manifest["results"]
                .as_array()
                .is_none_or(Vec::is_empty)
        {
            return Err("Noisy Stim requires shots and measurements".into());
        }
        let ideal = artifact
            .stim
            .as_deref()
            .ok_or("Circuit is outside the Stim subset")?;
        artifact.stim = Some(noisy_stim(ideal, preset)?);
        artifact.manifest["stim"]["noise"] = json!(preset);
    }
    let bytes = llvm::assemble(&artifact)?;
    let mut hex = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        write!(&mut hex, "{byte:02x}").unwrap();
    }
    let counts = simulate(&artifact, req.shots, req.seed)?;
    if req.replay && simulate(&artifact, req.shots, req.seed)? != counts {
        return Err("Noisy Stim replay mismatch".into());
    }
    Ok(json!({
        "replayed": req.replay,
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
