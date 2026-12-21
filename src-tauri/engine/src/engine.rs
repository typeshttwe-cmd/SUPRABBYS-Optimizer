//! TweakEngine: applies, verifies and reverts tweaks with write-ahead snapshots.
//!
//! Guarantees (same as the TypeScript engine):
//!  - The previous state of every action is captured and persisted BEFORE it is changed.
//!  - A tweak is applied atomically: if action N fails, actions 0..N-1 are restored.
//!  - Already-applied tweaks are skipped (unless `force`).
//!  - Incompatible / unsupported tweaks are never applied.
//!  - Irreversible actions (AppX removal) require explicit confirmation.
//!  - Results produced by a simulated executor are always flagged `simulated`.
//!  - Mutating operations are serialized; detection runs in parallel.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, RwLock};

use serde::{Deserialize, Serialize};

use crate::actions::*;
use crate::compat::{check_compatibility, ProfileOs, SystemProfile};
use crate::conflicts::{find_conflicts, Conflict};
use crate::executor::Executor;
use crate::history::HistoryStore;
use crate::types::*;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyOptions {
    #[serde(default)]
    pub batch_id: Option<String>,
    #[serde(default)]
    pub force: bool,
    /// Required for tweaks containing irreversible actions.
    #[serde(default)]
    pub confirm_irreversible: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchOutcome {
    pub batch_id: String,
    pub results: Vec<ApplyResult>,
    pub conflicts: Vec<Conflict>,
}

static ID_COUNTER: AtomicU64 = AtomicU64::new(0);

fn base36(mut n: u64) -> String {
    const D: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".into();
    }
    let mut s = Vec::new();
    while n > 0 {
        s.push(D[(n % 36) as usize]);
        n /= 36;
    }
    s.reverse();
    String::from_utf8(s).unwrap()
}

pub fn new_id(prefix: &str) -> String {
    let ms = chrono::Utc::now().timestamp_millis().max(0) as u64;
    let c = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    let r: u32 = rand::random::<u32>() % (36 * 36 * 36 * 36);
    format!("{prefix}-{}-{}{}", base36(ms), base36(c), base36(r as u64))
}

type Listener = Box<dyn Fn(&LogEntry) + Send + Sync>;

pub struct TweakEngine {
    exec: RwLock<Arc<dyn Executor>>,
    tweaks: Vec<TweakDefinition>,
    by_id: HashMap<String, usize>,
    adhoc: Mutex<HashMap<String, TweakDefinition>>,
    history: Box<dyn HistoryStore>,
    records: Mutex<Option<Vec<HistoryRecord>>>,
    logs: Mutex<VecDeque<LogEntry>>,
    listeners: Mutex<Vec<Listener>>,
    profile: RwLock<SystemProfile>,
    /// Serializes mutating operations (apply / revert / history clear).
    op_lock: Mutex<()>,
}

const MAX_LOGS: usize = 5000;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

impl TweakEngine {
    pub fn new(
        exec: Arc<dyn Executor>,
        tweaks: Vec<TweakDefinition>,
        history: Box<dyn HistoryStore>,
        profile: SystemProfile,
    ) -> Result<Self, String> {
        let mut by_id = HashMap::new();
        for (i, t) in tweaks.iter().enumerate() {
            if by_id.insert(t.id.clone(), i).is_some() {
                return Err(format!("Duplicate tweak id in database: {}", t.id));
            }
        }
        Ok(TweakEngine {
            exec: RwLock::new(exec),
            tweaks,
            by_id,
            adhoc: Mutex::new(HashMap::new()),
            history,
            records: Mutex::new(None),
            logs: Mutex::new(VecDeque::new()),
            listeners: Mutex::new(Vec::new()),
            profile: RwLock::new(profile),
            op_lock: Mutex::new(()),
        })
    }

    pub fn tweaks(&self) -> &[TweakDefinition] {
        &self.tweaks
    }
    pub fn executor(&self) -> Arc<dyn Executor> {
        self.exec.read().unwrap().clone()
    }
    pub fn set_executor(&self, exec: Arc<dyn Executor>) {
        let _g = lock(&self.op_lock);
        let msg = format!(
            "Executor switched to {}{}",
            exec.name(),
            if exec.simulated() {
                " (simulation — no system changes)"
            } else {
                ""
            }
        );
        *self.exec.write().unwrap() = exec;
        self.log(LogLevel::Info, msg, None, None);
    }
    pub fn profile(&self) -> SystemProfile {
        self.profile.read().unwrap().clone()
    }
    pub fn set_profile(&self, p: SystemProfile) {
        *self.profile.write().unwrap() = p;
    }

