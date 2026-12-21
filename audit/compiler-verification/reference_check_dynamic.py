"""Independent reference check for dynamic circuits (audit Phase 4, part 3).

Shares no code with the engine. A small OpenQASM 3 reader covers the subset these circuits use:
qubit/bit declarations, `gate` and `def` definitions (inlined), standard 1Q/2Q gates with
pi-expressions, mid-circuit `measure`, `reset`, `if (a == v && ...)` feed-forward, compile-time
`for int r in [a:b]` loops with `if (r < k)` guards, and classical bit copies.

Simulation is exact, not sampled: every mid-circuit measurement splits the state into branches
weighted by their Born probabilities, so each case yields an exact distribution over final
qubit states (key = q[n-1]..q[0], the engine's count-key order).

For each case it compares:
  A  reference run of the original source (exact distribution)
  B  reference run of the OpenQASM 3 the engine emitted for that source (compiler check)
  C  the engine's own sampled counts (simulator check: support must lie inside A, TV distance <= 0.05)
and, for correctable faults, whether the data qubits return to |0...0> with probability 1.

Usage: python3 -I reference_check_dynamic.py <dump.json> <report.json>
"""
import json
import math
import re
import sys

import numpy as np

TOL_EXACT = 1e-9  # probability tolerance for A vs B and for "deterministic" outcomes
TV_MAX = 0.05  # max total-variation distance between engine samples and the exact distribution


# ---------------------------------------------------------------- parsing

def strip_comments(src):
    src = re.sub(r"/\*.*?\*/", "", src, flags=re.S)
    return "\n".join(line.split("//", 1)[0] for line in src.split("\n"))


def split_statements(text):
    """Split at top-level ';' and at top-level '{...}' blocks. Returns raw statement strings."""
    out, buf, depth, i = [], "", 0, 0
    while i < len(text):
        ch = text[i]
        buf += ch
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                # a block statement ends here unless more follows on the same construct
                out.append(buf.strip())
                buf = ""
        elif ch == ";" and depth == 0:
            out.append(buf.strip())
            buf = ""
        i += 1
    if buf.strip():
        out.append(buf.strip())
    return [s for s in out if s]


def eval_angle(expr, env=None):
    expr = expr.strip()
    if not re.fullmatch(r"[0-9a-zA-Z_.+\-*/() ]+", expr):
        raise ValueError(f"bad angle expression {expr!r}")
    names = {"pi": math.pi, "π": math.pi}
    if env:
        names.update(env)
    return float(eval(expr, {"__builtins__": {}}, names))  # noqa: S307 - restricted charset above


