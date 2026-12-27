//! HORUS QIR lowering. DNA-Lang expansion, angle resolution and register
//! mapping belong to the Workbench compiler. Only its typed gate IR crosses here.
mod adaptive;
pub use adaptive::lower_adaptive_json;

use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompileResult {
    ok: bool,
    language: String,
    num_qubits: usize,
    source_sha256: String,
    qasm_sha256: String,
    gates: Vec<Gate>,
    metrics: Metrics,
    diagnostics: Vec<Diagnostic>,
    schedule: Option<Value>,
    #[serde(default)]
    has_classical_feed_forward: bool,
}

#[derive(Deserialize)]
struct Diagnostic {
    severity: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Metrics {
    num_qubits: usize,
    total_ops: usize,
    measurements: usize,
    has_mid_circuit_measurement: bool,
    resets: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Gate {
    op: String,
    qubits: Vec<usize>,
    params: Vec<f64>,
    clbit: Option<String>,
    flat_clbit: Option<usize>,
    extra_flat_clbits: Option<Vec<usize>>,
    condition: Option<adaptive::Condition>,
    #[serde(rename = "column")]
    _column: usize,
    line: usize,
}

pub struct Artifact {
    pub llvm_ir: String,
    pub stim: Option<String>,
    pub manifest: Value,
}

fn handle(index: usize) -> String {
    if index == 0 {
        "null".into()
    } else {
        format!("inttoptr (i64 {index} to ptr)")
    }
}

#[derive(Default)]
struct Emitter {
    declarations: BTreeSet<String>,
    body: String,
    measurements: String,
    labels: String,
    outputs: String,
    results: Vec<Value>,
    stim: String,
    skip: Option<String>,
}

impl Emitter {
    // LLVM's hexadecimal double literal preserves every bit, including -0.
    fn instruction(&mut self, symbol: &str, wires: &[usize], angle: Option<f64>) {
        let mut parameters = Vec::new();
        let mut args = Vec::new();
        if let Some(a) = angle {
            parameters.push("double");
            args.push(format!("double 0x{:016X}", a.to_bits()));
        }
        for &q in wires {
            parameters.push("ptr");
            args.push(format!("ptr {}", handle(q)));
        }
        self.declarations.insert(format!(
            "declare void @__quantum__qis__{symbol}({})",
            parameters.join(", ")
        ));
        self.body.push_str(&format!(
            "  call void @__quantum__qis__{symbol}({})\n",
            args.join(", ")
        ));
    }

    fn measure(&mut self, g: &Gate) {
        let q = g.qubits[0];
        let index = self.results.len();
        self.results.push(json!({
            "index": index, "qubit": q, "flatClbit": g.flat_clbit.unwrap_or(q), "clbit": g.clbit
        }));
        let result = handle(index);
        self.measurements.push_str(&format!(
            "  call void @__quantum__qis__mz__body(ptr {}, ptr writeonly {result})\n",
            handle(q)
        ));
        // Never interpolate untrusted register names, source text or program names into LLVM.
        let label = format!("r{index}");
        self.labels.push_str(&format!(
            "@{label} = internal constant [{} x i8] c\"{label}\\00\"\n",
            label.len() + 1
        ));
        self.outputs.push_str(&format!(
            "  call void @__quantum__rt__result_record_output(ptr {result}, ptr @{label})\n"
        ));
    }

    fn lower_gate(&mut self, g: &Gate) -> Result<(), String> {
        let wires = &g.qubits;
        let (arity, angles, symbol, stim) = match g.op.as_str() {
            "h" => (1, 0, "h__body", "H"),
            "x" => (1, 0, "x__body", "X"),
            "y" => (1, 0, "y__body", "Y"),
            "z" => (1, 0, "z__body", "Z"),
            "s" => (1, 0, "s__body", "S"),
            "sdg" => (1, 0, "s__adj", "S_DAG"),
            "t" => (1, 0, "t__body", ""),
            "tdg" => (1, 0, "t__adj", ""),
            "sx" => (1, 0, "", "SQRT_X"),
            "rx" => (1, 1, "rx__body", ""),
            "ry" => (1, 1, "ry__body", ""),
            "rz" => (1, 1, "rz__body", ""),
            "cx" => (2, 0, "cnot__body", "CX"),
            "cz" => (2, 0, "cz__body", "CZ"),
            "swap" => (2, 0, "swap__body", "SWAP"),
            "rzz" => (2, 1, "", ""),
            "ccx" => (3, 0, "ccx__body", ""),
            "measure" => (1, 0, "", "M"),
            _ => return Err(format!("line {}: unsupported QIR gate", g.line)),
        };
        if wires.len() != arity
            || g.params.len() != angles
            || !g.params.iter().all(|x| x.is_finite())
        {
            return Err(format!(
                "line {}: invalid wire or angle count/value",
                g.line
            ));
        }
        match g.op.as_str() {
            "measure" => self.measure(g),
            "sx" => {
                for gate in ["h__body", "s__body", "h__body"] {
                    self.instruction(gate, wires, None)
                }
            }
            "rzz" => {
                self.instruction("cnot__body", wires, None);
                self.instruction("rz__body", &wires[1..], Some(g.params[0]));
                self.instruction("cnot__body", wires, None);
            }
            _ => self.instruction(symbol, wires, g.params.first().copied()),
        }
        if stim.is_empty() {
            self.skip.get_or_insert_with(|| {
                format!(
                    "{} on line {} is outside the exact Stim subset",
                    g.op, g.line
                )
            });
        } else {
            self.stim.push_str(stim);
            for q in wires {
                self.stim.push_str(&format!(" {q}"));
            }
            self.stim.push('\n');
        }
        Ok(())
    }

    fn module(&self, qubits: usize) -> String {
        let declarations = self
            .declarations
            .iter()
            .cloned()
            .collect::<Vec<_>>()
            .join("\n");
        format!(
            include_str!("base.ll.in"),
            labels = self.labels,
            body = self.body,
            measurements = self.measurements,
            outputs = self.outputs,
            declarations = declarations,
            qubits = qubits,
            results = self.results.len()
        )
    }
}

pub const MAX_BYTES: usize = 4 * 1024 * 1024;

fn validated_input(input: &[u8]) -> Result<CompileResult, String> {
    if input.len() > MAX_BYTES {
        return Err("input exceeds 4 MiB".into());
    }
    let c: CompileResult = serde_json::from_slice(input).map_err(|_| "malformed CompileResult")?;
    let hashes = [&c.source_sha256, &c.qasm_sha256];
    if !c.ok
        || c.diagnostics.iter().any(|d| d.severity != "warning")
        || !matches!(c.language.as_str(), "dna-lang" | "openqasm")
        || hashes
            .iter()
            .any(|h| h.len() != 64 || !h.bytes().all(|b| b.is_ascii_hexdigit()))
        || !(1..=256).contains(&c.num_qubits)
        || !(1..=8192).contains(&c.gates.len())
        || c.metrics.num_qubits != c.num_qubits
        || c.metrics.total_ops != c.gates.len()
    {
        return Err("invalid, oversized or unsuccessful compilation".into());
    }
    for g in &c.gates {
        if g.qubits.is_empty()
            || g.qubits.len() > 3
            || g.qubits
                .iter()
                .enumerate()
                .any(|(i, &q)| q >= c.num_qubits || g.qubits[..i].contains(&q))
        {
            return Err(format!("line {}: invalid qubit", g.line));
        }
    }
    Ok(c)
}

/// Validate both the frontend verdict and every operation. Never reorder
/// measurements, erase a control, or emit a partial Clifford approximation.
pub fn lower_json(input: &[u8]) -> Result<Artifact, String> {
    let c = validated_input(input)?;
    if c.schedule.is_some()
        || c.has_classical_feed_forward
        || c.metrics.has_mid_circuit_measurement
        || c.metrics.resets != 0
    {
        return Err(
            "scheduled, reset and adaptive circuits require a different QIR profile".into(),
        );
    }
    let mut out = Emitter::default();
    let (mut measured, mut slots, mut labels) = (HashSet::new(), HashSet::new(), HashSet::new());
    for g in &c.gates {
        if g.condition.is_some() || g.extra_flat_clbits.is_some() {
            return Err(format!(
                "line {}: dynamic operation or invalid qubit",
                g.line
            ));
        }
        if g.op == "measure" {
            let q = *g.qubits.first().ok_or("missing measurement wire")?;
            // Match compileSource's canonical QASM fallback when flatClbit
            // was omitted. Distinct wires must still have distinct outputs.
            let slot = g.flat_clbit.unwrap_or(q);
            if !measured.insert(q)
                || slot >= c.num_qubits
                || !slots.insert(slot)
                || g.clbit.as_ref().is_some_and(|name| !labels.insert(name))
            {
                return Err(format!(
                    "line {}: duplicate measurement or invalid output",
                    g.line
                ));
            }
        } else if !measured.is_empty() || g.flat_clbit.is_some() || g.clbit.is_some() {
            return Err(format!(
                "line {}: expected only terminal measurements",
                g.line
            ));
        }
        out.lower_gate(g)?;
    }
    if out.results.len() != c.metrics.measurements {
        return Err("measurement count mismatch".into());
    }
    let manifest = json!({
        "tier":"[DRY-RUN]", "profile":"QIR 2.0 base_profile", "qubits":c.num_qubits,
        "sourceSha256":c.source_sha256,"qasmSha256":c.qasm_sha256,"language":c.language,
        "operations":c.gates.len(),"results":out.results,
        "stim": match &out.skip {
            None => json!({"status":"emitted","file":"circuit.stim"}),
            Some(reason) => json!({"status":"skipped","reason":reason})
        }
    });
    Ok(Artifact {
        llvm_ir: out.module(c.num_qubits),
        stim: out.skip.is_none().then_some(out.stim),
        manifest,
    })
}

#[cfg(feature = "stim-rs")]
pub fn sample_stim(text: &str) -> Result<Vec<Vec<bool>>, stim_rs::StimError> {
    use stim_rs::{Circuit, Sampler, SamplerOptions};
    let circuit = Circuit::from_text(text)?;
    let mut sampler = Sampler::new(
        &circuit,
        SamplerOptions {
            seed: Some(42),
            ..SamplerOptions::default()
        },
    )?;
    sampler.sample(128)
}
