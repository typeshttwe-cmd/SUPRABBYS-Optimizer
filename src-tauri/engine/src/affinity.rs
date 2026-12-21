//! CPU scheduling configurations: topology, candidate generation and the rules
//! that decide whether a measured configuration may be recommended. Pure logic;
//! the Win32 calls live in the app crate.
//!
//! This is about which logical processors a *game process* may run on. It has
//! nothing to do with GPU interrupt affinity, and no CPU core is "connected" to
//! the GPU.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::bench::{compare, FrameStats, MetricComparison, Verdict};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Core {
    pub index: u32,
    /// Logical processors (SMT siblings) of this physical core.
    pub lps: Vec<u32>,
    /// Last-level cache group (CCX/CCD on AMD).
    pub llc: u32,
    /// Higher = faster core type on hybrid CPUs; equal everywhere otherwise.
    pub efficiency_class: u8,
    /// Windows' relative ranking of the core (0 when it reports none).
    pub scheduling_class: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Topology {
    pub cores: Vec<Core>,
    pub threads: u32,
    pub smt: bool,
    pub llc_groups: u32,
    pub hybrid: bool,
    /// False with more than 64 logical processors (processor groups).
    pub affinity_supported: bool,
}

impl Topology {
    pub fn new(mut cores: Vec<Core>, single_group: bool) -> Self {
        for c in cores.iter_mut() {
            c.lps.sort_unstable();
        }
        cores.sort_by_key(|c| c.lps.first().copied());
        for (i, c) in cores.iter_mut().enumerate() {
            c.index = i as u32;
        }
        let classes: BTreeSet<u8> = cores.iter().map(|c| c.efficiency_class).collect();
        let caches: BTreeSet<u32> = cores.iter().map(|c| c.llc).collect();
        Topology {
            threads: cores.iter().map(|c| c.lps.len() as u32).sum(),
            smt: cores.iter().any(|c| c.lps.len() > 1),
            llc_groups: caches.len() as u32,
            hybrid: classes.len() > 1,
            affinity_supported: single_group && !cores.is_empty(),
            cores,
        }
    }

    pub fn all(&self) -> Vec<u32> {
        let mut v: Vec<u32> = self.cores.iter().flat_map(|c| c.lps.clone()).collect();
        v.sort_unstable();
        v
    }

    /// Validates a user- or lab-provided selection against this CPU.
    pub fn check(&self, lps: &[u32]) -> Result<(), String> {
        if !self.affinity_supported {
            return Err(
                "Process affinity is only supported on CPUs with up to 64 logical processors."
                    .into(),
            );
        }
        if lps.is_empty() {
            return Err("Select at least one logical processor.".into());
        }
        let all = self.all();
        match lps.iter().find(|l| !all.contains(l)) {
            Some(l) => Err(format!("This CPU has no logical processor {l}.")),
            None => Ok(()),
        }
    }
}

pub fn mask_of(lps: &[u32]) -> u64 {
    lps.iter()
        .filter(|l| **l < 64)
        .fold(0, |m, l| m | (1u64 << l))
}

pub fn lps_of(mask: u64) -> Vec<u32> {
    (0..64).filter(|i| mask >> i & 1 == 1).collect()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub id: String,
    pub label: String,
    pub description: String,
    pub lps: Vec<u32>,
}

pub const DEFAULT_ID: &str = "default";
/// Fewer threads than this starves current game engines.
const MIN_THREADS: usize = 4;

