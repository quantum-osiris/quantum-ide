#![cfg(all(feature = "native-llvm", feature = "stim-rs"))]

use serde_json::{json, Value};
use std::io::Write;
use std::process::{Command, Stdio};

fn submit(input: &Value) -> Value {
    let mut worker = Command::new(env!("CARGO_BIN_EXE_horus-native"))
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    worker
        .stdin
        .take()
        .unwrap()
        .write_all(&serde_json::to_vec(input).unwrap())
        .unwrap();
    let reply = worker.wait_with_output().unwrap();
    assert!(reply.status.success());
    assert!(reply.stderr.is_empty());
    serde_json::from_slice(&reply.stdout).unwrap()
}

fn request() -> Value {
    json!({"shots": 512, "seed":42, "ir":{
        "ok":true, "language":"openqasm", "numQubits":3,
        "sourceSha256":"a".repeat(64), "qasmSha256":"b".repeat(64),
        "diagnostics":[],
        "gates":[
            {"op":"h","qubits":[0],"params":[],"column":0,"line":1},
            {"op":"cx","qubits":[0,2],"params":[],"column":1,"line":2},
            {"op":"measure","qubits":[0],"flatClbit":0,"params":[],"column":2,"line":3},
            {"op":"measure","qubits":[2],"flatClbit":2,"params":[],"column":2,"line":4}
        ],
        "metrics":{"totalOps":4, "numQubits":3, "measurements":2, "resets":0, "hasMidCircuitMeasurement":false}
    }})
}

#[test]
fn verified_bell_bitcode_and_seeded_sampling() {
    let mut input = request();
    let out = submit(&input);
    assert!(out["bitcodeHex"].as_str().unwrap().starts_with("4243c0de"));
    assert!(out["llvmIr"]
        .as_str()
        .unwrap()
        .contains("call void @__quantum__qis__cnot__body"));
    assert_eq!(out["stim"], "H 0\nCX 0 2\nM 0\nM 2\n");
    assert_eq!(out["manifest"]["profile"], "QIR 2.0 base_profile");
    assert_eq!(
        out["counts"]["00"].as_u64().unwrap() + out["counts"]["11"].as_u64().unwrap(),
        512
    );
    assert_eq!(submit(&input), out);
    input["shots"] = json!(0);
    let compilation = submit(&input);
    assert!(compilation["counts"].is_null());
    assert_eq!(compilation["bitcodeHex"], out["bitcodeHex"]);
}

#[test]
fn sparse_results_are_compact_and_high_slot_first() {
    let mut input = request();
    input["shots"] = json!(4096);
    input["seed"] = json!(u32::MAX);
    input["ir"]["gates"][0]["op"] = json!("x");
    input["ir"]["gates"][1]["op"] = json!("cz");
    assert_eq!(submit(&input)["counts"], json!({"01":4096}));
    input["ir"]["gates"][2]["flatClbit"] = json!(2);
    input["ir"]["gates"][3]["flatClbit"] = json!(0);
    assert_eq!(submit(&input)["counts"], json!({"10":4096}));
}

#[test]
fn unsupported_sampling_never_manufactures_counts() {
    let mut input = request();
    input["ir"]["gates"][0]["op"] = json!("t");
    let out = submit(&input);
    assert_eq!(out["manifest"]["stim"]["status"], "skipped");
    assert!(out["counts"].is_null() && out["stim"].is_null());
    assert!(out["bitcodeHex"].is_string());

    let mut input = request();
    input["ir"]["gates"].as_array_mut().unwrap().truncate(2);
    input["ir"]["metrics"]["totalOps"] = json!(2);
    input["ir"]["metrics"]["measurements"] = json!(0);
    let out = submit(&input);
    assert_eq!(out["stim"], "H 0\nCX 0 2\n");
    assert!(out["counts"].is_null());
    assert!(out["bitcodeHex"].is_string());
}

#[test]
fn invalid_input_has_only_an_error_and_never_echoes_source() {
    for (path, bad) in [
        ("/shots", json!(4097)),
        ("/shots", json!(-1)),
        ("/seed", json!(4294967296u64)),
        ("/ir/gates/0/op", json!("private user input")),
        ("/ir/metrics/resets", json!(1)),
    ] {
        let mut input = request();
        *input.pointer_mut(path).unwrap() = bad;
        let out = submit(&input);
        assert_eq!(out.as_object().unwrap().len(), 1);
        assert!(!out["error"]
            .as_str()
            .unwrap()
            .contains("private user input"));
    }
    let mut input = request();
    input["llvmIr"] = json!("private user input");
    assert_eq!(submit(&input), json!({"error":"Invalid compiler request"}));
}