class Program:
    def __init__(self, src):
        self.nq = 0
        self.qoff = {}  # qubit register -> offset
        self.cregs = {}  # classical register -> size
        self.gates = {}  # name -> (params, args, body)
        self.defs = {}  # name -> (args [(name, size)], body)
        self.ops = []
        body = []
        for st in split_statements(strip_comments(src)):
            if st.startswith("OPENQASM") or st.startswith("include"):
                continue
            m = re.fullmatch(r"qubit\[(\d+)\]\s+(\w+);", st)
            if m:
                self.qoff[m.group(2)] = self.nq
                self.nq += int(m.group(1))
                continue
            m = re.fullmatch(r"qubit\s+(\w+);", st)
            if m:
                self.qoff[m.group(1)] = self.nq
                self.nq += 1
                continue
            m = re.fullmatch(r"bit\[(\d+)\]\s+(\w+);", st)
            if m:
                self.cregs[m.group(2)] = int(m.group(1))
                continue
            m = re.fullmatch(r"gate\s+(\w+)\s*(\(([^)]*)\))?\s*([\w\s,]+)\{(.*)\}", st, flags=re.S)
            if m:
                params = [p.strip() for p in (m.group(3) or "").split(",") if p.strip()]
                args = [a.strip() for a in m.group(4).split(",")]
                self.gates[m.group(1)] = (params, args, m.group(5))
                continue
            m = re.fullmatch(r"def\s+(\w+)\s*\(([^)]*)\)\s*\{(.*)\}", st, flags=re.S)
            if m:
                args = []
                for a in m.group(2).split(","):
                    am = re.fullmatch(r"\s*qubit(\[(\d+)\])?\s+(\w+)\s*", a)
                    if not am:
                        raise ValueError(f"unsupported def arg {a!r}")
                    args.append((am.group(3), int(am.group(2) or 1)))
                self.defs[m.group(1)] = (args, m.group(3))
                continue
            body.append(st)
        self.ops = self.lower(body, qmap={}, env={})

    # --- operand helpers
    def qubits_of(self, token, qmap):
        token = token.strip()
        m = re.fullmatch(r"(\w+)\[(\d+):(\d+)\]", token)
        if m:
            base = self.resolve_reg(m.group(1), qmap)
            return [base[i] for i in range(int(m.group(2)), int(m.group(3)))]
        m = re.fullmatch(r"(\w+)\[(\d+)\]", token)
        if m:
            return [self.resolve_reg(m.group(1), qmap)[int(m.group(2))]]
        return self.resolve_reg(token, qmap)

    def resolve_reg(self, name, qmap):
        if name in qmap:
            return qmap[name]
        if name in self.qoff:
            # whole register: find its size from declaration order
            starts = sorted(self.qoff.values()) + [self.nq]
            s = self.qoff[name]
            e = starts[starts.index(s) + 1]
            return list(range(s, e))
        raise ValueError(f"unknown qubit operand {name!r}")

    def cbits_of(self, token, env):
        token = token.strip()
        m = re.fullmatch(r"(\w+)\[(.+)\]", token)
        if m:
            idx = int(eval_angle(m.group(2), env))
            return [(m.group(1), idx)]
        return [(token, i) for i in range(self.cregs[token])]

    # --- lowering to flat ops: ("u", name, qubits, params, cond), ("measure", q, (reg, i), cond),
    #     ("reset", q, cond), ("copy", (reg,i), (reg,i), cond)
    def lower(self, stmts, qmap, env, cond=None):
        ops = []
        for st in stmts:
            st = st.strip()
            if not st:
                continue
            m = re.fullmatch(r"for\s+int\s+(\w+)\s+in\s+\[(\d+):(\d+)\]\s*\{(.*)\}", st, flags=re.S)
            if m:
                var, a, b, inner = m.group(1), int(m.group(2)), int(m.group(3)), m.group(4)
                for r in range(a, b + 1):  # OpenQASM 3 ranges are inclusive
                    ops += self.lower(split_statements(inner), qmap, {**env, var: r}, cond)
                continue
            m = re.fullmatch(r"if\s*\((.*?)\)\s*\{(.*)\}", st, flags=re.S) or re.fullmatch(r"if\s*\((.*?)\)\s*([^{].*;)", st, flags=re.S)
            if m:
                expr, inner = m.group(1), m.group(2)
                checks = []
                static = True
                for clause in expr.split("&&"):
                    cm = re.fullmatch(r"\s*(\w+)\s*<\s*(\d+)\s*", clause)
                    if cm and cm.group(1) in env:
                        static = static and env[cm.group(1)] < int(cm.group(2))
                        continue
                    cm = re.fullmatch(r"\s*(\w+(?:\[[^\]]+\])?)\s*==\s*(\d+)\s*", clause)
                    if not cm:
                        raise ValueError(f"unsupported condition {clause!r}")
                    (reg, idx), = self.cbits_of(cm.group(1), env)
                    checks.append((reg, idx, int(cm.group(2))))
                if not static:
                    continue
                merged = tuple((cond or ()) + tuple(checks)) or None
                ops += self.lower(split_statements(inner), qmap, env, merged)
                continue
            m = re.fullmatch(r"(\w+(?:\[[^\]]+\])?)\s*=\s*measure\s+(.+);", st)
            if m:
                cbits = self.cbits_of(m.group(1), env)
                qs = self.qubits_of(m.group(2), qmap)
                if len(cbits) != len(qs):
                    raise ValueError(f"measure width mismatch in {st!r}")
                ops += [("measure", q, cb, cond) for q, cb in zip(qs, cbits)]
                continue
            m = re.fullmatch(r"(\w+\[[^\]]+\])\s*=\s*(\w+\[[^\]]+\]);", st)
            if m:
                (dst,), (src,) = self.cbits_of(m.group(1), env), self.cbits_of(m.group(2), env)
                ops.append(("copy", dst, src, cond))
                continue
            m = re.fullmatch(r"reset\s+(.+);", st)
            if m:
                ops += [("reset", q, cond) for q in self.qubits_of(m.group(1), qmap)]
                continue
            m = re.fullmatch(r"(\w+)\s*\((.*)\)\s*;", st)
            if m and m.group(1) in self.defs:
                # subroutine call: def name(qubit[k] a, ...) invoked as name(q[0:5], ...)
                args, inner = self.defs[m.group(1)]
                qargs = [self.qubits_of(t, qmap) for t in split_top(m.group(2))]
                sub = {}
                for (an, size), qs in zip(args, qargs):
                    if len(qs) != size:
                        raise ValueError(f"def {m.group(1)}: arg {an} expects {size} qubits")
                    sub[an] = qs
                ops += self.lower(split_statements(inner), sub, env, cond)
                continue
            m = re.fullmatch(r"(\w+)\s*(\(([^)]*(?:\([^)]*\)[^)]*)*)\))?\s*(.+);", st)
            if not m:
                raise ValueError(f"unsupported statement {st!r}")
            name, pexpr, operands = m.group(1), m.group(3), m.group(4)
            params = [eval_angle(p, env) for p in split_top(pexpr)] if pexpr else []
            qargs = [self.qubits_of(t, qmap) for t in split_top(operands)]
            if name in self.defs:
                args, inner = self.defs[name]
                sub = {}
                for (an, size), qs in zip(args, qargs):
                    if len(qs) != size:
                        raise ValueError(f"def {name}: arg {an} expects {size} qubits")
                    sub[an] = qs
                ops += self.lower(split_statements(inner), sub, env, cond)
            elif name in self.gates:
                gparams, gargs, inner = self.gates[name]
                sub = {a: qs for a, qs in zip(gargs, qargs)}
                penv = {**env, **dict(zip(gparams, params))}
                ops += self.lower(split_statements(inner), sub, penv, cond)
            else:
                flat = [qs[0] for qs in qargs]
                ops.append(("u", name, flat, params, cond))
        return ops