/// Configurations worth measuring on this CPU. The first is always the Windows default.
pub fn candidates(t: &Topology) -> Vec<Candidate> {
    let mut out: Vec<Candidate> = Vec::new();
    let mut add = |id: &str, label: &str, description: &str, mut lps: Vec<u32>| {
        lps.sort_unstable();
        if (id == DEFAULT_ID || lps.len() >= MIN_THREADS) && !out.iter().any(|c| c.lps == lps) {
            out.push(Candidate {
                id: id.into(),
                label: label.into(),
                description: description.into(),
                lps,
            });
        }
    };
    let whole = |f: &dyn Fn(&Core) -> bool| -> Vec<u32> {
        let picked = t.cores.iter().filter(|c| f(c));
        picked.flat_map(|c| c.lps.clone()).collect()
    };
    let first = |f: &dyn Fn(&Core) -> bool| -> Vec<u32> {
        let picked = t.cores.iter().filter(|c| f(c));
        picked.filter_map(|c| c.lps.first().copied()).collect()
    };
    add(
        DEFAULT_ID,
        "Windows default",
        "No restriction. The Windows scheduler may use every logical processor.",
        t.all(),
    );
    if t.affinity_supported {
        if t.hybrid {
            let top = t
                .cores
                .iter()
                .map(|c| c.efficiency_class)
                .max()
                .unwrap_or(0);
            add(
                "performance-cores",
                "Performance cores only",
                "Keeps the game off the efficiency cores.",
                whole(&|c| c.efficiency_class == top),
            );
        }
        if t.llc_groups > 1 {
            let groups: BTreeSet<u32> = t.cores.iter().map(|c| c.llc).collect();
            for (i, g) in groups.iter().enumerate() {
                add(
                    &format!("cache-group-{i}"),
                    &format!("Cache group {i} only"),
                    "Keeps all game threads on cores that share one L3 cache, avoiding cross-cache traffic.",
                    whole(&|c| c.llc == *g),
                );
            }
        }
        if t.smt {
            add(
                "one-thread-per-core",
                "One thread per core",
                "Uses only the first logical processor of each core, so game threads never share a core through SMT.",
                first(&|_| true),
            );
        }
        add(
            "avoid-core-0",
            "Avoid core 0",
            "Leaves the first core to Windows, which often handles device interrupts there.",
            whole(&|c| c.index != 0),
        );
        if t.smt {
            add(
                "one-thread-avoid-core-0",
                "One thread per core, avoid core 0",
                "Combines both restrictions.",
                first(&|c| c.index != 0),
            );
        }
    }
    out
}

