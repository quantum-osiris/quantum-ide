"""Independent numpy statevector reference (OpenQASM 3 stdgates definitions) vs the TS engine.
Usage: python3 -I reference_check.py specs.json engine_out.json report.json"""
import json, sys, numpy as np
TOL = 1e-10  # float64 statevector; circuits here have < 20 gates, so accumulated error is ~1e-15
I2 = np.eye(2, dtype=complex); s2 = 1/np.sqrt(2)
def one(op, p):
    c = lambda t: np.cos(t/2); s = lambda t: np.sin(t/2)
    m = {
        "h": np.array([[s2, s2], [s2, -s2]]), "x": np.array([[0, 1], [1, 0]]), "y": np.array([[0, -1j], [1j, 0]]),
        "z": np.diag([1, -1]), "s": np.diag([1, 1j]), "sdg": np.diag([1, -1j]),
        "t": np.diag([1, np.exp(1j*np.pi/4)]), "tdg": np.diag([1, np.exp(-1j*np.pi/4)]),
        "sx": 0.5*np.array([[1+1j, 1-1j], [1-1j, 1+1j]]),
    }
    if op in m: return np.array(m[op], dtype=complex)
    t = p[0]
    if op == "rx": return np.array([[c(t), -1j*s(t)], [-1j*s(t), c(t)]])
    if op == "ry": return np.array([[c(t), -s(t)], [s(t), c(t)]], dtype=complex)
    if op == "rz": return np.diag([np.exp(-1j*t/2), np.exp(1j*t/2)])
    if op == "p": return np.diag([1, np.exp(1j*t)])
    raise KeyError(op)
def apply(state, n, g):
    op, qs, ps = g["op"], g["qubits"], g.get("params", [])
    psi = state.reshape([2]*n)  # axis j <-> qubit n-1-j (little-endian index)
    ax = lambda q: n-1-q
    if op in ("cx", "cz", "swap", "rzz", "ccx"):
        out = state.copy()
        for idx in range(2**n):
            b = [(idx >> q) & 1 for q in range(n)]
            if op == "cx" and b[qs[0]]: out[idx] = state[idx ^ (1 << qs[1])]
            elif op == "ccx" and b[qs[0]] and b[qs[1]]: out[idx] = state[idx ^ (1 << qs[2])]
            elif op == "cz" and b[qs[0]] and b[qs[1]]: out[idx] = -state[idx]
            elif op == "swap" and b[qs[0]] != b[qs[1]]: out[idx] = state[idx ^ (1 << qs[0]) ^ (1 << qs[1])]
            elif op == "rzz":
                par = b[qs[0]] ^ b[qs[1]]
                out[idx] = state[idx]*np.exp((1j if par else -1j)*ps[0]/2)
        return out
    U = one(op, ps)
    psi = np.moveaxis(np.tensordot(U, psi, axes=([1], [ax(qs[0])])), 0, ax(qs[0]))
    return psi.reshape(-1)
def run(n, gates):
    st = np.zeros(2**n, dtype=complex); st[0] = 1
    for g in gates: st = apply(st, n, g)
    return st
def compare(a, b):
    ov = np.vdot(a, b); fid = abs(ov)**2
    phase = ov/abs(ov) if abs(ov) > 1e-15 else 1
    maxdiff = float(np.max(np.abs(a*phase - b)))
    return float(1-fid), maxdiff
def main():
    specs = {s["id"]: s for s in json.load(open(sys.argv[1]))}
    eng = json.load(open(sys.argv[2]))
    rows = []
    for e in eng["specs"]:
        s = specs[e["id"]]
        if not e["ok"]:
            rows.append({"circuit": e["id"], "check": "spec vs independent numpy reference", "status": "FAIL", "detail": "engine refused to compile"}); continue
        parsed_same = [(g["op"], g["qubits"]) for g in e["gates"]] == [(g["op"], g["qubits"]) for g in s["gates"]]
        params_same = all(np.allclose(a["params"], b["params"], atol=1e-12) for a, b in zip(e["gates"], s["gates"]))
        eng_state = np.array(e["re"]) + 1j*np.array(e["im"])
        infid, md = compare(run(s["n"], s["gates"]), eng_state)
        ok = parsed_same and params_same and md < TOL
        rows.append({"circuit": e["id"], "check": "spec -> OpenQASM 3 text -> engine vs independent numpy reference (up to global phase)",
                     "gates_parsed_as_written": parsed_same and params_same, "infidelity": infid, "max_abs_diff": md, "tolerance": TOL, "status": "PASS" if ok else "FAIL"})
    for t in eng["templates"]:
        if "direct" not in t or "re" not in t.get("direct", {}):
            rows.append({"circuit": f"template:{t['id']}", "check": "template", "status": "NOT_TESTED", "detail": t.get("note") or t.get("direct", {}).get("skipped")}); continue
        d = t["direct"]; ds = np.array(d["re"]) + 1j*np.array(d["im"])
        infid, md = compare(run(d["n"], d["gates"]), ds)
        rows.append({"circuit": f"template:{t['id']}", "check": "engine gate application vs numpy on the compiled gate list", "infidelity": infid, "max_abs_diff": md, "tolerance": TOL, "status": "PASS" if md < TOL else "FAIL"})
        r = t.get("roundtrip", {})
        if t.get("roundtripOk") and "re" in r:
            rs = np.array(r["re"]) + 1j*np.array(r["im"])
            same_n = len(rs) == len(ds)
            infid2, md2 = compare(ds, rs) if same_n else (1.0, float("inf"))
            rows.append({"circuit": f"template:{t['id']}", "check": f"{t['language']} -> emitted OpenQASM 3 -> recompile, statevector equal up to global phase", "infidelity": infid2, "max_abs_diff": md2, "tolerance": TOL, "status": "PASS" if md2 < TOL else "FAIL"})
        else:
            rows.append({"circuit": f"template:{t['id']}", "check": "lowering round-trip", "status": "FAIL" if not t.get("roundtripOk") else "NOT_TESTED", "detail": json.dumps(r.get("diagnostics") or r.get("skipped"))[:300]})
    json.dump(rows, open(sys.argv[3], "w"), indent=1)
    for r in rows: print(f"{r['status']:10} {r['circuit']:34} {r.get('max_abs_diff','')!s:24} {r['check'][:70]} {r.get('detail','') or ''}")

if __name__ == "__main__":
    main()
