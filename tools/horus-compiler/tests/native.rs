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

fn adaptive() -> Value {
    let mut input = request();
    input["adaptive"] = json!(true);
    input["shots"] = json!(0);
    let ir = &mut input["ir"];
    ir["hasClassicalFeedForward"] = json!(true);
    ir["metrics"] = json!({"totalOps":7,"numQubits":3,"measurements":3,"resets":1,"hasMidCircuitMeasurement":true});
    ir["gates"] = json!([
        {"op":"h","qubits":[0],"params":[],"column":0,"line":1},
        {"op":"measure","qubits":[0],"flatClbit":8,"extraFlatClbits":[15],"params":[],"column":1,"line":2},
        {"op":"reset","qubits":[0],"params":[],"column":2,"line":3},
        {"op":"measure","qubits":[0],"flatClbit":8,"params":[],"column":3,"line":4},
        {"op":"x","qubits":[2],"params":[],"column":4,"line":5,
         "condition":{"checks":[{"bit":15,"expected":1},{"bit":8,"expected":0}]}},
        {"op":"z","qubits":[1],"params":[],"column":5,"line":6,
         "condition":{"checks":[{"bit":8,"expected":1}]}},
        {"op":"measure","qubits":[2],"flatClbit":0,"params":[],"column":6,"line":7}
    ]);
    input
}

#[test]
fn adaptive_forward_branches_keep_the_original_and_reused_result_distinct() {
    let input = adaptive();
    let out = submit(&input);
    assert_eq!(submit(&input), out);
    let m = &out["manifest"];
    assert_eq!(m["profile"], "QIR 2.0 adaptive_profile");
    assert_eq!(m["branches"], 2);
    assert_eq!(m["resets"], 1);
    assert_eq!(
        m["results"][0],
        json!({"index":0,"step":1,"qubit":0,"slots":[8,15]})
    );
    assert_eq!(
        m["outputs"],
        json!([
            {"flatClbit":15,"index":0},{"flatClbit":8,"index":1},{"flatClbit":0,"index":2}
        ])
    );
    assert!(out["stim"].is_null() && out["counts"].is_null());
    assert!(out["bitcodeHex"].as_str().unwrap().starts_with("4243c0de"));
    let mut text = out["llvmIr"].as_str().unwrap();
    for fragment in [
        "call void @__quantum__qis__mz__body(ptr null, ptr writeonly null)",
        "call void @__quantum__qis__reset__body(ptr null)",
        "call void @__quantum__qis__mz__body(ptr null, ptr writeonly inttoptr (i64 1 to ptr))",
        "call i1 @__quantum__rt__read_result(ptr readonly null)",
        "br i1 %bit.4.0, label %pass.4.0, label %next.4",
        "call i1 @__quantum__rt__read_result(ptr readonly inttoptr (i64 1 to ptr))",
        "br i1 %bit.4.1, label %next.4, label %pass.4.1",
        "pass.4.1:\n  call void @__quantum__qis__x__body",
        "next.4:\n  %bit.5.0 = call i1 @__quantum__rt__read_result",
        "call void @__quantum__rt__result_record_output(ptr null, ptr @c15)",
        "call void @__quantum__rt__result_record_output(ptr inttoptr (i64 1 to ptr), ptr @c8)",
        "call void @__quantum__rt__result_record_output(ptr inttoptr (i64 2 to ptr), ptr @c0)",
    ] {
        text = text
            .split_once(fragment)
            .unwrap_or_else(|| panic!("Expected {fragment}"))
            .1;
    }
}

#[test]
fn adaptive_aliases_do_not_allocate_extra_handles_or_expose_source_labels() {
    let mut input = adaptive();
    input["ir"]["gates"][1]["extraFlatClbits"] = json!([15, 19, 21]);
    input["ir"]["gates"][2]["condition"] = json!({"checks":[{"bit":15,"expected":1}]});
    input["ir"]["gates"][1]["clbit"] = json!("private user input");
    let out = submit(&input);
    assert!(!out.to_string().contains("private user input"));
    let text = out["llvmIr"].as_str().unwrap();
    assert!(text.contains("\"required_num_results\"=\"3\""));
    assert!(text.contains("tuple_record_output(i64 5, ptr @tuple)"));
    assert!(text.contains("pass.2.0:\n  call void @__quantum__qis__reset__body"));
    assert_eq!(
        text.matches("call void @__quantum__rt__result_record_output(ptr null,")
            .count(),
        3
    );
}

#[test]
fn adaptive_rejects_ambiguous_or_unrepresentable_inputs_without_partial_files() {
    for (path, bad) in [
        ("/adaptive", json!(false)),
        ("/shots", json!(1)),
        ("/ir/metrics/resets", json!(0)),
        ("/ir/hasClassicalFeedForward", json!(false)),
        ("/ir/gates/1/extraFlatClbits", json!([8])),
        ("/ir/gates/1/flatClbit", json!(65536)),
        ("/ir/gates/2/qubits", json!([0, 1])),
        ("/ir/gates/4/condition/checks/1/bit", json!(7)),
        ("/ir/gates/4/condition/checks/0/expected", json!(2)),
        ("/ir/gates/4/condition/checks", json!([])),
        ("/ir/gates/4/op", json!("p")),
    ] {
        let mut input = adaptive();
        *input.pointer_mut(path).unwrap() = bad;
        let out = submit(&input);
        assert!(
            out["error"].is_string() && out.as_object().unwrap().len() == 1,
            "{path}"
        );
    }
    let mut input = adaptive();
    input["ir"]["gates"][3]["condition"] = json!({"checks":[{"bit":8,"expected":1}]});
    assert!(submit(&input)["error"].is_string());
}

