# Dark Port physics and offline reproduction

Two distinguishable particles each have four possible paths. Two qubits encode one particle. In a measured word `q3q2q1q0`, read the left pair as the path of B and the right pair as the path of A. Path numbers use ordinary unsigned binary. This is a digital model of a contact interaction. There is no measurement of physical particle collisions.

## What should move

Both particles start at path 0. Each undergoes a four-mode Walsh splitter with entries \(W_{ab}=(-1)^{a\cdot b}/2\), where the dot product is the binary inner product modulo two. A staggered sign \((-1)^{\operatorname{popcount}(a)}\) acts on each particle's path. The joint phase is \(e^{i\chi}\) when the paths match and 1 otherwise. A second splitter on each register recombines the paths. The contact angle \(\chi\) is in radians.

With the staggered signs, the amplitude after recombination is

\[
\psi_{ba}=\delta_{b3}\delta_{a3} + \frac{e^{i\chi}-1}{4}\delta_{ba}.
\]

There are two terms. Without interaction, the staggered signs direct all the amplitude to path 3. Only the four equal-path inputs change when the contact phase is applied. Their staggered signs multiply to one, and Walsh orthogonality makes their change diagonal at the output.

In `scan_k`, set \(\chi=k\pi/5\) for \(k=0,\ldots,5\). Count the fraction of **all** shots in `0000`, `0101` or `1010`. This is paired arrival at one of three ports that were dark at zero interaction. The ideal fraction is \(3\sin^2(\chi/2)/4\), rising from zero to 0.75. Record unequal path words separately and retain them in the denominator. Unequal words have zero ideal probability at every angle. A missing increase or substantial unequal-path population contradicts the ideal prediction under a validated implementation.

The `wire` control flips qubits 0, 1 and 3, giving `1011`. It can reveal full register reversal, although permutations among the three 1 bits remain invisible. The `open` control omits staggered signs at zero contact angle and returns `0000`. The staggered zero-angle control `scan_0` returns `1111`. Both zero-angle programs retain the contact gate pattern in the native circuit. The local optimizer removes all their entangling gates, so they cannot establish matched hardware depth.

## Coherence check

At \(\chi=\pi\) the amplitudes along the diagonal are \((-1,-1,-1,+1)/2\). A controlled Z local to A flips the final sign to yield \(|\Phi_4\rangle=\sum_{a=0}^3|a,a\rangle/2\) up to global phase. Measuring the two registers in the computational basis alone cannot distinguish this coherent state from the equal mixture of the same four words.

Use the coincidence fraction in `scan_5` for \(P_Z\), since a diagonal correction leaves those probabilities unchanged ideally. Measure both registers in the Walsh basis after correction in `x_coherent` to obtain \(P_X\). In `mix_0` through `mix_3`, apply the indicated two-bit Z mask to A before the Walsh readout. Average the four resulting coincidence fractions equally. The uniform mask average deletes off-diagonal entries between distinct A paths. The individual mask circuits are coherent. Mask 0 intentionally repeats `x_coherent`. The ideal coincidence fraction is 1 for the coherent circuit and 1/4 for the mask ensemble.

If both settings probe the same state with trusted measurements, the two coincidence projectors commute and their product is \(|\Phi_4\rangle\langle\Phi_4|\). Thus \(F\ge P_Z+P_X-1\). The squared overlap with this state is at most \(r/4\) for Schmidt number at most \(r\), by Cauchy–Schwarz and convexity. A statistically valid lower bound strictly above 3/4 would witness Schmidt number four **under those assumptions**. The Z circuit omits the correction gate, so any physical correction errors that alter Z populations require separate characterization or a matched Z control before making that claim on a device. An ideal simulation tests the design only.

## Nine game settings

In `game_ij`, after the same local sign correction, A measures row i and B measures column j. The left Pauli letter acts on the **low** qubit of each local register.

| | Column 0 | Column 1 | Column 2 |
|---|---|---|---|
| Row 0 | ZI | IZ | ZZ |
| Row 1 | IX | XI | XX |
| Row 2 | ZX | XZ | YY |

Each context contains commuting observables. Their product is +I except in column 2, where it is −I. Low and high readout bits encode the first and second eigenvalues, with bit 0 representing +1. Recover the third bit as their XOR, flipping it in column 2 for B. Count a win when A's bit j equals B's bit i. Each of the nine setting pairs has equal weight. The ideal strategy has eight equiprobable joint words per setting, all winning.

For uniformly chosen settings and classical strategies without communication, a perfect strategy would define a single table with incompatible row and column parity products. At least one setting pair must fail. Setting every entry to +1 except B's forced third bit in column 2 achieves 8/9. A single processor implementing nine fixed circuits does not enforce separation or independent settings. Its score tests the programmed correlations and does not constitute a loophole-free Bell test or a demonstration of computational advantage.

## Offline verification

Run from this directory with a clean checkout of dnalang-core at `65a5e5a007220a8487790ec35a6f55fa21a47919`. The recorded build used CPython 3.12.14, NumPy 2.5.5, Qiskit 2.6.3, Qiskit Aer 0.18.4, qiskit-qasm3-import 0.6.0 and rfc8785 0.1.4.

~~~sh
export PYTHONPATH=/path/to/dnalang-core
python -B -m unittest -v test_build
python -B build.py --out "$(mktemp -d)/dark-port"
~~~

The builder writes 22 dna::}{::lang 0.5 files, their 22 OpenQASM 3 translations and a manifest. It verifies the compiler revision and semantic rejection of a duplicate gate target. It compares wire, angle and measurement order across the native IR and QASM, checks full unitary equivalence after optimization and verifies both statevector distributions against a separate NumPy path sum and Pauli-projector model. The tolerance for total variation is \(10^{-10}\). The analytic reference omits probabilities below \(10^{-28}\) from numerical roundoff. No sampled data are filtered. The build requires no network, account or execution service.
