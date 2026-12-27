//! Fixed bit-flip memory experiment. The caller cannot supply Stim text,
//! change the code family, or expand the decoder's 2^9-state upper bound.

use serde::Deserialize;
use serde_json::{json, Value};
use stim_rs::{Circuit, Sampler, SamplerOptions};

const DISTANCES: [usize; 4] = [3, 5, 7, 9];
// Integer millionths of the Workbench two-wire setting.
const GRID: [u32; 9] = [1000, 3000, 6000, 10000, 20000, 30000, 50000, 75000, 100000];

fn wires(indices: impl Iterator<Item = usize>) -> String {
    indices.map(|i| i.to_string()).collect::<Vec<_>>().join(" ")
}

fn program(d: usize, p2: u32, ratio: u32) -> String {
    let p1 = (p2 + ratio / 2) / ratio;
    let per_wire = p2 / 2;
    let readout = 2 * p2;
    let data = wires(0..d);
    let checks = wires(d..2 * d - 1);
    // Every parity check uses two adjacent data controls and one fresh
    // ancilla. Each layer touches a wire at most once.
    let mut round = format!("R {checks}\n");
    for side in 0..=1 {
        let pairs = wires((0..d - 1).flat_map(|i| [i + side, i + d]));
        round.push_str(&format!(
            "CX {pairs}\nDEPOLARIZE1(0.{per_wire:06}) {pairs}\n"
        ));
    }
    round.push_str(&format!("M(0.{readout:06}) {checks}\n"));
    format!(
        "X {data}\nDEPOLARIZE1(0.{p1:06}) {data}\n{}M(0.{readout:06}) {data}\n",
        round.repeat(d)
    )
}

// Unit-cost Viterbi decoder. A change to a data bit or a disagreement
// with a reported parity or final data bit each costs one. This model
// approximates the sampled circuit noise. It is not maximum likelihood
// for correlated faults within a syndrome round.
struct Decoder {
    d: usize,
    parity_costs: Vec<Vec<u8>>,
    weights: Vec<u8>,
}

fn pack(bits: &[bool]) -> usize {
    bits.iter().rev().fold(0, |v, &b| (v << 1) | b as usize)
}

impl Decoder {
    fn new(d: usize) -> Self {
        let states = 1usize << d;
        let mask = states / 2 - 1;
        let parity_costs = (0..=mask)
            .map(|observed| {
                (0..states)
                    .map(|state| {
                        let parity = (state ^ (state >> 1)) & mask;
                        (parity ^ observed).count_ones() as u8
                    })
                    .collect()
            })
            .collect();
        let weights = (0..states).map(|x| x.count_ones() as u8).collect();
        Self {
            d,
            parity_costs,
            weights,
        }
    }

    // Walk back from final readout to estimate the original logical bit.
    // A constant path costs at most d*d=81, so all costs fit in one byte.
    fn decode(&self, row: &[bool]) -> bool {
        let d = self.d;
        let (syndromes, data) = row.split_at(d * (d - 1));
        let measured = pack(data);
        let majority = measured.count_ones() as usize > d / 2;
        // With no detected syndrome, a constant codeword already attains
        // the lower bound from the distance to the final readout.
        if !syndromes.contains(&true) {
            return majority;
        }
        let mut scratch = [0u8; 512];
        let costs = &mut scratch[..1 << d];
        for (i, c) in costs.iter_mut().enumerate() {
            *c = self.weights[i ^ measured];
        }
        for round in syndromes.rchunks_exact(d - 1) {
            for (cost, mismatch) in costs.iter_mut().zip(&self.parity_costs[pack(round)]) {
                *cost += mismatch;
            }
            // Hamming min-plus transform: min_y cost[y] + |x XOR y|.
            // Relax each bit dimension in turn, O(d * 2^d) per round.
            for bit in 0..d {
                let width = 1 << bit;
                for chunk in costs.chunks_exact_mut(2 * width) {
                    let (low, high) = chunk.split_at_mut(width);
                    for (a, b) in low.iter_mut().zip(high) {
                        (*a, *b) = ((*a).min(*b + 1), (*b).min(*a + 1));
                    }
                }
            }
        }
        // Both initial codewords get equal prior weight. Break ties
        // symmetrically, without consulting the prepared logical bit.
        let zero = costs[0];
        let one = costs[costs.len() - 1];
        one < zero || (one == zero && majority)
    }
}

fn sample(text: &str, decoder: &Decoder, shots: usize, seed: u32) -> Result<usize, String> {
    let circuit = Circuit::from_text(text).map_err(|_| "Stim rejected memory circuit")?;
    let options = SamplerOptions {
        seed: Some(seed.into()),
        ..Default::default()
    };
    let rows = Sampler::new(&circuit, options)
        .and_then(|mut sampler| sampler.sample(shots))
        .map_err(|_| "Memory sampling failed")?;
    if rows.len() != shots || rows.iter().any(|row| row.len() != decoder.d * decoder.d) {
        return Err("Invalid memory sample dimensions".into());
    }
    // The prepared codeword is |1_L>. Only the scorer sees this choice.
    Ok(rows.iter().filter(|row| !decoder.decode(row)).count())
}

fn preparation_ratio(preset: &str) -> Result<u32, String> {
    match preset {
        "heron" => Ok(6),
        "qccd" => Ok(5),
        _ => Err("Unknown memory noise preset".into()),
    }
}