#[test]
fn seeded_noisy_stim_preserves_the_logical_qir() {
    let mut input = request();
    let ideal = submit(&input);
    input["noise"] = json!("qccd");
    input["replay"] = json!(true);
    let noisy = submit(&input);
    assert_eq!(noisy["bitcodeHex"], ideal["bitcodeHex"]);
    assert_eq!(
        noisy["stim"],
        "H 0\nDEPOLARIZE1(0.0003) 0\nCX 0 2\nDEPOLARIZE1(0.00075) 0 2\nM(0.003) 0\nM(0.003) 2\n"
    );
    assert_eq!(noisy["manifest"]["stim"]["noise"], "qccd");
    assert_eq!(noisy["replayed"], true);
    assert_eq!(noisy, submit(&input));
    for (path, invalid) in [
        ("/noise", json!("custom")),
        ("/shots", json!(0)),
        ("/ir/gates/0/op", json!("t")),
    ] {
        let mut data = input.clone();
        *data.pointer_mut(path).unwrap() = invalid;
        assert!(submit(&data)["error"].is_string());
    }
}

#[test]
fn memory_requests_are_closed_and_bounded() {
    let valid = json!({"distance":"heron", "seed":42, "shots":16});
    let rows = submit(&valid);
    assert_eq!(rows["points"].as_array().unwrap().len(), 36);
    assert_eq!(rows["points"][35]["distance"], 9);
    for (key, value) in [
        ("ir", request()["ir"].clone()),
        ("stim", json!("M 0")),
        ("distance", json!("invalid")),
        ("shots", json!(4097)),
        ("shots", json!(0)),
    ] {
        let mut invalid = valid.clone();
        invalid[key] = value;
        assert!(submit(&invalid)["error"].is_string());
    }
}

fn refinement(lower: usize) -> Value {
    let mut settings = vec![];
    for p in [1000, 2344, 69998, 71100, 75000, 100000] {
        for d in [lower, lower + 2] {
            let seed = u32::MAX - settings.len() as u32;
            settings.push(json!({"distance": d, "pMicro": p, "seed": seed}));
        }
    }
    json!({"refinement":"qccd","shots":128,"settings":settings})
}

#[test]
fn refinement_preserves_order_noise_and_seeded_results() {
    for d in [3, 5, 7] {
        let input = refinement(d);
        let first = submit(&input);
        assert_eq!(first, submit(&input));
        let points = first["points"].as_array().unwrap();
        assert_eq!(points.len(), 12);
        for (i, point) in points.iter().enumerate() {
            let setting = &input["settings"][i];
            assert_eq!(point["distance"], setting["distance"]);
            assert_eq!(point["seed"], setting["seed"]);
            assert_eq!(point["p"], setting["pMicro"].as_f64().unwrap() / 1e6);
            assert!(point["failures"].as_u64().unwrap() <= 128);
        }
        let text = points[2]["stim"].as_str().unwrap();
        assert!(text.contains("DEPOLARIZE1(0.000469)"));
        assert!(text.contains("DEPOLARIZE1(0.001172)"));
        assert!(text.contains("M(0.004688)"));
    }
    let mut input = refinement(3);
    input["shots"] = json!(16384);
    input["refinement"] = json!("heron");
    let result = submit(&input);
    assert!(result["points"][2]["stim"]
        .as_str()
        .unwrap()
        .contains("DEPOLARIZE1(0.000391)"));
}

#[test]
fn refinement_rejects_unbounded_or_malformed_batches_before_sampling() {
    for (path, bad) in [
        ("/shots", json!(0)),
        ("/shots", json!(16385)),
        ("/refinement", json!("unknown")),
        ("/settings/0/distance", json!(1)),
        ("/settings/10/distance", json!(5)),
        ("/settings/11/seed", json!(u32::MAX)),
        ("/settings/11/seed", json!(-1)),
        ("/settings/11/seed", json!(4294967296u64)),
        ("/settings/5/pMicro", json!(70000)),
        ("/settings/4/pMicro", json!(69800.1)),
    ] {
        let mut input = refinement(3);
        *input.pointer_mut(path).unwrap() = bad;
        let out = submit(&input);
        assert_eq!(out.as_object().unwrap().len(), 1);
        assert!(out["error"].is_string(), "{path}");
    }
    for p in [998, 2344, 2342, 69999, 100002] {
        let mut input = refinement(3);
        for i in [4, 5] {
            input["settings"][i]["pMicro"] = json!(p);
        }
        assert!(submit(&input)["error"].is_string());
    }
    let mut input = refinement(3);
    input["settings"][11]["stim"] = json!("H 0");
    assert!(submit(&input)["error"].is_string());
    let mut input = refinement(3);
    input["settings"].as_array_mut().unwrap().pop();
    assert!(submit(&input)["error"].is_string());
    let mut input = refinement(3);
    input["settings"].as_array_mut().unwrap().push(json!({}));
    assert!(submit(&input)["error"].is_string());
}