    pub fn get(&self, id: &str) -> Result<TweakDefinition, String> {
        if let Some(i) = self.by_id.get(id) {
            return Ok(self.tweaks[*i].clone());
        }
        lock(&self.adhoc)
            .get(id)
            .cloned()
            .ok_or_else(|| format!("Unknown tweak: {id}"))
    }

    // ─────────── logging ───────────
    pub fn on_log(&self, f: impl Fn(&LogEntry) + Send + Sync + 'static) {
        lock(&self.listeners).push(Box::new(f));
    }
    pub fn logs(&self) -> Vec<LogEntry> {
        lock(&self.logs).iter().cloned().collect()
    }
    fn log(
        &self,
        level: LogLevel,
        message: impl Into<String>,
        tweak_id: Option<&str>,
        sink: Option<&mut Vec<LogEntry>>,
    ) {
        let e = LogEntry {
            at: now_iso(),
            level,
            tweak_id: tweak_id.map(String::from),
            message: message.into(),
        };
        {
            let mut logs = lock(&self.logs);
            logs.push_back(e.clone());
            while logs.len() > MAX_LOGS {
                logs.pop_front();
            }
        }
        for l in lock(&self.listeners).iter() {
            l(&e);
        }
        if let Some(s) = sink {
            s.push(e);
        }
    }