/// Interleaved run order. Each round starts one position later, so drift
/// (temperature, shader cache, network) is spread over all configurations.
pub fn schedule(count: usize, repeats: usize) -> Vec<usize> {
    (0..repeats)
        .flat_map(|r| (0..count).map(move |i| (i + r) % count))
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Decision {
    Baseline,
    Better,
    NoDifference,
    RejectedSlower,
    RejectedUnstable,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateResult {
    #[serde(flatten)]
    pub candidate: Candidate,
    pub runs: Vec<FrameStats>,
    pub comparison: Vec<MetricComparison>,
    pub decision: Decision,
    pub reason: String,
}

fn deltas(c: &[MetricComparison], names: &[&str], v: Verdict) -> Vec<String> {
    c.iter()
        .filter(|m| m.verdict == v && names.contains(&m.metric.as_str()))
        .map(|m| format!("{} {:+.1}%", m.metric, m.delta_pct.unwrap_or(0.0)))
        .collect()
}

/// `runs[i]` belongs to `cands[i]`; `cands[0]` is the default. A configuration
/// that failed a run, or got worse in any headline metric, is never
/// recommended. Returns the results and the id of the recommended candidate.
pub fn evaluate(
    cands: &[Candidate],
    runs: Vec<Vec<FrameStats>>,
    failures: &[Option<String>],
    repeats: usize,
) -> (Vec<CandidateResult>, String) {
    const GUARD: [&str; 4] = ["Average FPS", "1% low", "0.1% low", "99th pct frame time"];
    let base = runs.first().cloned().unwrap_or_default();
    let base_refs: Vec<&FrameStats> = base.iter().collect();
    let stutter =
        |r: &[FrameStats]| r.iter().map(|s| s.stutters as f64).sum::<f64>() / r.len().max(1) as f64;
    let mut best: Option<(f64, String)> = None;
    let mut out = Vec::new();
    for (i, (c, r)) in cands.iter().zip(runs).enumerate() {
        let cmp = compare(&base_refs, &r.iter().collect::<Vec<_>>());
        let (decision, reason) = if let Some(f) = failures.get(i).cloned().flatten() {
            (Decision::RejectedUnstable, f)
        } else if i == 0 {
            (Decision::Baseline, "Reference for every comparison.".into())
        } else if r.len() < repeats || base.len() < repeats {
            (
                Decision::RejectedUnstable,
                "Not every run completed, so it was not considered.".into(),
            )
        } else {
            let worse = deltas(&cmp, &GUARD, Verdict::Regressed);
            let better = deltas(&cmp, &GUARD[..2], Verdict::Improved);
            if !worse.is_empty() {
                (
                    Decision::RejectedSlower,
                    format!("Measurably worse: {}.", worse.join(", ")),
                )
            } else if stutter(&r) > stutter(&base) * 2.0 + 5.0 {
                (
                    Decision::RejectedSlower,
                    "Caused clearly more stutters than the default.".into(),
                )
            } else if better.is_empty() {
                (
                    Decision::NoDifference,
                    "No measurable benefit over the Windows default.".into(),
                )
            } else {
                let d = |k: usize| cmp[k].delta_pct.unwrap_or(0.0);
                let score = 0.4 * d(0) + 0.6 * d(1);
                if best.as_ref().is_none_or(|b| score > b.0) {
                    best = Some((score, c.id.clone()));
                }
                (
                    Decision::Better,
                    format!("Measurably better: {}.", better.join(", ")),
                )
            }
        };
        out.push(CandidateResult {
            candidate: c.clone(),
            runs: r,
            comparison: if i == 0 { vec![] } else { cmp },
            decision,
            reason,
        });
    }
    (out, best.map_or(DEFAULT_ID.into(), |b| b.1))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bench::stats_for_tests as st;

    fn topo(
        cores: u32,
        smt: bool,
        llc: impl Fn(u32) -> u32,
        class: impl Fn(u32) -> u8,
    ) -> Topology {
        let n = if smt { 2 } else { 1 };
        Topology::new(
            (0..cores)
                .map(|i| Core {
                    index: 0,
                    lps: (0..n).map(|k| i * n + k).collect(),
                    llc: llc(i),
                    efficiency_class: class(i),
                    scheduling_class: 0,
                })
                .collect(),
            true,
        )
    }

    #[test]
    fn ryzen_8400f_candidates() {
        let t = topo(6, true, |_| 0, |_| 0);
        assert_eq!(
            (t.threads, t.smt, t.llc_groups, t.hybrid),
            (12, true, 1, false)
        );
        let c = candidates(&t);
        let ids: Vec<&str> = c.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(
            ids,
            [
                "default",
                "one-thread-per-core",
                "avoid-core-0",
                "one-thread-avoid-core-0"
            ]
        );
        assert_eq!(c[1].lps, [0, 2, 4, 6, 8, 10]);
        assert_eq!(c[2].lps, (2..12).collect::<Vec<_>>());
        assert_eq!(mask_of(&c[1].lps), 0b0101_0101_0101);
        assert_eq!(lps_of(mask_of(&c[2].lps)), c[2].lps);
    }

    #[test]
    fn dual_ccd_and_hybrid_candidates() {
        let c = candidates(&topo(12, true, |i| i / 6, |_| 0));
        assert!(c
            .iter()
            .any(|c| c.id == "cache-group-1" && c.lps == (12..24).collect::<Vec<_>>()));
        let c = candidates(&topo(8, false, |_| 0, |i| (i < 4) as u8));
        assert!(c
            .iter()
            .any(|c| c.id == "performance-cores" && c.lps == [0, 1, 2, 3]));
    }

    #[test]
    fn tiny_or_unsupported_cpus_only_get_the_default() {
        assert_eq!(candidates(&topo(2, true, |_| 0, |_| 0)).len(), 1);
        let mut t = topo(6, true, |_| 0, |_| 0);
        t.affinity_supported = false;
        assert_eq!(candidates(&t).len(), 1);
        assert!(t.check(&[0]).is_err());
    }

    #[test]
    fn selection_is_validated() {
        let t = topo(6, true, |_| 0, |_| 0);
        assert!(t.check(&[0, 11]).is_ok());
        assert!(t.check(&[]).is_err());
        assert!(t.check(&[12]).is_err());
    }

    #[test]
    fn schedule_is_interleaved_and_balanced() {
        assert_eq!(schedule(3, 3), [0, 1, 2, 1, 2, 0, 2, 0, 1]);
    }

    fn cands(n: usize) -> Vec<Candidate> {
        candidates(&topo(6, true, |_| 0, |_| 0))[..n].to_vec()
    }

    #[test]
    fn recommends_only_measured_improvements() {
        let run = |ms: f64| vec![st(ms), st(ms), st(ms)];
        let (r, best) = evaluate(
            &cands(4),
            vec![run(10.0), run(9.0), run(10.02), run(12.0)],
            &[],
            3,
        );
        assert_eq!(best, "one-thread-per-core");
        assert_eq!(r[0].decision, Decision::Baseline);
        assert_eq!(r[1].decision, Decision::Better);
        assert_eq!(r[2].decision, Decision::NoDifference);
        assert_eq!(r[3].decision, Decision::RejectedSlower);
        let (_, best) = evaluate(&cands(2), vec![run(10.0), run(10.05)], &[], 3);
        assert_eq!(best, DEFAULT_ID);
    }

    #[test]
    fn unstable_configurations_lose_even_when_fast() {
        let run = |ms: f64| vec![st(ms), st(ms)];
        let (r, best) = evaluate(
            &cands(3),
            vec![run(10.0), run(7.0), vec![st(6.0)]],
            &[None, Some("The game closed.".into()), None],
            2,
        );
        assert_eq!(best, DEFAULT_ID);
        assert_eq!(r[1].decision, Decision::RejectedUnstable);
        assert_eq!(r[2].decision, Decision::RejectedUnstable);
    }
}
