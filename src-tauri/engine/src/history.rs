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

/// On-disk format shared with the Electron build: `{ "version": 1, "records": [...] }`.
#[derive(serde::Serialize, serde::Deserialize)]
struct HistoryFile {
    version: u32,
    records: Vec<HistoryRecord>,
}

impl HistoryStore for FileHistoryStore {
    fn load(&self) -> Result<Vec<HistoryRecord>, String> {
        let text = match std::fs::read_to_string(&self.path) {
            Ok(s) => s,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
            Err(e) => return Err(format!("Could not read history: {e}")),
        };
        if text.trim().is_empty() {
            return Ok(vec![]);
        }
        if let Ok(f) = serde_json::from_str::<HistoryFile>(&text) {
            return Ok(f.records);
        }
        if let Ok(records) = serde_json::from_str::<Vec<HistoryRecord>>(&text) {
            return Ok(records);
        }
        // Same policy as the Electron build: keep the unreadable file for recovery
        // instead of overwriting it, and refuse to continue with an empty history.
        let backup = self.path.with_extension(format!(
            "json.corrupt-{}",
            chrono::Utc::now().timestamp_millis()
        ));
        let _ = std::fs::copy(&self.path, &backup);
        Err(format!(
            "History file {} could not be read; a copy was saved as {}",
            self.path.display(),
            backup.display()
        ))
    }
    fn save(&self, records: &[HistoryRecord]) -> Result<(), String> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let tmp = self.path.with_extension("json.tmp");
        let body = serde_json::to_string_pretty(&HistoryFile {
            version: 1,
            records: records.to_vec(),
        })
        .map_err(|e| e.to_string())?;
        std::fs::write(&tmp, body).map_err(|e| format!("Could not write history: {e}"))?;
        std::fs::rename(&tmp, &self.path).map_err(|e| format!("Could not replace history: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_store_round_trip_and_electron_format() {
        let dir = std::env::temp_dir().join(format!("suprabbys-hist-{}", std::process::id()));
        let path = dir.join("history.json");
        let store = FileHistoryStore::new(&path);
        assert!(store.load().unwrap().is_empty());
        store.save(&[]).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"version\": 1"));
        std::fs::write(&path, "{\"version\":1,\"records\":[]}").unwrap();
        assert!(store.load().unwrap().is_empty());
        std::fs::write(&path, "{not json").unwrap();
        assert!(
            store.load().is_err(),
            "a corrupt history must not silently become empty"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