def split_top(s):
    parts, depth, buf = [], 0, ""
    for ch in s:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        if ch == "," and depth == 0:
            parts.append(buf)
            buf = ""
        else:
            buf += ch
    if buf.strip():
        parts.append(buf)
    return [p.strip() for p in parts]


# ---------------------------------------------------------------- simulation

I2 = np.eye(2, dtype=complex)
X = np.array([[0, 1], [1, 0]], dtype=complex)
Y = np.array([[0, -1j], [1j, 0]], dtype=complex)
Z = np.diag([1, -1]).astype(complex)
H = np.array([[1, 1], [1, -1]], dtype=complex) / math.sqrt(2)
S = np.diag([1, 1j])
SDG = np.diag([1, -1j])
T = np.diag([1, np.exp(1j * math.pi / 4)])
TDG = np.diag([1, np.exp(-1j * math.pi / 4)])


def rx(t):
    return np.array([[math.cos(t / 2), -1j * math.sin(t / 2)], [-1j * math.sin(t / 2), math.cos(t / 2)]])


def ry(t):
    return np.array([[math.cos(t / 2), -math.sin(t / 2)], [math.sin(t / 2), math.cos(t / 2)]], dtype=complex)


def rz(t):
    return np.diag([np.exp(-1j * t / 2), np.exp(1j * t / 2)])


ONE_Q = {"x": lambda p: X, "y": lambda p: Y, "z": lambda p: Z, "h": lambda p: H, "s": lambda p: S,
         "sdg": lambda p: SDG, "t": lambda p: T, "tdg": lambda p: TDG, "id": lambda p: I2,
         "rx": lambda p: rx(p[0]), "ry": lambda p: ry(p[0]), "rz": lambda p: rz(p[0]),
         "p": lambda p: np.diag([1, np.exp(1j * p[0])]), "phase": lambda p: np.diag([1, np.exp(1j * p[0])])}
CONTROLLED = {"cx": X, "cnot": X, "cy": Y, "cz": Z}


def apply_1q(psi, n, q, U):
    psi = psi.reshape([2] * n)
    axis = n - 1 - q  # qubit q is bit q of the basis index; reshape puts the MSB first
    psi = np.moveaxis(np.tensordot(U, psi, axes=([1], [axis])), 0, axis)
    return psi.reshape(-1)


def apply_controlled(psi, n, c, t, U):
    psi = psi.copy().reshape([2] * n)
    ca, ta = n - 1 - c, n - 1 - t
    idx = [slice(None)] * n
    idx[ca] = 1
    sub = psi[tuple(idx)]
    t_axis = ta if ta < ca else ta - 1
    sub = np.moveaxis(np.tensordot(U, sub, axes=([1], [t_axis])), 0, t_axis)
    psi[tuple(idx)] = sub
    return psi.reshape(-1)


def apply_u(psi, n, name, qs, params):
    if name in ONE_Q:
        return apply_1q(psi, n, qs[0], ONE_Q[name](params))
    if name in CONTROLLED:
        return apply_controlled(psi, n, qs[0], qs[1], CONTROLLED[name])
    if name == "swap":
        psi = apply_controlled(psi, n, qs[0], qs[1], X)
        psi = apply_controlled(psi, n, qs[1], qs[0], X)
        return apply_controlled(psi, n, qs[0], qs[1], X)
    raise ValueError(f"reference has no gate {name!r}")


