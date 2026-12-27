use horus_compiler::lower_json;
use serde_json::{json, Value};

fn ghz(width: usize) -> Value {
    let mut gates = vec![json!({"op":"h","qubits":[0],"params":[],"column":0,"line":1})];
    for q in 1..width {
        gates.push(json!({"op":"cx","qubits":[0,q],"params":[],"column":q,"line":2}));
    }
    for q in 0..width {
        gates.push(json!({"op":"measure","qubits":[q],"params":[],"column":width,"line":3, "flatClbit":width-q-1}));
    }
    json!({
        "ok":true, "language":"dna-lang", "numQubits":width, "gates":gates,
        "metrics":{"totalOps":width*2, "numQubits":width, "measurements":width, "resets":0,"hasMidCircuitMeasurement":false},
        "diagnostics":[], "sourceSha256":"0".repeat(64), "qasmSha256":"1".repeat(64)
    })
}

#[test]
fn bell_and_ghz18_keep_the_result_map() {
    for n in [2, 18] {
        let out = lower_json(&serde_json::to_vec(&ghz(n)).unwrap()).unwrap();
        assert_eq!(out.manifest["results"][0]["flatClbit"], n - 1);
        assert_eq!(
            out.llvm_ir
                .matches("call void @__quantum__qis__cnot__body")
                .count(),
            n - 1
        );
        let text = out.stim.unwrap();
        assert_eq!(text.lines().count(), 2 * n);
        #[cfg(feature = "stim-rs")]
        {
            let samples = horus_compiler::sample_stim(&text).unwrap();
            assert_eq!(samples.len(), 128);
            assert!(samples
                .iter()
                .all(|s| s.len() == n && s.iter().all(|&bit| bit == s[0])));
            assert!(samples.contains(&vec![false; n]));
            assert!(samples.contains(&vec![true; n]));
        }
    }
}

#[test]
fn malformed_and_adaptive_input_never_yields_a_partial_artifact() {
    for (pointer, invalid) in [
        ("/ok", json!(false)),
        ("/schedule", json!({})),
        ("/hasClassicalFeedForward", json!(true)),
        ("/metrics/measurements", json!(3)),
        ("/metrics/hasMidCircuitMeasurement", json!(true)),
        ("/gates/1/qubits", json!([1, 1])),
        ("/gates/1/qubits", json!([2, 1])),
        ("/gates/1/params", json!([0.0])),
        ("/gates/0/op", json!("reset")),
        ("/gates/0/op", json!("custom")),
        ("/gates/0/op", json!("rx")),
        ("/gates/3/flatClbit", json!(1)),
        ("/gates/3/qubits", json!([0])),
    ] {
        let mut input = ghz(2);
        if let Some(key) = pointer.strip_prefix('/').filter(|p| !p.contains('/')) {
            input[key] = invalid;
        } else {
            *input.pointer_mut(pointer).unwrap() = invalid;
        }
        assert!(
            lower_json(input.to_string().as_bytes()).is_err(),
            "{pointer}"
        );
    }
    for invalid in ["condition", "extraFlatClbits", "newGateSemantics"] {
        let mut input = ghz(2);
        input["gates"][1][invalid] = json!([]);
        assert!(lower_json(input.to_string().as_bytes()).is_err());
    }
    let mut input = ghz(2);
    input["gates"].as_array_mut().unwrap().swap(1, 2);
    assert!(lower_json(input.to_string().as_bytes()).is_err());
}

#[test]
fn rotations_use_exact_double_bits_and_never_reach_stim() {
    let mut input = ghz(2);
    input["gates"][0]["op"] = json!("ry");
    input["gates"][0]["params"] = json!([std::f64::consts::PI]);
    let out = lower_json(input.to_string().as_bytes()).unwrap();
    assert!(out
        .llvm_ir
        .contains("ry__body(double 0x400921FB54442D18, ptr null)"));
    assert!(out.stim.is_none());
    assert_eq!(out.manifest["stim"]["status"], "skipped");
}

#[test]
fn real_frontend_llvm_and_stim_round_trip() {
    let status = std::process::Command::new("python3")
        .args([
            "-I",
            "tests/roundtrip.py",
            env!("CARGO_BIN_EXE_horus-compiler"),
        ])
        .status()
        .unwrap();
    assert!(status.success());
}
