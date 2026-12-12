//! Persistent store for applied-tweak snapshots (write-ahead).

use std::path::PathBuf;
use std::sync::Mutex;

use crate::types::HistoryRecord;

pub trait HistoryStore: Send + Sync {
    fn load(&self) -> Result<Vec<HistoryRecord>, String>;
    fn save(&self, records: &[HistoryRecord]) -> Result<(), String>;
}

#[derive(Default)]
pub struct MemoryHistoryStore {
    pub records: Mutex<Vec<HistoryRecord>>,
    pub saves: Mutex<usize>,
}

impl HistoryStore for MemoryHistoryStore {
    fn load(&self) -> Result<Vec<HistoryRecord>, String> {
        Ok(self.records.lock().unwrap().clone())
    }
    fn save(&self, records: &[HistoryRecord]) -> Result<(), String> {
        *self.saves.lock().unwrap() += 1;
        *self.records.lock().unwrap() = records.to_vec();
        Ok(())
    }
}

/// JSON file store. Writes go to a temp file that is then renamed over the
/// original, so a crash mid-write never leaves a truncated history.
pub struct FileHistoryStore {
    path: PathBuf,
}

impl FileHistoryStore {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        FileHistoryStore { path: path.into() }
    }
}

impl HistoryStore for FileHistoryStore {
    fn load(&self) -> Result<Vec<HistoryRecord>, String> {
        match std::fs::read_to_string(&self.path) {
            Ok(s) if s.trim().is_empty() => Ok(vec![]),
            Ok(s) => serde_json::from_str(&s).map_err(|e| format!("History file is corrupt ({}): {e}", self.path.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
            Err(e) => Err(format!("Could not read history: {e}")),
        }
    }
    fn save(&self, records: &[HistoryRecord]) -> Result<(), String> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let tmp = self.path.with_extension("json.tmp");
        let body = serde_json::to_string_pretty(records).map_err(|e| e.to_string())?;
        std::fs::write(&tmp, body).map_err(|e| format!("Could not write history: {e}"))?;
        std::fs::rename(&tmp, &self.path).map_err(|e| format!("Could not replace history: {e}"))
    }
}
