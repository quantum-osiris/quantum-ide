OPENQASM 3.0;
include "stdgates.inc";

// Dynamic OpenQASM 3.0 Adaptive QEC: replaces 3x Toffoli (18 CX) with mid-circuit measure + if (8 2Q total).
qubit[5] q;
bit[2] s;
bit[3] out;

ry(pi / 3) q[0];
cx q[0], q[1];
cx q[0], q[2];

// Simulated bit-flip error on middle data qubit q[1]
x q[1];

// Non-destructive Z-parity extraction into q[3] (Z0Z1) and q[4] (Z1Z2)
h q[3];
cz q[0], q[3];
cz q[1], q[3];
h q[3];

h q[4];
cz q[1], q[4];
cz q[2], q[4];
h q[4];

// Mid-circuit syndrome measurement + classical feed-forward recovery
s[0] = measure q[3];
s[1] = measure q[4];

if (s[0] == 1 && s[1] == 0) { x q[0]; }
if (s[0] == 1 && s[1] == 1) { x q[1]; }
if (s[0] == 0 && s[1] == 1) { x q[2]; }

// Decode & uncompute
cx q[0], q[2];
cx q[0], q[1];
ry(-pi / 3) q[0];

out[0] = measure q[0];
out[1] = measure q[1];
out[2] = measure q[2];