def project(psi, n, q, outcome):
    bits = (np.arange(len(psi)) >> q) & 1
    out = np.where(bits == outcome, psi, 0)
    p = float(np.vdot(out, out).real)
    return p, (out / math.sqrt(p) if p > 0 else out)


def cond_ok(cond, cl):
    return cond is None or all(cl.get((r, i), 0) == v for r, i, v in cond)


def run(prog):
    n = prog.nq
    psi = np.zeros(1 << n, dtype=complex)
    psi[0] = 1
    branches = [(1.0, psi, {})]
    resets = []  # per reset op, in program order: [qubit, sum of weight * P(|1>), total weight in which it ran]
    for op in prog.ops:
        if op[0] == "reset":
            stat = [op[1], 0.0, 0.0]
            resets.append(stat)
            for w, psi_b, cl in branches:
                if cond_ok(op[-1], cl):
                    bits = (np.arange(len(psi_b)) >> op[1]) & 1
                    stat[1] += w * float(np.sum(np.abs(psi_b[bits == 1]) ** 2))
                    stat[2] += w
        nxt = []
        for w, psi, cl in branches:
            cond = op[-1]
            if not cond_ok(cond, cl):
                nxt.append((w, psi, cl))
                continue
            kind = op[0]
            if kind == "u":
                nxt.append((w, apply_u(psi, n, op[1], op[2], op[3]), cl))
            elif kind == "copy":
                cl2 = dict(cl)
                cl2[op[1]] = cl.get(op[2], 0)
                nxt.append((w, psi, cl2))
            elif kind in ("measure", "reset"):
                q = op[1]
                for outcome in (0, 1):
                    p, post = project(psi, n, q, outcome)
                    if p < 1e-15:
                        continue
                    cl2 = dict(cl)
                    if kind == "measure":
                        cl2[op[2]] = outcome
                        cl2[("__lastmeas__", q)] = outcome
                    elif outcome == 1:
                        post = apply_1q(post, n, q, X)
                    nxt.append((w * p, post, cl2))
        branches = nxt
    dist, record = {}, {}
    for w, psi, cl in branches:
        probs = np.abs(psi) ** 2
        for idx in np.nonzero(probs > 1e-15)[0]:
            key = format(int(idx), f"0{n}b")
            dist[key] = dist.get(key, 0.0) + w * float(probs[idx])
        # The engine's count key (engine.ts simulateSource, trajectory path): for each qubit, the
        # result of its LAST measurement, 0 if it was never measured; MSB = q[n-1]. Not the final state.
        rkey = "".join(str(cl.get(("__lastmeas__", q), 0)) for q in range(n - 1, -1, -1))
        record[rkey] = record.get(rkey, 0.0) + w
    run.last_record = record
    run.last_resets = [{"qubit": q, "meanPreResetP1": (sp / sw if sw > 0 else None), "ranProbability": sw} for q, sp, sw in resets]
    return n, dist


def data_zero_prob(dist, n, data):
    total = 0.0
    for key, p in dist.items():
        idx = int(key, 2)
        if all(((idx >> q) & 1) == 0 for q in data):
            total += p
    return total


