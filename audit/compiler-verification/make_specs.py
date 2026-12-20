"""Writes circuit specs (gate lists) and their OpenQASM 3 text. Fixed seed so the angles are reproducible."""
import json, math, random, sys
rng = random.Random(20261220)
def ang(): return round(rng.uniform(-math.pi, math.pi), 12)
specs = []
def add(id_, n, gates):
    lines = ["OPENQASM 3.0;", 'include "stdgates.inc";', f"qubit[{n}] q;"]
    for op, qs, ps in gates:
        p = f"({', '.join(repr(x) for x in ps)})" if ps else ""
        lines.append(f"{op}{p} " + ", ".join(f"q[{k}]" for k in qs) + ";")
    specs.append({"id": id_, "n": n, "gates": [{"op": o, "qubits": q, "params": p} for o, q, p in gates], "qasm": "\n".join(lines)})
add("bell", 2, [("h", [0], []), ("cx", [0, 1], [])])
add("ghz4", 4, [("h", [0], []), ("cx", [0, 1], []), ("cx", [1, 2], []), ("cx", [2, 3], [])])
add("clifford_t_mix", 3, [("h", [0], []), ("s", [1], []), ("t", [2], []), ("sdg", [0], []), ("tdg", [1], []), ("sx", [2], []), ("y", [0], []), ("z", [1], []), ("cz", [0, 2], []), ("swap", [1, 2], [])])
add("toffoli", 3, [("x", [0], []), ("h", [1], []), ("ccx", [0, 1, 2], [])])
for k in range(5):
    gates = []
    for _ in range(12):
        c = rng.choice(["rx", "ry", "rz", "p", "rzz", "cx", "h"])
        if c in ("rx", "ry", "rz", "p"): gates.append((c, [rng.randrange(3)], [ang()]))
        elif c == "rzz":
            a, b = rng.sample(range(3), 2); gates.append((c, [a, b], [ang()]))
        elif c == "cx":
            a, b = rng.sample(range(3), 2); gates.append((c, [a, b], []))
        else: gates.append((c, [rng.randrange(3)], []))
    add(f"param_random_{k}", 3, gates)
json.dump(specs, open(sys.argv[1], "w"), indent=1)
print(len(specs), "specs")