fn point(decoder: &Decoder, p2: u32, ratio: u32, shots: usize, seed: u32) -> Result<Value, String> {
    let stim = program(decoder.d, p2, ratio);
    let failures = sample(&stim, decoder, shots, seed)?;
    Ok(json!({
        "distance": decoder.d,
        "p": f64::from(p2) / 1_000_000.0,
        "seed": seed,
        "failures": failures,
        "stim": stim
    }))
}

pub(super) fn run(shots: usize, seed: u32, preset: &str) -> Result<Value, String> {
    if !(1..=4096).contains(&shots) {
        return Err("Expected 1 to 4096 shots per distance and setting".into());
    }
    let ratio = preparation_ratio(preset)?;
    let mut points = Vec::new();
    for d in DISTANCES {
        let decoder = Decoder::new(d);
        for p2 in GRID {
            let point_seed = seed.wrapping_add((points.len() as u32 + 1) * 0x0600_0001);
            points.push(point(&decoder, p2, ratio, shots, point_seed)?);
        }
    }
    Ok(json!({"points":points}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Setting {
    distance: usize,
    p_micro: u32,
    seed: u32,
}

// A batch always compares one adjacent distance pair at six settings.
// Validate the complete request before decoder allocation or sampling.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Refinement {
    refinement: String,
    shots: usize,
    settings: [Setting; 12],
}

impl Refinement {
    pub(super) fn run(self) -> Result<Value, String> {
        let ratio = preparation_ratio(&self.refinement)?;
        if !(1..=16384).contains(&self.shots) {
            return Err("Invalid refinement shots".into());
        }
        let pair = [self.settings[0].distance, self.settings[1].distance];
        if !DISTANCES.windows(2).any(|w| w == pair) {
            return Err("Expected adjacent code distances".into());
        }
        let mut previous = 0;
        let mut seeds = std::collections::BTreeSet::new();
        for group in self.settings.chunks_exact(2) {
            let p = group[0].p_micro;
            // The per-operand CX probability p/2 must be exact in millionths.
            if !(1000..=100000).contains(&p)
                || p % 2 != 0
                || p <= previous
                || group[1].p_micro != p
                || [group[0].distance, group[1].distance] != pair
                || !seeds.insert(group[0].seed)
                || !seeds.insert(group[1].seed)
            {
                return Err("Invalid refinement grid or seeds".into());
            }
            previous = p;
        }
        let decoders = pair.map(Decoder::new);
        let mut points = Vec::with_capacity(self.settings.len());
        // Retain only failures and the replay program after each point.
        for (index, setting) in self.settings.iter().enumerate() {
            points.push(point(
                &decoders[index % 2],
                setting.p_micro,
                ratio,
                self.shots,
                setting.seed,
            )?);
        }
        Ok(json!({"points":points}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exhaustive_three_wire_history_matches_brute_force() {
        let decoder = Decoder::new(3);
        // All possible syndrome and readout records, even zero-probability
        // ones. Score every latent history directly, without the transform.
        for observed in 0..512usize {
            let row: Vec<_> = (0..9).map(|i| observed & (1 << i) != 0).collect();
            let mut best = [u32::MAX; 2];
            for history in 0..512usize {
                let mut score = 0;
                for t in 0..3 {
                    let word = (history >> (3 * t)) & 7;
                    let next = if t == 2 {
                        observed >> 6
                    } else {
                        (history >> (3 * t + 3)) & 7
                    };
                    score += (word ^ next).count_ones();
                    for i in 0..2 {
                        let mismatch =
                            row[2 * t + i] ^ (word & (1 << i) != 0) ^ (word & (2 << i) != 0);
                        score += u32::from(mismatch);
                    }
                }
                for (bit, cost) in best.iter_mut().enumerate() {
                    *cost = (*cost).min(score + ((history & 7) ^ (7 * bit)).count_ones());
                }
            }
            let expected =
                best[1] < best[0] || (best[1] == best[0] && (observed >> 6).count_ones() >= 2);
            assert_eq!(decoder.decode(&row), expected, "record {observed}");
        }
    }

    #[test]
    fn noiseless_and_logical_flip_controls() {
        for d in DISTANCES {
            let decoder = Decoder::new(d);
            let clean = program(d, 0, 6);
            assert_eq!(sample(&clean, &decoder, 64, 42).unwrap(), 0);
            let flipped = format!("X {}\n{clean}", wires(0..d));
            assert_eq!(sample(&flipped, &decoder, 64, 42).unwrap(), 64);
            // Persistent faults can make the final majority wrong while
            // the syndrome history still identifies the initial bit.
            let mut row = vec![false; d * d];
            for i in 0..=d / 2 {
                for t in 2 * i..d {
                    if i != 0 {
                        row[t * (d - 1) + i - 1] ^= true;
                    }
                    row[t * (d - 1) + i] ^= true;
                }
                row[d * (d - 1) + i] = true;
            }
            assert!(!decoder.decode(&row));
            for b in &mut row[d * (d - 1)..] {
                *b = !*b;
            }
            assert!(decoder.decode(&row));
        }
    }

    #[test]
    fn memory_bounds_and_seeded_replay() {
        assert!(run(0, 0, "heron").is_err());
        assert!(run(4097, 0, "qccd").is_err());
        assert!(run(64, 0, "unknown").is_err());
        let result = run(64, u32::MAX, "heron").unwrap();
        let points = result["points"].as_array().unwrap();
        assert_eq!(points.len(), 36);
        assert_eq!(points[0]["seed"], 0x0600_0000);
        assert_eq!(points[35]["distance"], 9);
        assert_eq!(result, run(64, u32::MAX, "heron").unwrap());
    }
}