def main():
    dump_path, report_path = sys.argv[1], sys.argv[2]
    dump = json.load(open(dump_path))
    rows = []
    for c in dump["cases"]:
        row = {"id": c["id"], "family": c["family"], "fault": c["fault"], "faultQubit": c["faultQubit"], "correctable": c["correctable"]}
        if not c.get("compileOk"):
            row.update(verdict="FAIL", reason="engine did not compile the source", diagnostics=c.get("diagnostics"))
            rows.append(row)
            rows[-1]["checks"] = {}
            continue
        checks = {}
        dna = c["family"].endswith("_dna")
        # A: reference on the original source (DNA-Lang sources are not OpenQASM; for those, A is
        #    taken from the engine's emitted OpenQASM 3, so B is the only compiler evidence)
        try:
            emitted = Program(c["emittedQasm"])
            n_b, dist_b = run(emitted)
        except Exception as e:  # noqa: BLE001
            row.update(verdict="FAIL", reason=f"reference could not run emitted QASM: {e}")
            rows.append(row)
            continue
        record_b = run.last_record
        resets_b = run.last_resets
        if dna:
            n_a, dist_a, record_a = n_b, dist_b, record_b
            checks["A_vs_B"] = "n/a (DNA-Lang source; reference reads the emitted OpenQASM 3)"
        else:
            n_a, dist_a = run(Program(c["source"]))
            record_a = run.last_record
            keys = set(dist_a) | set(dist_b)
            diff = max(abs(dist_a.get(k, 0) - dist_b.get(k, 0)) for k in keys)
            checks["A_vs_B_maxProbDiff"] = diff
            checks["A_vs_B"] = "PASS" if (n_a == n_b and diff <= 1e-6) else "FAIL"
        # data recovery
        p0 = data_zero_prob(dist_a, n_a, c["dataQubits"])
        checks["P_data_restored_exact"] = p0
        if not c["dataQubits"]:
            checks["recovery"] = "n/a"
        elif c["correctable"]:
            checks["recovery"] = "PASS" if abs(p0 - 1) <= TOL_EXACT else "FAIL"
        else:
            checks["recovery"] = "EXPECTED_NOT_CORRECTED" if p0 < 1 - TOL_EXACT else "UNEXPECTED_FULL_RECOVERY"
        # C: engine samples vs the exact distribution of the engine's own count key (last measurement
        #    per qubit). Also record whether that key ever differs from the final qubit state.
        counts = c.get("counts") or {}
        shots = sum(counts.values())
        outside = {k: v for k, v in counts.items() if record_a.get(k, 0) < 1e-12}
        tv = 0.5 * sum(abs(counts.get(k, 0) / shots - record_a.get(k, 0)) for k in set(counts) | set(record_a)) if shots else 1.0
        key_vs_state = max(abs(record_a.get(k, 0) - dist_a.get(k, 0)) for k in set(record_a) | set(dist_a))
        checks["countKeyDiffersFromFinalState"] = key_vs_state > 1e-9
        checks["C_engineShots"] = shots
        checks["C_outsideSupport"] = outside
        checks["C_totalVariation"] = tv
        checks["C"] = "PASS" if (shots > 0 and not outside and tv <= TV_MAX) else "FAIL"
        # R: reset metadata (engine resetEvents and receipt reset_count) vs the reference
        ev = c.get("resetEvents") or []
        r_ok = len(ev) == len(resets_b) == c.get("compiledResets", len(ev))
        r_ok = r_ok and (c.get("receiptResetCount") == (len(ev) if ev else None))
        r_diff = 0.0
        for e, ref in zip(ev, resets_b):
            r_ok = r_ok and e["qubit"] == ref["qubit"] and e["postReset"] == 0
            if ref["meanPreResetP1"] is None or e["meanPreResetP1"] is None:
                r_ok = r_ok and ref["meanPreResetP1"] is None and e["meanPreResetP1"] is None
            else:
                r_diff = max(r_diff, abs(e["meanPreResetP1"] - ref["meanPreResetP1"]))
            if abs(ref["ranProbability"] - 1) < 1e-12:
                r_ok = r_ok and e["firedShots"] == shots
        checks["R_resets"] = len(ev)
        checks["R_maxPreResetP1Diff"] = r_diff
        checks["R"] = "PASS" if (r_ok and r_diff <= TV_MAX) else "FAIL"
        row["checks"] = checks
        row["exactFinalState"] = {k: round(v, 12) for k, v in sorted(dist_a.items()) if v > 1e-12}
        row["exactCountKey"] = {k: round(v, 12) for k, v in sorted(record_a.items()) if v > 1e-12}
        bad = [k for k in ("A_vs_B", "C", "R") if checks.get(k) == "FAIL"] + (["recovery"] if checks["recovery"] in ("FAIL", "UNEXPECTED_FULL_RECOVERY") else [])
        row["verdict"] = "FAIL" if bad else "PASS"
        if bad:
            row["reason"] = ", ".join(bad)
        rows.append(row)
    summary = {}
    for r in rows:
        s = summary.setdefault(r["family"], {"cases": 0, "pass": 0, "fail": 0})
        s["cases"] += 1
        s["pass" if r["verdict"] == "PASS" else "fail"] += 1
    report = {
        "method": "exact branching statevector reference (numpy), independent OpenQASM 3 reader",
        "tolerances": {"A_vs_B_prob": 1e-6, "deterministic": TOL_EXACT, "tv_max": TV_MAX},
        "engineShotsPerCase": dump["shots"],
        "engineSeed": dump["seed"],
        "engineSelfCheck": dump.get("engineSelfCheck"),
        "summary": summary,
        "cases": rows,
    }
    json.dump(report, open(report_path, "w"), indent=1)
    for fam, s in summary.items():
        print(f"{fam}: {s['pass']}/{s['cases']} PASS")
    for r in rows:
        if r["verdict"] != "PASS":
            print("FAIL", r["id"], r.get("reason"))


if __name__ == "__main__":
    main()
