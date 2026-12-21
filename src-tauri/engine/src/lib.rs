//! SUPRABBYS engine (Rust port of `src/engine`).
//!
//! Every system change is a declarative [`types::TweakAction`]. The engine reads,
//! writes, verifies and restores each action kind generically through the
//! [`executor::Executor`] trait, so it can run against the real system
//! ([`executors::windows::WindowsExecutor`]), a read-real/write-in-memory
//! simulation ([`executors::simulation::SimulationExecutor`]) or a fully
//! in-memory mock used by the tests.
//!
//! JSON field names match the TypeScript engine exactly, so history files and
//! the renderer's API contract stay compatible.

pub mod actions;
pub mod affinity;
pub mod bench;
pub mod compat;
pub mod conflicts;
pub mod engine;
pub mod executor;
pub mod executors;
pub mod history;
pub mod nvsettings;
pub mod serde_util;
pub mod types;

pub use engine::{ApplyOptions, BatchOutcome, TweakEngine};
pub use executor::{ExecError, Executor};
pub use types::*;

/// Load the tweak database exported by `npm run export:data`.
pub fn load_tweaks(json: &str) -> Result<Vec<TweakDefinition>, serde_json::Error> {
    serde_json::from_str(json)
}

/// The tweak database compiled into the binary.
pub const TWEAKS_JSON: &str = include_str!("../../data/tweaks.json");
pub const PROFILES_JSON: &str = include_str!("../../data/profiles.json");