    // ─────────── history ───────────
    fn records(&self) -> Result<MutexGuard<'_, Option<Vec<HistoryRecord>>>, String> {
        let mut g = lock(&self.records);
        if g.is_none() {
            let loaded = self.history.load()?;
            let mut adhoc = lock(&self.adhoc);
            for r in &loaded {
                if let Some(def) = &r.adhoc {
                    if !self.by_id.contains_key(&def.id) {
                        adhoc.insert(def.id.clone(), def.clone());
                    }
                }
            }
            *g = Some(loaded);
        }
        Ok(g)
    }
    /// Forget the cached history so the next read comes from disk. Needed when
    /// another process (the elevated helper or the UI) has written to it.
    pub fn reload_history(&self) {
        let _g = lock(&self.op_lock);
        *lock(&self.records) = None;
    }
    pub fn history(&self) -> Result<Vec<HistoryRecord>, String> {
        Ok(self.records()?.as_ref().unwrap().clone())
    }
    fn persist(&self, records: &[HistoryRecord]) -> Result<(), String> {
        self.history.save(records)
    }
    /// Update one record and persist the whole history.
    fn update_record(
        &self,
        record_id: &str,
        f: impl FnOnce(&mut HistoryRecord),
    ) -> Result<(), String> {
        let mut g = self.records()?;
        let recs = g.as_mut().unwrap();
        if let Some(r) = recs.iter_mut().find(|r| r.record_id == record_id) {
            f(r);
        }
        self.persist(recs)
    }

    // ─────────── detection ───────────
    pub fn detect(&self, id: &str) -> Result<TweakState, String> {
        let t = self.get(id)?;
        let exec = self.executor();
        let profile = self.profile();
        let compat = check_compatibility(&t.compatibility, &profile);
        let actions: Vec<ActionState> = t
            .actions
            .iter()
            .enumerate()
            .map(|(index, a)| {
                let mut r =
                    read_action(exec.as_ref(), a).unwrap_or_else(|e| ReadResult::error(e.full()));
                // Without elevation many probes fail with access denied. Never report
                // that as "unsupported hardware": it is simply unknown.
                if compat.compatible
                    && !profile.is_admin
                    && !r.supported
                    && matches!(a, TweakAction::PowerShell(_) | TweakAction::Bcd(_))
                    && profile.os != ProfileOs::Unknown
                {
                    r.display = "Error: needs administrator rights to check".into();
                }
                ActionState {
                    index,
                    description: describe_action(a),
                    target: target_text(a),
                    matches: action_matches(a, &r),
                    supported: r.supported,
                    error: r.display.starts_with("Error:").then(|| r.display.clone()),
                    current: r.display,
                }
            })
            .collect();
        Ok(TweakState {
            id: id.to_string(),
            status: status_from(&actions, compat.compatible),
            actions,
            compatible: compat.compatible,
            compatibility_reason: compat.reason.or(compat.caution),
            checked_at: now_iso(),
        })
    }

    /// Detect many tweaks on `concurrency` worker threads; output order matches `ids`.
    pub fn detect_all(
        &self,
        ids: Option<&[String]>,
        concurrency: usize,
    ) -> Vec<Result<TweakState, String>> {
        let all: Vec<String>;
        let ids = match ids {
            Some(x) => x,
            None => {
                all = self.tweaks.iter().map(|t| t.id.clone()).collect();
                &all
            }
        };
        // Let the executor batch the slow PowerShell probes before the parallel reads.
        let scripts: Vec<String> = ids
            .iter()
            .filter_map(|id| self.get(id).ok())
            .flat_map(|t| t.actions.into_iter())
            .filter_map(|a| match a {
                TweakAction::PowerShell(p) => Some(p.detect),
                _ => None,
            })
            .collect();
        if !scripts.is_empty() {
            self.executor().prefetch_ps(&scripts);
        }
        let next = AtomicUsize::new(0);
        let out: Vec<Mutex<Option<Result<TweakState, String>>>> =
            ids.iter().map(|_| Mutex::new(None)).collect();
        std::thread::scope(|s| {
            for _ in 0..concurrency.clamp(1, ids.len().max(1)) {
                s.spawn(|| loop {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    if i >= ids.len() {
                        break;
                    }
                    *lock(&out[i]) = Some(self.detect(&ids[i]));
                });
            }
        });
        out.into_iter()
            .map(|m| m.into_inner().unwrap().unwrap())
            .collect()
    }

    // ─────────── apply ───────────
    pub fn apply(&self, id: &str, opts: &ApplyOptions) -> Result<ApplyResult, String> {
        let _g = lock(&self.op_lock);
        self.apply_inner(id, opts)
    }

    /// Apply a change built at runtime (manager pages); its definition is stored in
    /// the history record so it stays revertible across restarts.
    pub fn apply_adhoc(
        &self,
        def: TweakDefinition,
        opts: &ApplyOptions,
    ) -> Result<ApplyResult, String> {
        if self.by_id.contains_key(&def.id) {
            return Err(format!(
                "Ad-hoc id collides with database tweak: {}",
                def.id
            ));
        }
        let id = def.id.clone();
        lock(&self.adhoc).insert(id.clone(), def);
        self.apply(&id, opts)
    }

    fn apply_inner(&self, id: &str, opts: &ApplyOptions) -> Result<ApplyResult, String> {
        let t = self.get(id)?;
        let exec = self.executor();
        let simulated = exec.simulated();
        let mut log = Vec::new();
        let result = |log: Vec<LogEntry>,
                      ok,
                      status,
                      skipped,
                      error: Option<String>,
                      rolled_back,
                      verified| ApplyResult {
            id: id.to_string(),
            ok,
            status,
            simulated,
            skipped,
            error,
            rolled_back,
            verified,
            log,
        };

        let compat = check_compatibility(&t.compatibility, &self.profile());
        if !compat.compatible {
            self.log(
                LogLevel::Warn,
                format!(
                    "Skipped (incompatible): {}",
                    compat.reason.clone().unwrap_or_default()
                ),
                Some(id),
                Some(&mut log),
            );
            return Ok(result(
                log,
                false,
                TweakStatus::Unsupported,
                Some(SkipReason::Incompatible),
                compat.reason,
                None,
                false,
            ));
        }

        if t.actions.iter().any(|a| !is_reversible(a)) && !opts.confirm_irreversible {
            self.log(
                LogLevel::Warn,
                "Skipped: contains an irreversible action and was not explicitly confirmed",
                Some(id),
                Some(&mut log),
            );
            return Ok(result(
                log,
                false,
                TweakStatus::NotApplied,
                Some(SkipReason::RequiresConfirmation),
                Some("Irreversible change requires confirmation".into()),
                None,
                false,
            ));
        }

        // 1. Read the current state of every action.
        let mut reads = Vec::with_capacity(t.actions.len());
        for a in &t.actions {
            match read_action(exec.as_ref(), a) {
                Ok(r) => reads.push(r),
                Err(e) => {
                    let msg = format!("Could not read current state: {}", e.full());
                    self.log(LogLevel::Error, msg.clone(), Some(id), Some(&mut log));
                    return Ok(result(
                        log,
                        false,
                        TweakStatus::Failed,
                        None,
                        Some(msg),
                        None,
                        false,
                    ));
                }
            }
        }

        let supported: Vec<usize> = (0..t.actions.len())
            .filter(|i| reads[*i].supported)
            .collect();
        if supported.is_empty() {
            self.log(
                LogLevel::Warn,
                "Skipped: no action is supported on this system",
                Some(id),
                Some(&mut log),
            );
            return Ok(result(
                log,
                false,
                TweakStatus::Unsupported,
                Some(SkipReason::Unsupported),
                None,
                None,
                false,
            ));
        }
        let to_change: Vec<usize> = supported
            .iter()
            .copied()
            .filter(|i| !action_matches(&t.actions[*i], &reads[*i]))
            .collect();
        if to_change.is_empty() && !opts.force {
            self.log(
                LogLevel::Info,
                "Already applied — nothing to do",
                Some(id),
                Some(&mut log),
            );
            return Ok(result(
                log,
                true,
                TweakStatus::Applied,
                Some(SkipReason::AlreadyApplied),
                None,
                None,
                true,
            ));
        }
        let indices = if opts.force { supported } else { to_change };

        // 2. Write-ahead snapshot: persisted before anything changes.
        let record = HistoryRecord {
            record_id: new_id("rec"),
            tweak_id: id.to_string(),
            tweak_name: t.name.clone(),
            applied_at: now_iso(),
            batch_id: opts.batch_id.clone().unwrap_or_else(|| new_id("batch")),
            simulated,
            snapshots: indices
                .iter()
                .map(|i| ActionSnapshot {
                    index: *i,
                    previous: reads[*i].value.clone(),
                    captured: true,
                })
                .collect(),
            outcome: Outcome::Pending,
            reverted_at: None,
            error: None,
            adhoc: if self.by_id.contains_key(id) {
                None
            } else {
                Some(t.clone())
            },
        };
        let record_id = record.record_id.clone();
        {
            let mut g = self.records()?;
            let recs = g.as_mut().unwrap();
            recs.push(record);
            if let Err(e) = self.persist(recs) {
                recs.pop();
                let msg = format!("Could not save the snapshot, nothing was changed: {e}");
                self.log(LogLevel::Error, msg.clone(), Some(id), Some(&mut log));
                return Ok(result(
                    log,
                    false,
                    TweakStatus::Failed,
                    None,
                    Some(msg),
                    None,
                    false,
                ));
            }
        }
        let prefix = if simulated { "[SIMULATION] " } else { "" };
        let n = indices.len();
        self.log(
            LogLevel::Info,
            format!(
                "{prefix}Applying \"{}\" ({n} change{})",
                t.name,
                if n == 1 { "" } else { "s" }
            ),
            Some(id),
            Some(&mut log),
        );

        // 3. Apply sequentially; on failure roll back what was done.
        let mut done: Vec<usize> = Vec::new();
        for &i in &indices {
            let a = &t.actions[i];
            match apply_action(exec.as_ref(), a, &reads[i]) {
                Ok(()) => {
                    done.push(i);
                    self.log(
                        LogLevel::Debug,
                        format!("✓ {}", describe_action(a)),
                        Some(id),
                        Some(&mut log),
                    );
                }
                Err(e) => {
                    let msg = format!("{} failed: {}", describe_action(a), e.full());
                    self.log(LogLevel::Error, msg.clone(), Some(id), Some(&mut log));
                    let mut rolled_back = Vec::new();
                    for &j in done.iter().rev() {
                        match restore_action(exec.as_ref(), &t.actions[j], &reads[j].value) {
                            Ok(()) => rolled_back.push(j),
                            Err(re) => self.log(
                                LogLevel::Error,
                                format!("Rollback of action {j} failed: {}", re.full()),
                                Some(id),
                                Some(&mut log),
                            ),
                        }
                    }
                    if !rolled_back.is_empty() {
                        self.log(
                            LogLevel::Warn,
                            format!("Rolled back {} earlier change(s)", rolled_back.len()),
                            Some(id),
                            Some(&mut log),
                        );
                    }
                    let all_back = rolled_back.len() == done.len();
                    let m = msg.clone();
                    self.update_record(&record_id, |r| {
                        r.outcome = if all_back {
                            Outcome::Failed
                        } else {
                            Outcome::RevertFailed
                        };
                        r.error = Some(m);
                    })?;
                    return Ok(result(
                        log,
                        false,
                        TweakStatus::Failed,
                        None,
                        Some(msg),
                        Some(rolled_back),
                        false,
                    ));
                }
            }
        }

        // 4. Verify by reading back.
        let state = self.detect(id)?;
        let verified = indices
            .iter()
            .all(|i| state.actions.get(*i).is_some_and(|a| a.matches));
        self.update_record(&record_id, |r| {
            r.outcome = Outcome::Applied;
            if !verified {
                r.error = Some("Verification mismatch after apply".into());
            }
        })?;
        if verified {
            self.log(
                LogLevel::Info,
                format!("{prefix}Applied and verified"),
                Some(id),
                Some(&mut log),
            );
        } else {
            self.log(
                LogLevel::Warn,
                "Applied, but read-back verification did not match (a policy or driver may override this value)",
                Some(id),
                Some(&mut log),
            );
        }
        Ok(result(
            log,
            verified,
            if verified {
                TweakStatus::Applied
            } else {
                TweakStatus::Failed
            },
            None,
            (!verified).then(|| "Verification failed".to_string()),
            None,
            verified,
        ))
    }

    pub fn apply_many(&self, ids: &[String], opts: &ApplyOptions) -> BatchOutcome {
        let batch_id = new_id("batch");
        let conflicts = self.conflicts(ids);
        self.log(
            LogLevel::Info,
            format!("Batch {batch_id}: applying {} tweak(s)", ids.len()),
            None,
            None,
        );
        let simulated = self.executor().simulated();
        let mut results = Vec::new();
        for id in ids {
            let o = ApplyOptions {
                batch_id: Some(batch_id.clone()),
                ..opts.clone()
            };
            results.push(self.apply(id, &o).unwrap_or_else(|e| ApplyResult {
                id: id.clone(),
                ok: false,
                status: TweakStatus::Failed,
                simulated,
                skipped: None,
                error: Some(e),
                rolled_back: None,
                verified: false,
                log: vec![],
            }));
        }
        let ok = results
            .iter()
            .filter(|r| r.ok && r.skipped.is_none())
            .count();
        let skipped = results.iter().filter(|r| r.skipped.is_some()).count();
        let failed = results
            .iter()
            .filter(|r| !r.ok && r.skipped.is_none())
            .count();
        self.log(
            LogLevel::Info,
            format!("Batch {batch_id}: {ok} applied, {skipped} skipped, {failed} failed"),
            None,
            None,
        );
        BatchOutcome {
            batch_id,
            results,
            conflicts,
        }
    }

    // ─────────── revert ───────────
    pub fn revert(&self, id: &str) -> Result<RevertResult, String> {
        let _g = lock(&self.op_lock);
        self.revert_inner(id, None)
    }

    fn revert_inner(&self, id: &str, record_id: Option<&str>) -> Result<RevertResult, String> {
        let records = self.history()?; // also restores ad-hoc definitions after a restart
        let t = self.get(id)?;
        let exec = self.executor();
        let simulated = exec.simulated();
        let mut log = Vec::new();
        let rec = match record_id {
            Some(rid) => records.iter().find(|r| r.record_id == rid).cloned(),
            None => records
                .iter()
                .rev()
                .find(|r| {
                    r.tweak_id == id
                        && r.simulated == simulated
                        && matches!(r.outcome, Outcome::Applied | Outcome::RevertFailed)
                })
                .cloned(),
        };

        let mut errors: Vec<String> = Vec::new();
        let mut used_defaults = false;
        let prefix = if simulated { "[SIMULATION] " } else { "" };
        if let Some(rec) = rec {
            self.log(
                LogLevel::Info,
                format!(
                    "{prefix}Reverting \"{}\" from snapshot {}",
                    t.name, rec.record_id
                ),
                Some(id),
                Some(&mut log),
            );
            for s in rec.snapshots.iter().rev() {
                let Some(a) = t.actions.get(s.index) else {
                    continue;
                };
                match restore_action(exec.as_ref(), a, &s.previous) {
                    Ok(()) => self.log(
                        LogLevel::Debug,
                        format!("↺ restored: {}", describe_action(a)),
                        Some(id),
                        Some(&mut log),
                    ),
                    Err(e) => {
                        errors.push(e.full());
                        self.log(
                            LogLevel::Error,
                            format!("Restore failed: {}", e.full()),
                            Some(id),
                            Some(&mut log),
                        );
                    }
                }
            }
            let errs = errors.clone();
            self.update_record(&rec.record_id, |r| {
                r.outcome = if errs.is_empty() {
                    Outcome::Reverted
                } else {
                    Outcome::RevertFailed
                };
                r.reverted_at = Some(now_iso());
                if !errs.is_empty() {
                    r.error = Some(errs.join("; "));
                }
            })?;
        } else {
            self.log(
                LogLevel::Info,
                format!(
                    "No snapshot for \"{}\" — restoring Windows defaults",
                    t.name
                ),
                Some(id),
                Some(&mut log),
            );
            used_defaults = true;
            for a in t.actions.iter().rev() {
                match read_action(exec.as_ref(), a) {
                    Ok(r) if !r.supported => continue,
                    Ok(_) => match restore_default(exec.as_ref(), a) {
                        Ok(true) => {}
                        Ok(false) => {
                            errors.push(format!("No known default for: {}", describe_action(a)))
                        }
                        Err(e) => errors.push(e.full()),
                    },
                    Err(e) => errors.push(e.full()),
                }
            }
            for e in &errors {
                self.log(LogLevel::Warn, e.clone(), Some(id), Some(&mut log));
            }
        }
        Ok(RevertResult {
            id: id.to_string(),
            ok: errors.is_empty(),
            simulated,
            used_defaults,
            error: (!errors.is_empty()).then(|| errors.join("; ")),
            log,
        })
    }

    /// Revert every still-applied record of a batch (newest first).
    pub fn revert_batch(&self, batch_id: &str) -> Result<Vec<RevertResult>, String> {
        let _g = lock(&self.op_lock);
        let recs: Vec<HistoryRecord> = self
            .history()?
            .into_iter()
            .filter(|r| r.batch_id == batch_id && r.outcome == Outcome::Applied)
            .rev()
            .collect();
        recs.iter()
            .map(|r| self.revert_inner(&r.tweak_id, Some(&r.record_id)))
            .collect()
    }

    /// Revert all applied records for the current executor mode (newest first).
    pub fn revert_all(&self) -> Result<Vec<RevertResult>, String> {
        let _g = lock(&self.op_lock);
        let simulated = self.executor().simulated();
        let recs: Vec<HistoryRecord> = self
            .history()?
            .into_iter()
            .filter(|r| r.outcome == Outcome::Applied && r.simulated == simulated)
            .rev()
            .collect();
        recs.iter()
            .map(|r| self.revert_inner(&r.tweak_id, Some(&r.record_id)))
            .collect()
    }

    pub fn clear_simulated_history(&self) -> Result<(), String> {
        let _g = lock(&self.op_lock);
        let mut g = self.records()?;
        let recs = g.as_mut().unwrap();
        recs.retain(|r| !r.simulated);
        self.persist(recs)
    }

    pub fn conflicts(&self, ids: &[String]) -> Vec<Conflict> {
        let defs: Vec<TweakDefinition> = ids.iter().filter_map(|id| self.get(id).ok()).collect();
        let refs: Vec<&TweakDefinition> = defs.iter().collect();
        find_conflicts(&refs)
    }
}

fn status_from(actions: &[ActionState], compatible: bool) -> TweakStatus {
    let supported: Vec<&ActionState> = actions.iter().filter(|a| a.supported).collect();
    if supported.is_empty() {
        return if actions.iter().any(|a| a.error.is_some()) {
            TweakStatus::Unknown
        } else {
            TweakStatus::Unsupported
        };
    }
    if !compatible {
        return TweakStatus::Unsupported;
    }
    let matched = supported.iter().filter(|a| a.matches).count();
    if matched == supported.len() {
        TweakStatus::Applied
    } else if matched == 0 {
        TweakStatus::NotApplied
    } else {
        TweakStatus::Partial
    }
}
