"""Real Workbench CompileResult -> Rust -> PyQIR bitcode -> exact Stim checks."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

import pyqir
import stim

ROOT = Path(__file__).resolve().parents[3]
node = """
import { compileSource, QUANTUM_TEMPLATES } from "./lib/quantum/engine.ts"
const q = Array.from({length: 18}, (_, q) => q)
const ghz = 'organism GHZ18 { gene prepare() on '+q.map(i=>'q'+i).join(',')+
  ' { helix q0; '+q.slice(1).map(i=>'bond q0,q'+i+';').join(' ')+
  ' '+q.map(i=>'cleave q'+i+' -> c'+i+';').join(' ')+' } genome { prepare() @ ['+q.join(',')+']; } }'
const qasm = 'OPENQASM 3.0; qubit[3] q; bit[3] c; rx(0.2) q[0]; ry(0.3) q[1]; rz(0.4) q[2]; ccx q[0],q[1],q[2]; c = measure q;'
const sources = [QUANTUM_TEMPLATES.find(t=>t.id==="bell-2q").source, ghz, qasm]
process.stdout.write(JSON.stringify(sources.map(source=>compileSource(source))))
"""
compiled = json.loads(subprocess.check_output(
    ["node", "--input-type=module", "-e", node], cwd=ROOT,
))


def produce(ir, folder):
    return subprocess.run([sys.argv[1], folder], input=json.dumps(ir), text=True, capture_output=True)


with TemporaryDirectory() as tmp:
    for entry, n in zip(compiled, [2, 18, 3], strict=True):
        assert entry["ok"] and entry["numQubits"] == n
        target = Path(tmp) / str(n)
        proc = produce(entry, target)
        assert proc.returncode == 0, proc.stderr
        manifest = json.loads((target / "manifest.json").read_text())
        assert manifest["sourceSha256"] == entry["sourceSha256"]
        assert manifest["qasmSha256"] == entry["qasmSha256"]
        bc = (target / "circuit.bc").read_bytes()
        assert bc.startswith(b"BC\xc0\xde")
        module = pyqir.Module.from_bitcode(pyqir.Context(), bc)
        assert module.verify() is None
        main, = [f for f in module.functions if pyqir.is_entry_point(f)]
        assert pyqir.required_num_qubits(main) == pyqir.required_num_results(main) == n
        assert [b.name for b in main.basic_blocks] == ["entry", "body", "measurements", "output"]
        calls = [i for b in main.basic_blocks for i in b.instructions if i.opcode == pyqir.Opcode.CALL]
        assert calls[0].callee.name == "__quantum__rt__initialize"
        assert calls[-1].callee.name == "__quantum__rt__result_record_output"
        operations = [i for i in calls if i.callee.name.startswith("__quantum__qis__")]
        assert len(operations) == len(entry["gates"])
        for call, gate in zip(operations, entry["gates"], strict=True):
            op = {"cx": "cnot", "measure": "mz"}.get(gate["op"], gate["op"])
            assert call.callee.name == f"__quantum__qis__{op}__body"
            for wire, arg in zip(gate["qubits"], call.args[len(gate["params"]):]):
                assert str(arg) == (f"ptr inttoptr (i64 {wire} to ptr)" if wire else "ptr null")
        if n == 3:
            assert manifest["stim"]["status"] == "skipped"
            assert not (target / "circuit.stim").exists()
        else:
            circuit = stim.Circuit((target / "circuit.stim").read_text())
            shots = circuit.compile_sampler(seed=42).sample(512)
            assert shots.shape == (512, n)
            assert {tuple(row) for row in shots} == {(False,) * n, (True,) * n}
            # Coherence as well as Z-basis correlations: the all-X stabilizer is +1.
            state = stim.Tableau.from_circuit(circuit, ignore_measurement=True)
            assert state(stim.PauliString("Z" + "_"*(n-1))) == stim.PauliString("X"*n)
        assert produce(entry, target).returncode != 0
        assert (target / "circuit.bc").read_bytes() == bc
    entry["gates"][1]["op"] = "reset"
    assert produce(entry, Path(tmp)/"bad").returncode != 0
    assert not (Path(tmp)/"bad").exists()
