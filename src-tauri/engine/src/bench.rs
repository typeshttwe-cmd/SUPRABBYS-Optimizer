//! Frame-time statistics and run comparison (port of `src/engine/benchmark.ts`,
//! JSON-compatible). Nothing here invents data: a difference smaller than the
//! run-to-run noise is reported as noise.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameTimes {
    pub avg: f64,
    pub p50: f64,
    pub p95: f64,
    pub p99: f64,
    pub p999: f64,
    pub max: f64,
    pub stdev: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameStats {
    pub frames: usize,
    pub duration_s: f64,
    pub avg_fps: f64,
    /// Average FPS of the slowest 1% of frames.
    pub low1_fps: f64,
    /// Average FPS of the slowest 0.1% of frames.
    pub low01_fps: f64,
    pub frametime: FrameTimes,
    /// Frames longer than 2x the median.
    pub stutters: usize,
    pub latency_ms: Option<f64>,
    pub latency_source: Option<String>,
    pub cpu_busy_ms: Option<f64>,
    pub gpu_busy_ms: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemUsage {
    pub cpu_avg: Option<f64>,
    pub gpu_avg: Option<f64>,
    #[serde(rename = "ramUsedMBAvg")]
    pub ram_used_mb_avg: Option<f64>,
    pub cpu_temp_max: Option<f64>,
    pub gpu_temp_max: Option<f64>,
    pub samples: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MicroBench {
    pub sleep_requested_ms: f64,
    pub sleep_avg_ms: f64,
    pub sleep_p99_ms: f64,
    pub sleep_max_ms: f64,
    pub iterations: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkRun {
    pub id: String,
    pub name: String,
    pub group: String,
    pub created_at: String,
    /// `etw` (built-in capture), `presentmon` (0.1.x), `import` or `microbench`.
    pub source: String,
    pub application: String,
    pub stats: Option<FrameStats>,
    pub system: Option<SystemUsage>,
    #[serde(default)]
    pub applied_tweaks: Vec<String>,
    #[serde(default)]
    pub frametimes: Vec<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub micro: Option<MicroBench>,
}

#[derive(Debug, Clone, Default)]
pub struct Capture {
    pub application: String,
    pub frametimes: Vec<f64>,
    pub latency: Vec<f64>,
    pub latency_source: Option<String>,
    pub cpu_busy: Vec<f64>,
    pub gpu_busy: Vec<f64>,
}

pub fn mean(a: &[f64]) -> f64 {
    if a.is_empty() {
        0.0
    } else {
        a.iter().sum::<f64>() / a.len() as f64
    }
}

pub fn round(x: f64, digits: i32) -> f64 {
    let k = 10f64.powi(digits);
    (x * k).round() / k
}

/// Nearest-rank percentile of an ascending slice.
pub fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let i = ((p / 100.0) * sorted.len() as f64).ceil() as usize;
    sorted[i.saturating_sub(1).min(sorted.len() - 1)]
}

fn low_fps(asc: &[f64], fraction: f64) -> f64 {
    let n = ((asc.len() as f64 * fraction).floor() as usize).max(1);
    1000.0 / mean(&asc[asc.len() - n..])
}

pub fn frame_stats(cap: &Capture) -> Result<FrameStats, String> {
    let ft = &cap.frametimes;
    if ft.is_empty() {
        return Err("No frames".into());
    }
    let total: f64 = ft.iter().sum();
    let mut asc = ft.clone();
    asc.sort_by(f64::total_cmp);
    let avg = total / ft.len() as f64;
    let var = ft.iter().map(|x| (x - avg).powi(2)).sum::<f64>() / ft.len() as f64;
    let p50 = percentile(&asc, 50.0);
    let opt = |v: &[f64]| (!v.is_empty()).then(|| round(mean(v), 2));
    Ok(FrameStats {
        frames: ft.len(),
        duration_s: round(total / 1000.0, 1),
        // Frames / time, not the mean of instantaneous FPS (which overstates).
        avg_fps: round(ft.len() as f64 * 1000.0 / total, 1),
        low1_fps: round(low_fps(&asc, 0.01), 1),
        low01_fps: round(low_fps(&asc, 0.001), 1),
        frametime: FrameTimes {
            avg: round(avg, 2),
            p50: round(p50, 2),
            p95: round(percentile(&asc, 95.0), 2),
            p99: round(percentile(&asc, 99.0), 2),
            p999: round(percentile(&asc, 99.9), 2),
            max: round(asc[asc.len() - 1], 2),
            stdev: round(var.sqrt(), 2),
        },
        stutters: ft.iter().filter(|x| **x > 2.0 * p50).count(),
        latency_ms: opt(&cap.latency),
        latency_source: (!cap.latency.is_empty())
            .then(|| cap.latency_source.clone())
            .flatten(),
        cpu_busy_ms: opt(&cap.cpu_busy),
        gpu_busy_ms: opt(&cap.gpu_busy),
    })
}

/// Bucketed maximum, so spikes stay visible in the chart.
pub fn downsample(v: &[f64], max: usize) -> Vec<f64> {
    if v.len() <= max {
        return v.iter().map(|x| round(*x, 2)).collect();
    }
    let step = v.len() as f64 / max as f64;
    (0..max)
        .map(|i| {
            let (s, e) = ((i as f64 * step) as usize, ((i + 1) as f64 * step) as usize);
            round(v[s..e.min(v.len())].iter().copied().fold(0.0, f64::max), 2)
        })
        .collect()
}

fn split_csv(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut q = false;
    let mut it = line.chars().peekable();
    while let Some(c) = it.next() {
        match c {
            '"' if q && it.peek() == Some(&'"') => {
                cur.push('"');
                it.next();
            }
            '"' => q = !q,
            ',' if !q => out.push(std::mem::take(&mut cur)),
            _ => cur.push(c),
        }
    }
    out.push(cur);
    out
}

/// Parse a PresentMon (1.x/2.x) or CapFrameX CSV; picks the application with the most frames.
pub fn parse_csv(csv: &str) -> Result<Capture, String> {
    let mut lines = csv
        .trim_start_matches('\u{feff}')
        .lines()
        .filter(|l| !l.trim().is_empty() && !l.starts_with("//"));
    let header: Vec<String> = split_csv(lines.next().ok_or("CSV contains no frames")?)
        .iter()
        .map(|h| h.trim().to_lowercase())
        .collect();
    let col = |n: &str| header.iter().position(|h| h == n);
    let ft = ["msbetweenpresents", "frametime", "msbetweendisplaychange"]
        .iter()
        .find_map(|c| col(c))
        .ok_or("No frame-time column found (expected MsBetweenPresents or FrameTime)")?;
    let app = col("application");
    let lat = [
        ("msclicktophotonlatency", "Click-to-photon"),
        ("clicktophotonlatency", "Click-to-photon"),
        ("mspclatency", "PC latency"),
        ("pclatency", "PC latency"),
        ("displaylatency", "Display latency"),
    ]
    .iter()
    .find_map(|(c, l)| col(c).map(|i| (i, *l)));
    let (cpu, gpu) = (col("cpubusy"), col("gpubusy"));
    let mut apps: Vec<Capture> = Vec::new();
    for line in lines {
        let cells = split_csv(line);
        let num = |i: usize| {
            cells
                .get(i)
                .and_then(|c| c.trim().parse::<f64>().ok())
                .filter(|v| v.is_finite())
        };
        let Some(v) = num(ft).filter(|v| *v > 0.0 && *v <= 5000.0) else {
            continue;
        };
        let name = app
            .and_then(|i| cells.get(i).cloned())
            .unwrap_or_else(|| "capture".into());
        let idx = match apps.iter().position(|a| a.application == name) {
            Some(i) => i,
            None => {
                apps.push(Capture {
                    application: name,
                    latency_source: lat.map(|l| l.1.to_string()),
                    ..Default::default()
                });
                apps.len() - 1
            }
        };
        let c = &mut apps[idx];
        c.frametimes.push(v);
        if let Some(l) = lat.and_then(|(i, _)| num(i)).filter(|v| *v > 0.0) {
            c.latency.push(l);
        }
        if let Some(v) = cpu.and_then(num) {
            c.cpu_busy.push(v);
        }
        if let Some(v) = gpu.and_then(num) {
            c.gpu_busy.push(v);
        }
    }
    apps.into_iter()
        .max_by_key(|a| a.frametimes.len())
        .ok_or_else(|| "CSV contains no valid frames".into())
}

// ─────────────────────────── comparison ───────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Verdict {
    Improved,
    Regressed,
    WithinNoise,
    InsufficientData,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Confidence {
    None,
    Low,
    Medium,
    High,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricComparison {
    pub metric: String,
    pub unit: String,
    pub higher_is_better: bool,
    pub baseline: Option<f64>,
    pub candidate: Option<f64>,
    pub delta_pct: Option<f64>,
    pub noise_pct: Option<f64>,
    pub verdict: Verdict,
    pub confidence: Confidence,
}

type Getter = fn(&FrameStats) -> Option<f64>;
const METRICS: [(&str, &str, bool, Getter); 6] = [
    ("Average FPS", "fps", true, |s| Some(s.avg_fps)),
    ("1% low", "fps", true, |s| Some(s.low1_fps)),
    ("0.1% low", "fps", true, |s| Some(s.low01_fps)),
    ("99th pct frame time", "ms", false, |s| {
        Some(s.frametime.p99)
    }),
    ("Frame time std. dev.", "ms", false, |s| {
        Some(s.frametime.stdev)
    }),
    ("Latency", "ms", false, |s| s.latency_ms),
];

/// Used when a group has a single run: typical run-to-run variance in games.
pub const ASSUMED_NOISE_PCT: f64 = 3.0;
/// Two or three lucky near-identical runs must not produce a zero noise floor.
pub const MIN_NOISE_PCT: f64 = 1.0;

fn cv_pct(xs: &[f64]) -> Option<f64> {
    if xs.len() < 2 {
        return None;
    }
    let mu = mean(xs);
    (mu != 0.0).then(|| {
        (xs.iter().map(|x| (x - mu).powi(2)).sum::<f64>() / (xs.len() - 1) as f64).sqrt() / mu
            * 100.0
    })
}

/// High: 3+ runs on both sides and a noise floor of at most 5%. Medium: 2+ runs
/// on both sides. Low: anything else.
fn confidence(a: usize, b: usize, noise: f64) -> Confidence {
    match a.min(b) {
        0 => Confidence::None,
        1 => Confidence::Low,
        2 => Confidence::Medium,
        _ if noise <= 5.0 => Confidence::High,
        _ => Confidence::Medium,
    }
}

pub fn compare(base: &[&FrameStats], cand: &[&FrameStats]) -> Vec<MetricComparison> {
    METRICS
        .iter()
        .map(|(metric, unit, higher, get)| {
            let a: Vec<f64> = base.iter().filter_map(|s| get(s)).collect();
            let b: Vec<f64> = cand.iter().filter_map(|s| get(s)).collect();
            let mut out = MetricComparison {
                metric: metric.to_string(),
                unit: unit.to_string(),
                higher_is_better: *higher,
                baseline: None,
                candidate: None,
                delta_pct: None,
                noise_pct: None,
                verdict: Verdict::InsufficientData,
                confidence: Confidence::None,
            };
            if a.is_empty() || b.is_empty() {
                return out;
            }
            let (ma, mb) = (mean(&a), mean(&b));
            let measured = [cv_pct(&a), cv_pct(&b)]
                .into_iter()
                .flatten()
                .reduce(f64::max);
            let mut noise = measured.map_or(ASSUMED_NOISE_PCT, |n| (n * 2.0).max(MIN_NOISE_PCT));
            if a.len() < 2 || b.len() < 2 {
                noise = noise.max(ASSUMED_NOISE_PCT);
            }
            let delta = if ma != 0.0 {
                (mb - ma) / ma * 100.0
            } else {
                0.0
            };
            out.baseline = Some(round(ma, 2));
            out.candidate = Some(round(mb, 2));
            out.delta_pct = Some(round(delta, 1));
            out.noise_pct = Some(round(noise, 1));
            out.verdict = if delta.abs() <= noise {
                Verdict::WithinNoise
            } else if (delta > 0.0) == *higher {
                Verdict::Improved
            } else {
                Verdict::Regressed
            };
            out.confidence = confidence(a.len(), b.len(), noise);
            out
        })
        .collect()
}

// ─────────────────────────── export ───────────────────────────

fn csv_cell(s: &str) -> String {
    // A leading formula character would be executed by spreadsheet programs.
    let s = if s.starts_with(['=', '+', '-', '@']) && s.parse::<f64>().is_err() {
        format!("'{s}")
    } else {
        s.to_string()
    };
    if s.contains([',', '"', '\n']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s
    }
}

/// One row per run.
pub fn runs_to_csv(runs: &[BenchmarkRun]) -> String {
    let mut out = String::from("name,group,created,source,application,frames,duration_s,avg_fps,low_1pct_fps,low_0_1pct_fps,frametime_avg_ms,frametime_p50_ms,frametime_p95_ms,frametime_p99_ms,frametime_max_ms,frametime_stdev_ms,stutters,latency_ms,cpu_avg_pct,gpu_avg_pct,ram_used_mb_avg,gpu_temp_max_c,applied_tweaks\n");
    for r in runs {
        let s = r.stats.as_ref();
        let n = |v: Option<f64>| v.map(|v| v.to_string()).unwrap_or_default();
        let y = r.system.as_ref();
        let cells = [
            csv_cell(&r.name),
            csv_cell(&r.group),
            r.created_at.clone(),
            r.source.clone(),
            csv_cell(&r.application),
            s.map(|s| s.frames.to_string()).unwrap_or_default(),
            n(s.map(|s| s.duration_s)),
            n(s.map(|s| s.avg_fps)),
            n(s.map(|s| s.low1_fps)),
            n(s.map(|s| s.low01_fps)),
            n(s.map(|s| s.frametime.avg)),
            n(s.map(|s| s.frametime.p50)),
            n(s.map(|s| s.frametime.p95)),
            n(s.map(|s| s.frametime.p99)),
            n(s.map(|s| s.frametime.max)),
            n(s.map(|s| s.frametime.stdev)),
            s.map(|s| s.stutters.to_string()).unwrap_or_default(),
            n(s.and_then(|s| s.latency_ms)),
            n(y.and_then(|y| y.cpu_avg)),
            n(y.and_then(|y| y.gpu_avg)),
            n(y.and_then(|y| y.ram_used_mb_avg)),
            n(y.and_then(|y| y.gpu_temp_max)),
            csv_cell(&r.applied_tweaks.join(" ")),
        ];
        out.push_str(&cells.join(","));
        out.push('\n');
    }
    out
}

#[cfg(test)]
pub(crate) fn stats_for_tests(avg_ms: f64) -> FrameStats {
    let frametimes: Vec<f64> = (0..2000)
        .map(|i| if i % 100 == 0 { avg_ms * 1.6 } else { avg_ms })
        .collect();
    frame_stats(&Capture {
        frametimes,
        ..Default::default()
    })
    .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stats_use_total_time_and_worst_frames() {
        // 990 frames at 5 ms and 10 at 50 ms: 1000 frames / 5.45 s.
        let mut ft = vec![5.0; 990];
        ft.extend([50.0; 10]);
        let s = frame_stats(&Capture {
            frametimes: ft,
            ..Default::default()
        })
        .unwrap();
        assert_eq!(s.avg_fps, 183.5);
        assert_eq!(s.low1_fps, 20.0);
        assert_eq!(s.low01_fps, 20.0);
        assert_eq!(s.stutters, 10);
        assert_eq!(s.frametime.p99, 5.0);
        assert!(frame_stats(&Capture::default()).is_err());
    }

    #[test]
    fn csv_picks_busiest_app_and_reads_latency() {
        let csv = "Application,FrameTime,ClickToPhotonLatency\n\"a,b.exe\",10,20\ngame.exe,5,NA\ngame.exe,6,30\ngame.exe,-1,3\n";
        let c = parse_csv(csv).unwrap();
        assert_eq!(c.application, "game.exe");
        assert_eq!(c.frametimes, vec![5.0, 6.0]);
        assert_eq!(c.latency, vec![30.0]);
        assert!(parse_csv("foo,bar\n1,2").is_err());
        assert!(parse_csv("").is_err());
    }

    #[test]
    fn small_differences_are_noise_and_confidence_needs_repeats() {
        let (a, b) = (stats_for_tests(10.0), stats_for_tests(9.9));
        let c = &compare(&[&a], &[&b])[0];
        assert_eq!(c.verdict, Verdict::WithinNoise);
        assert_eq!(c.confidence, Confidence::Low);
        let f = stats_for_tests(8.0);
        let c = &compare(&[&a, &a, &a], &[&f, &f, &f])[0];
        assert_eq!(c.verdict, Verdict::Improved);
        assert_eq!(c.confidence, Confidence::High);
        // Identical repeats still leave a 1% floor.
        assert_eq!(c.noise_pct, Some(1.0));
        let c = &compare(&[&f, &f, &f], &[&a, &a, &a])[3];
        assert_eq!(
            (c.metric.as_str(), c.verdict),
            ("99th pct frame time", Verdict::Regressed)
        );
        assert_eq!(compare(&[], &[&a])[0].verdict, Verdict::InsufficientData);
    }

    #[test]
    fn noisy_runs_raise_the_floor() {
        let (a, b, c) = (
            stats_for_tests(10.0),
            stats_for_tests(12.0),
            stats_for_tests(9.0),
        );
        let r = &compare(&[&a, &b, &c], &[&c, &c, &c])[0];
        assert_eq!(r.verdict, Verdict::WithinNoise, "{r:?}");
        assert_eq!(r.confidence, Confidence::Medium);
    }

    #[test]
    fn downsample_keeps_spikes() {
        let mut v = vec![1.0; 5000];
        v[3333] = 99.0;
        let d = downsample(&v, 500);
        assert_eq!(d.len(), 500);
        assert!(d.contains(&99.0));
    }

    #[test]
    fn csv_export_escapes() {
        let r = BenchmarkRun {
            id: "1".into(),
            name: "=cmd,\"x\"".into(),
            group: "g".into(),
            created_at: "t".into(),
            source: "etw".into(),
            application: "a.exe".into(),
            stats: Some(stats_for_tests(10.0)),
            system: None,
            applied_tweaks: vec![],
            frametimes: vec![],
            notes: None,
            micro: None,
        };
        let csv = runs_to_csv(&[r]);
        assert!(csv
            .lines()
            .nth(1)
            .unwrap()
            .starts_with("\"'=cmd,\"\"x\"\"\",g,"));
    }
}
