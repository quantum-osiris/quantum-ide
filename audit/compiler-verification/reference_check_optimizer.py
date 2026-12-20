"""Checks each optimizer output against the ORIGINAL spec in the independent numpy reference.
Usage: python3 -I reference_check_optimizer.py specs.json optimizer_out.json report_optimizer.json"""
import json, sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
from reference_check import run, compare, TOL
specs = {s["id"]: s for s in json.load(open(sys.argv[1]))}
rows = []
def unitary_cols(n, gates):
    # Full unitary: apply the gate list to every basis state (all specs are <= 3 qubits).
    cols = []
    for k in range(2**n):
        st = np.zeros(2**n, dtype=complex); st[k] = 1
        from reference_check import apply
        for g in gates: st = apply(st, n, g)
        cols.append(st)
    return np.array(cols).T
def ucompare(n, a, b):
    Ua, Ub = unitary_cols(n, a), unitary_cols(n, b)
    tr = np.trace(Ua.conj().T @ Ub); ph = tr/abs(tr) if abs(tr) > 1e-15 else 1
    return float(np.max(np.abs(Ua*ph - Ub)))
for e in json.load(open(sys.argv[2])):
    s = specs[e["id"]]; n = s["n"]; orig = s["gates"]
    cands = [(f"pass {k}", v) for k, v in e["single"].items()]
    if "ops" in e["search"]:
        cands.append((f"search best [{' -> '.join(e['search']['passes']) or 'identity'}]", e["search"]["ops"]))
        cands.append(("search best, emitted QASM recompiled", e["searchRecompiled"]))
    else:
        rows.append({"circuit": e["id"], "check": "search", "status": "NOT_TESTED", "detail": e["search"]["error"]})
    for label, ops in cands:
        md = ucompare(n, orig, ops)
        rows.append({"circuit": e["id"], "check": f"{label}: full unitary vs original (global phase removed)",
                     "gates_before": len(orig), "gates_after": len(ops), "max_abs_diff": md, "tolerance": TOL,
                     "status": "PASS" if md < TOL else "FAIL"})
json.dump(rows, open(sys.argv[3], "w"), indent=1)
for r in rows: print(f"{r['status']:10} {r['circuit']:18} {r.get('gates_before','')}->{r.get('gates_after','')} {r.get('max_abs_diff','')!s:24} {r['check'][:80]}")
