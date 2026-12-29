# dna::}{::lang compiler paths

The local Tier 1 engine in [engine.ts](../lib/quantum/engine.ts) accepts a subset of unversioned circuit genes and OpenQASM 3.0. Studio can preserve a versioned source such as `lang dna 0.5;` during capture. Local compilation requires an exact research catalog match for versioned sources. For other versioned files, retain the original, compile with `dnalang-core` and import the emitted OpenQASM. Removing a version header can change semantics.

The reference below describes the separate `dnalang` 0.4.0 compiler and its Aer simulator path. Its limits apply to that path. Consult `dnalang-core` files `lexer.py`, `parser.py`, `docs/LANGUAGE.md` and `tests/test_language.py` for that release.

## Runnable form (circuit genes)

```
organism NAME {
  meta { key: "value" }               // optional; metadata only
  gene NAME(p: angle) on a, b {       // parameters optional; a, b are qubit ports
    helix a;                          // H
    bond a, b;                        // CX
    twist(p) a; fold(p) a; splice(p) a;   // RZ, RY, RX
    cleave a -> ca;                   // measure a into classical bit ca
  }
  genome { NAME(0.5) @ [0, 1]; }      // required: instantiate genes on qubit indices
}
```

- Gates: `helix bond twist fold splice`, and `h x y z s t sx rx ry rz cx cz swap`.
- Other statements: `wait(100ns) a;` `echo(X) a;` `barrier a, b;`
- Parameter types: `angle`, `duration` (units `ns us ms s`), `int`.
- Comments: `//` and `/* */`. Keywords are case-insensitive; identifiers are case-sensitive.
- `meta`, `dna` and `metrics` blocks are kept as metadata. They select no backend and change no gate;
  the compile result lists them under the note `metadata-not-compiled`.
- `fitness NAME;` is recorded. Compiling does not run evolution.
- Rule and regulator genes (`gene NAME { condition: … action: … }`) parse and are checked, but have no
  circuit. An organism with no circuit instance in `genome` is not simulated.

## Rejected (with the compiler's own error; nothing is run)

`#` comments, Python statements (`print(...)`, assignments), and `EVOLUTION`, `PHENOTYPE`, `CHROMOSOME`,
`express { }` blocks. The page's former default example used these and fails at line 1, column 1.

## Limits of the simulator path

16 qubits, 5,000 operations, depth 2,000, 100,000 shots, 64 KiB of source. Results are labelled SIMULATED
(noiseless Aer). There is no hardware route.
