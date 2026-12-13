//! Read-only detection of the whole database on this machine.
//! The Windows executor is wrapped in the simulator, so nothing can be written.
//!
//!   cargo run --release --example detect_real

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Instant;

use suprabbys_engine::compat::{ProfileCpu, ProfileOs, SystemProfile};
use suprabbys_engine::executors::simulation::SimulationExecutor;
use suprabbys_engine::executors::windows::WindowsExecutor;
use suprabbys_engine::history::MemoryHistoryStore;
use suprabbys_engine::*;

fn main() {
    let tweaks = load_tweaks(TWEAKS_JSON).expect("database");
    let sim = Arc::new(SimulationExecutor::new(
        Arc::new(WindowsExecutor::new()),
        &tweaks,
    ));
    let profile = SystemProfile {
        os: ProfileOs::Win11,
        build: 26200,
        cpu_vendor: ProfileCpu::Other,
        ..Default::default()
    };
    let engine = TweakEngine::new(
        sim,
        tweaks,
        Box::new(MemoryHistoryStore::default()),
        profile,
    )
    .unwrap();

    let threads: usize = std::env::args()
        .nth(1)
        .and_then(|a| a.parse().ok())
        .unwrap_or(8);
    let t0 = Instant::now();
    let states = engine.detect_all(None, threads);
    let elapsed = t0.elapsed();

    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for s in states.iter().flatten() {
        *counts
            .entry(
                serde_json::to_value(s.status)
                    .unwrap()
                    .as_str()
                    .unwrap()
                    .to_string(),
            )
            .or_default() += 1;
    }
    println!(
        "{} tweaks detected in {:.1}s on {threads} threads",
        states.len(),
        elapsed.as_secs_f64()
    );
    for (k, v) in counts {
        println!("  {k:<12} {v}");
    }

    if std::env::args().any(|a| a == "--slowest") {
        let mut times: Vec<(f64, String, String)> = engine
            .tweaks()
            .iter()
            .map(|t| {
                let s = Instant::now();
                let _ = engine.detect(&t.id);
                let kinds: Vec<&str> = t.actions.iter().map(|a| a.kind()).collect();
                (s.elapsed().as_secs_f64(), t.id.clone(), kinds.join(","))
            })
            .collect();
        let total: f64 = times.iter().map(|x| x.0).sum();
        times.sort_by(|a, b| b.0.total_cmp(&a.0));
        println!("sequential total {total:.1}s; slowest:");
        for (s, id, k) in times.iter().take(12) {
            println!("  {s:>6.2}s  {id}  [{k}]");
        }
        let mut by_kind: BTreeMap<String, (f64, usize)> = BTreeMap::new();
        for (s, _, k) in &times {
            let e = by_kind.entry(k.clone()).or_default();
            e.0 += s;
            e.1 += 1;
        }
        for (k, (s, n)) in by_kind {
            println!("  kind {k:<40} {n:>3} tweaks {s:>6.1}s");
        }
    }
}
