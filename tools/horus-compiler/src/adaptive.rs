//! QIR 2 Adaptive Profile with fixed handles and forward branches.
//! The Workbench unrolls loops before this pass. No user names or strings
//! enter LLVM. Conditions use the same flattened bit checks as the simulator.
use super::{handle, validated_input, Artifact, Emitter, Gate};
use serde::Deserialize;
use serde_json::json;
use std::collections::{BTreeMap, HashSet};
use std::fmt::Write;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Condition {
    checks: Vec<Check>,
    #[serde(rename = "expr")]
    _expr: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Check {
    reg: Option<String>,
    bit: usize,
    expected: u8,
}

// Every result handle is written exactly once. Copies alias the handle until
// a later measurement replaces one slot. The others retain the old outcome.
type LastWrite = BTreeMap<usize, usize>;

fn measure(out: &mut Emitter, latest: &mut LastWrite, step: usize, g: &Gate) -> Result<(), String> {
    if g.condition.is_some() || g.qubits.len() != 1 || !g.params.is_empty() {
        return Err(format!("line {}: unsupported adaptive measurement", g.line));
    }
    let q = g.qubits[0];
    let index = out.results.len();
    let mut slots = vec![g.flat_clbit.unwrap_or(q)];
    if let Some(extra) = &g.extra_flat_clbits {
        slots.extend_from_slice(extra);
    }
    let mut seen = HashSet::new();
    for &slot in &slots {
        if slot > 65535 || !seen.insert(slot) {
            return Err(format!("line {}: invalid result destination", g.line));
        }
        latest.insert(slot, index);
        if latest.len() > 256 {
            return Err("Adaptive QIR supports up to 256 measured slots".into());
        }
    }
    out.results
        .push(json!({"index": index, "step": step, "qubit": q, "slots": slots}));
    writeln!(
        out.body,
        "  call void @__quantum__qis__mz__body(ptr {}, ptr writeonly {})",
        handle(q),
        handle(index)
    )
    .unwrap();
    Ok(())
}

// Short-circuit a conjunction directly with i1 branches. Testing for zero
// swaps the successors. This needs neither integer arithmetic nor writable
// classical result storage, both optional capabilities of the profile.
fn guard(
    body: &mut String,
    latest: &LastWrite,
    step: usize,
    condition: &Condition,
) -> Result<(), String> {
    if condition.checks.is_empty() {
        return Err("Empty classical condition".into());
    }
    for (i, check) in condition.checks.iter().enumerate() {
        if check.reg.as_deref().is_some_and(|reg| reg != "c") || check.expected > 1 {
            return Err("Invalid flattened condition".into());
        }
        let index = *latest.get(&check.bit).ok_or("Read before measurement")?;
        let pass = format!("pass.{step}.{i}");
        let skip = format!("next.{step}");
        let (yes, no) = if check.expected == 1 {
            (&pass, &skip)
        } else {
            (&skip, &pass)
        };
        writeln!(
            body,
            "  %bit.{step}.{i} = call i1 @__quantum__rt__read_result(ptr readonly {})",
            handle(index)
        )
        .unwrap();
        writeln!(
            body,
            "  br i1 %bit.{step}.{i}, label %{yes}, label %{no}\n{pass}:"
        )
        .unwrap();
    }
    Ok(())
}

pub fn lower_adaptive_json(input: &[u8]) -> Result<Artifact, String> {
    let c = validated_input(input)?;
    if c.schedule.is_some() {
        return Err("Adaptive QIR does not support timing schedules".into());
    }
    let mut out = Emitter::default();
    let mut latest = LastWrite::new();
    let (mut resets, mut branches, mut checks) = (0, 0, 0);
    for (step, g) in c.gates.iter().enumerate() {
        if g.op == "measure" {
            measure(&mut out, &mut latest, step, g)?;
            continue;
        }
        if g.flat_clbit.is_some() || g.clbit.is_some() || g.extra_flat_clbits.is_some() {
            return Err(format!("line {}: unexpected classical destination", g.line));
        }
        if let Some(condition) = &g.condition {
            branches += 1;
            checks += condition.checks.len();
            if checks > 8192 {
                return Err("Too many adaptive condition checks".into());
            }
            guard(&mut out.body, &latest, step, condition)?;
        }
        if g.op == "reset" {
            if g.qubits.len() != 1 || !g.params.is_empty() {
                return Err(format!("line {}: invalid reset", g.line));
            }
            resets += 1;
            writeln!(
                out.body,
                "  call void @__quantum__qis__reset__body(ptr {})",
                handle(g.qubits[0])
            )
            .unwrap();
        } else {
            out.lower_gate(g)?;
        }
        if g.condition.is_some() {
            writeln!(out.body, "  br label %next.{step}\nnext.{step}:").unwrap();
        }
    }
    if out.results.len() != c.metrics.measurements
        || resets != c.metrics.resets
        || c.has_classical_feed_forward != (branches > 0)
    {
        return Err("Inconsistent measurement, reset or condition metadata".into());
    }

    // The number of final outputs need not match the number of measurements.
    // Match the simulator's descending flat-slot order, including copied bits.
    let mut outputs = Vec::new();
    for (&slot, &index) in latest.iter().rev() {
        let name = format!("c{slot}");
        writeln!(
            out.labels,
            "@{name} = internal constant [{} x i8] c\"{name}\\00\"",
            name.len() + 1
        )
        .unwrap();
        writeln!(
            out.outputs,
            "  call void @__quantum__rt__result_record_output(ptr {}, ptr @{name})",
            handle(index)
        )
        .unwrap();
        outputs.push(json!({"flatClbit": slot,"index": index}));
    }
    let llvm_ir = format!(
        include_str!("adaptive.ll.in"),
        labels = out.labels,
        body = out.body,
        outputs = out.outputs,
        width = outputs.len(),
        declarations = out.declarations.into_iter().collect::<Vec<_>>().join("\n"),
        qubits = c.num_qubits,
        results = out.results.len()
    );
    if llvm_ir.len() > 2 * 1024 * 1024 {
        return Err("Adaptive QIR exceeds the export limit".into());
    }
    let manifest = json!({
        "tier":"[DRY-RUN]", "profile":"QIR 2.0 adaptive_profile", "qubits":c.num_qubits,
        "sourceSha256":c.source_sha256,"qasmSha256":c.qasm_sha256,"language":c.language,
        "operations":c.gates.len(),"results":out.results, "outputs":outputs,
        "branches":branches, "resets":resets,
        "stim":{"status":"skipped", "reason":"Adaptive QIR export only"}
    });
    Ok(Artifact {
        llvm_ir,
        manifest,
        stim: None,
    })
}
