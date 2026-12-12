---
name: performance-benchmarking
description: How SUPRABBYS measures performance — PresentMon/CapFrameX CSV parsing, frame-time statistics (average FPS, 1%/0.1% lows, percentiles, stutter), latency columns, the timer-precision micro-benchmark, noise-aware baseline-vs-after comparison, live monitor counters, and benchmark methodology to give users. Use when changing src/engine/benchmark.ts, src/engine/monitor.ts, the Benchmarking page or report, or when explaining results.
---

# Performance benchmarking

SUPRABBYS never promises gains. It gives users a way to **measure** whether a change helped on their hardware, and to tell a real difference from noise.

## Inputs

- **PresentMon** (Intel, open source). SUPRABBYS does not bundle or download it; the user sets the path in Settings. `runPresentMon` tries 2.x flags (`--process_name --output_file --timed --terminate_after_timed --stop_existing_session --no_console_stats`) and falls back to 1.x (`-process_name -output_file -timed -terminate_after_timed`). Capture needs elevation (ETW).
- **CSV import**: PresentMon 1.x/2.x, CapFrameX and compatible formats. Column detection is case-insensitive:
  - frame time: `MsBetweenPresents` → `FrameTime` → `MsBetweenDisplayChange`
  - latency: `MsClickToPhotonLatency`, `ClickToPhotonLatency`, `MsPCLatency`, `PCLatency`, `DisplayLatency` (first present wins, labelled by source)
  - CPU/GPU busy (2.x): averaged when present
  - rows with non-finite or ≤ 0 frame times are dropped. The application column picks the most frequent process.

## Statistics (computeFrameStats)

- **Average FPS = frames / total time** (sum of frame times). *Not* the mean of per-frame FPS, which overweights fast frames.
- **1% low / 0.1% low** = average FPS of the slowest 1% / 0.1% of frames (sorted by frame time, at least one frame). This is the CapFrameX-style definition. Some tools report the 99th-percentile FPS instead; the report labels the method.
- Percentiles p50/p95/p99/p99.9 use nearest-rank on frame times. Also max and standard deviation.
- **Stutters** = frames longer than 2× the median frame time.
- Frame-time series are down-sampled to ≤ 2000 points keeping the **max per bucket**, so spikes survive in charts.

## Comparison (compareRuns)

Runs are grouped ("Baseline", "After Competitive profile"…). For each metric:

- delta % = (mean(candidate) − mean(baseline)) / mean(baseline)
- noise floor = 2 × max coefficient of variation across the groups when either has ≥ 2 runs; otherwise an assumed 3% (typical run-to-run variance in games)
- verdict: `within-noise` if |delta| ≤ noise, else `improved`/`regressed` by the metric's direction. `insufficient-data` if either side lacks the metric.

Never report "improved" for a change inside the noise floor. Never extrapolate a percentage to other games or systems.

## Methodology to tell users

1. Same scene, same settings, same resolution, same duration (≥ 60 s), and the game in the same state (shaders compiled; do a warm-up run).
2. Close overlays and background downloads. Keep temperatures comparable (let the system cool between runs).
3. Record **3+ runs per group**, so the noise floor is measured rather than assumed.
4. Change one thing at a time when you want to attribute an effect.
5. Restart before the "after" runs if any applied tweak needs it (the title bar shows "Restart pending").

## Timer-precision micro-benchmark

Requests 300 × 1 ms waits (`Atomics.wait`) and reports avg/p99/max actual duration. On default Windows 11 unelevated processes typically see ~1–2 ms. It reflects timer-resolution settings (`GlobalTimerResolutionRequests`, power plan), not game FPS. In the browser preview `setTimeout` clamping makes the numbers meaningless, which is expected.

## Live monitor (src/engine/monitor.ts)

- One persistent PowerShell process samples **raw** CIM performance classes (`Win32_PerfRawData_*`) every ~850 ms. The formatted classes cost ~270 ms each; the raw ones ~20 ms. Rates are computed from 64-bit counter deltas with BigInt (`computeRates`).
- CPU usage and clock come from `PerfOS_Processor` and `ProcessorInformation` raw counter deltas (`computeRates`).
- GPU usage from the 3D-engine running-time deltas (`GPUPerformanceCounters_GPUEngine`); VRAM used from `GPUAdapterMemory`.
- NVIDIA: `nvidia-smi --query-gpu=temperature.gpu,clocks.gr,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits` every 1 s (`parseNvidiaSmi`); its utilization overrides the CIM GPU figure when available.
- CPU temperature comes from ACPI thermal zones, which many desktop boards don't expose. Show "—" rather than a fake value.
- History is capped at 600 samples; benchmark runs store a usage summary (avg CPU/GPU, max temps).
