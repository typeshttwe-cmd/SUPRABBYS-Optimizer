//! Engine safety tests (ported from tests/engine/engine.test.ts) plus database checks.

use std::collections::HashSet;
use std::sync::Arc;

use serde_json::json;
use suprabbys_engine::compat::{ProfileCpu, ProfileOs, SystemProfile};
use suprabbys_engine::executor::*;
use suprabbys_engine::executors::mock::MockExecutor;
use suprabbys_engine::executors::simulation::SimulationExecutor;
use suprabbys_engine::history::{HistoryStore, MemoryHistoryStore};
use suprabbys_engine::*;

const KEY: &str = r"HKLM\SYSTEM\CurrentControlSet\Control\PriorityControl";

fn dword(n: i64) -> RegValue {
    RegValue {
        reg_type: RegType::Dword,
        data: RegData::Number(n),
    }
}

fn reg_action(name: &str, value: i64, default: Option<Option<i64>>) -> TweakAction {
    TweakAction::Registry(RegistryAction {
        path: KEY.into(),
        name: name.into(),
        reg_type: RegType::Dword,
        value: Some(RegData::Number(value)),
        delete: None,
        default_value: default.map(|d| d.map(RegData::Number)),
    })
}

fn tweak(id: &str, actions: Vec<TweakAction>) -> TweakDefinition {
    TweakDefinition {
        id: id.into(),
        name: format!("Tweak {id}"),
        description: "d".into(),
        technical: "t".into(),
        category: Category::Cpu,
        subcategory: "s".into(),
        impact: Impact::Low,
        risk: Risk::Low,
        restart: RestartRequirement::None,
        compatibility: Compatibility::default(),
        tags: vec![],
        actions,
        conflicts: None,
        warning: None,
        references: None,
    }
}

fn admin_profile() -> SystemProfile {
    SystemProfile {
        os: ProfileOs::Win11,
        build: 26200,
        cpu_vendor: ProfileCpu::Amd,
        gpu_vendors: vec![Vendor::Nvidia],
        has_battery: false,
        system_disk_ssd: Some(true),
        is_admin: true,
    }
}

struct Shared(Arc<MemoryHistoryStore>);
impl HistoryStore for Shared {
    fn load(&self) -> Result<Vec<HistoryRecord>, String> {
        self.0.load()
    }
    fn save(&self, r: &[HistoryRecord]) -> Result<(), String> {
        self.0.save(r)
    }
}

fn setup(
    tweaks: Vec<TweakDefinition>,
) -> (TweakEngine, Arc<MockExecutor>, Arc<MemoryHistoryStore>) {
    let mock = Arc::new(MockExecutor::new());
    let store = Arc::new(MemoryHistoryStore::default());
    let engine = TweakEngine::new(
        mock.clone(),
        tweaks,
        Box::new(Shared(store.clone())),
        admin_profile(),
    )
    .unwrap();
    (engine, mock, store)
}

#[test]
fn apply_snapshots_verifies_and_reverts() {
    let (e, m, store) = setup(vec![tweak(
        "a",
        vec![reg_action("Win32PrioritySeparation", 38, Some(Some(2)))],
    )]);
    m.set_reg(KEY, "Win32PrioritySeparation", dword(2));

    assert_eq!(e.detect("a").unwrap().status, TweakStatus::NotApplied);
    let r = e.apply("a", &ApplyOptions::default()).unwrap();
    assert!(r.ok && r.verified && r.simulated, "{r:?}");
    assert_eq!(m.get_reg(KEY, "Win32PrioritySeparation"), Some(dword(38)));

    let h = store.load().unwrap();
    assert_eq!(h.len(), 1);
    assert_eq!(h[0].outcome, Outcome::Applied);
    assert_eq!(
        h[0].snapshots[0].previous,
        json!({ "type": "REG_DWORD", "data": 2 })
    );

    let rv = e.revert("a").unwrap();
    assert!(rv.ok && !rv.used_defaults);
    assert_eq!(m.get_reg(KEY, "Win32PrioritySeparation"), Some(dword(2)));
    assert_eq!(store.load().unwrap()[0].outcome, Outcome::Reverted);
}

#[test]
fn snapshot_is_persisted_before_the_change() {
    let (e, m, store) = setup(vec![tweak("a", vec![reg_action("X", 1, None)])]);
    let store2 = store.clone();
    // When the write happens, the pending record must already be on "disk".
    m.set_ps_handler(|_, _| PsResult::default());
    m.fail_on("regWrite");
    let r = e.apply("a", &ApplyOptions::default()).unwrap();
    assert!(!r.ok);
    let h = store2.load().unwrap();
    assert_eq!(
        h.len(),
        1,
        "write-ahead record must exist even though the write failed"
    );
    assert_eq!(h[0].outcome, Outcome::Failed);
}

#[test]
fn failure_rolls_back_earlier_actions() {
    let (e, m, store) = setup(vec![tweak(
        "a",
        vec![reg_action("One", 1, None), reg_action("Two", 2, None)],
    )]);
    m.set_reg(KEY, "One", dword(0));
    m.fail_on("regWrite HKLM\\SYSTEM\\CurrentControlSet\\Control\\PriorityControl\\Two");
    let r = e.apply("a", &ApplyOptions::default()).unwrap();
    assert!(!r.ok);
    assert_eq!(r.status, TweakStatus::Failed);
    assert_eq!(r.rolled_back, Some(vec![0]));
    assert_eq!(
        m.get_reg(KEY, "One"),
        Some(dword(0)),
        "first action restored"
    );
    assert_eq!(store.load().unwrap()[0].outcome, Outcome::Failed);
}

#[test]
fn already_applied_is_skipped_without_writing() {
    let (e, m, store) = setup(vec![tweak("a", vec![reg_action("X", 5, None)])]);
    m.set_reg(KEY, "X", dword(5));
    let r = e.apply("a", &ApplyOptions::default()).unwrap();
    assert_eq!(r.skipped, Some(SkipReason::AlreadyApplied));
    assert!(!m.calls().iter().any(|c| c.starts_with("regWrite")));
    assert!(store.load().unwrap().is_empty());
}

#[test]
fn absent_value_reverts_to_deleted() {
    let (e, m, _) = setup(vec![tweak("a", vec![reg_action("New", 1, None)])]);
    e.apply("a", &ApplyOptions::default()).unwrap();
    assert!(m.get_reg(KEY, "New").is_some());
    e.revert("a").unwrap();
    assert!(m.get_reg(KEY, "New").is_none());
}

#[test]
fn irreversible_requires_confirmation() {
    let appx = TweakAction::Appx(AppxAction {
        package: "Microsoft.BingNews".into(),
        reinstall_hint: "Microsoft News".into(),
    });
    let (e, m, _) = setup(vec![tweak("x", vec![appx])]);
    m.add_appx("Microsoft.BingNews");
    let r = e.apply("x", &ApplyOptions::default()).unwrap();
    assert_eq!(r.skipped, Some(SkipReason::RequiresConfirmation));
    assert!(!m.calls().iter().any(|c| c.starts_with("appxRemove")));
    let r = e
        .apply(
            "x",
            &ApplyOptions {
                confirm_irreversible: true,
                ..Default::default()
            },
        )
        .unwrap();
    assert!(r.ok);
    let rv = e.revert("x").unwrap();
    assert!(!rv.ok, "AppX removal must not claim to be reverted");
}

#[test]
fn incompatible_is_never_applied() {
    let mut t = tweak("a", vec![reg_action("X", 1, None)]);
    t.compatibility.gpu_vendor = Some(vec![Vendor::Amd]);
    let (e, m, _) = setup(vec![t]);
    let r = e.apply("a", &ApplyOptions::default()).unwrap();
    assert_eq!(r.skipped, Some(SkipReason::Incompatible));
    assert!(m.calls().is_empty());
}

#[test]
fn revert_without_snapshot_uses_defaults() {
    let (e, m, _) = setup(vec![tweak(
        "a",
        vec![
            reg_action("X", 1, Some(None)),
            reg_action("Y", 1, Some(Some(7))),
        ],
    )]);
    m.set_reg(KEY, "X", dword(1));
    m.set_reg(KEY, "Y", dword(1));
    let r = e.revert("a").unwrap();
    assert!(r.ok && r.used_defaults);
    assert!(m.get_reg(KEY, "X").is_none());
    assert_eq!(m.get_reg(KEY, "Y"), Some(dword(7)));
}

#[test]
fn batch_and_revert_all() {
    let (e, m, _) = setup(vec![
        tweak("a", vec![reg_action("A", 1, None)]),
        tweak("b", vec![reg_action("B", 1, None)]),
    ]);
    m.set_reg(KEY, "A", dword(0));
    m.set_reg(KEY, "B", dword(0));
    let out = e.apply_many(&["a".into(), "b".into()], &ApplyOptions::default());
    assert!(out.results.iter().all(|r| r.ok));
    let rv = e.revert_batch(&out.batch_id).unwrap();
    assert_eq!(rv.len(), 2);
    assert_eq!(m.get_reg(KEY, "A"), Some(dword(0)));
    e.apply("a", &ApplyOptions::default()).unwrap();
    assert_eq!(e.revert_all().unwrap().len(), 1);
    assert_eq!(m.get_reg(KEY, "A"), Some(dword(0)));
}

#[test]
fn service_stop_and_restore_running() {
    let svc = TweakAction::Service(ServiceAction {
        name: "DiagTrack".into(),
        start_type: ServiceStartType::Disabled,
        stop: Some(true),
        default_start_type: Some(ServiceStartType::Automatic),
    });
    let (e, m, _) = setup(vec![tweak("s", vec![svc])]);
    m.add_service(
        "DiagTrack",
        ServiceStartType::Automatic,
        ServiceStatus::Running,
    );
    assert!(e.apply("s", &ApplyOptions::default()).unwrap().ok);
    assert!(m.calls().iter().any(|c| c == "serviceStop DiagTrack"));
    e.revert("s").unwrap();
    let s = m.service_get("DiagTrack").unwrap().unwrap();
    assert_eq!(s.start_type, ServiceStartType::Automatic);
    assert_eq!(s.status, ServiceStatus::Running);
}

#[test]
fn unsupported_and_admin_unknown_statuses() {
    let ps = TweakAction::PowerShell(PowerShellAction {
        label: "x".into(),
        detect: "detect".into(),
        apply: "apply".into(),
        revert: "revert".into(),
        expected: "on".into(),
        unsupported_when: Some("na".into()),
    });
    let (e, m, _) = setup(vec![tweak("p", vec![ps])]);
    m.set_ps("detect", "na");
    assert_eq!(e.detect("p").unwrap().status, TweakStatus::Unsupported);

    // Not elevated + failing probe → Unknown with an admin hint, never "unsupported hardware".
    e.set_profile(SystemProfile {
        is_admin: false,
        ..admin_profile()
    });
    m.st().ps.clear();
    let st = e.detect("p").unwrap();
    assert_eq!(st.status, TweakStatus::Unknown);
    assert!(st.actions[0].current.contains("administrator"));
}

#[test]
fn simulation_never_runs_mutating_scripts_or_writes() {
    let tweaks = vec![tweak(
        "p",
        vec![TweakAction::PowerShell(PowerShellAction {
            label: "x".into(),
            detect: "detect".into(),
            apply: "apply".into(),
            revert: "revert".into(),
            expected: "on".into(),
            unsupported_when: None,
        })],
    )];
    let base = Arc::new(MockExecutor {
        live: true,
        ..Default::default()
    });
    base.set_ps("detect", "off");
    let sim = Arc::new(SimulationExecutor::new(base.clone(), &tweaks));
    let e = TweakEngine::new(
        sim.clone(),
        tweaks,
        Box::new(MemoryHistoryStore::default()),
        admin_profile(),
    )
    .unwrap();

    let r = e.apply("p", &ApplyOptions::default()).unwrap();
    assert!(r.ok && r.simulated);
    assert_eq!(e.detect("p").unwrap().status, TweakStatus::Applied);
    assert!(
        base.calls().iter().all(|c| c == "ps detect"),
        "only the read-only detect reached the base: {:?}",
        base.calls()
    );

    e.revert("p").unwrap();
    assert_eq!(e.detect("p").unwrap().status, TweakStatus::NotApplied);

    sim.reg_write(KEY, "X", &dword(1)).unwrap();
    assert!(base.get_reg(KEY, "X").is_none());
    assert_eq!(sim.reg_read(KEY, "X").unwrap(), Some(dword(1)));
    assert!(sim
        .reg_list(KEY)
        .unwrap()
        .unwrap()
        .values
        .iter()
        .any(|v| v.name == "X"));
}

#[test]
fn history_json_matches_typescript_shape() {
    let rec = HistoryRecord {
        record_id: "rec-1".into(),
        tweak_id: "a".into(),
        tweak_name: "A".into(),
        applied_at: "2026-12-13T00:00:00.000Z".into(),
        batch_id: "batch-1".into(),
        simulated: true,
        snapshots: vec![ActionSnapshot {
            index: 0,
            previous: json!(null),
            captured: true,
        }],
        outcome: Outcome::RevertFailed,
        reverted_at: None,
        error: None,
        adhoc: None,
    };
    let v = serde_json::to_value(&rec).unwrap();
    assert_eq!(v["recordId"], "rec-1");
    assert_eq!(v["outcome"], "revert-failed");
    assert!(v.get("revertedAt").is_none());
}

// ─────────────────────────── database ───────────────────────────

#[test]
fn database_loads_and_is_consistent() {
    let tweaks = load_tweaks(TWEAKS_JSON).expect("tweaks.json matches the Rust schema");
    assert!(tweaks.len() >= 228, "database shrank: {}", tweaks.len());
    let ids: HashSet<&str> = tweaks.iter().map(|t| t.id.as_str()).collect();
    assert_eq!(ids.len(), tweaks.len(), "unique ids");
    for t in &tweaks {
        assert!(!t.actions.is_empty(), "{} has actions", t.id);
        for c in t.conflicts.iter().flatten() {
            assert!(
                ids.contains(c.as_str()),
                "{} conflicts with unknown {c}",
                t.id
            );
        }
        // AppX removal can never be undone, so it must be tagged (other actions may be too).
        if t.actions.iter().any(|a| matches!(a, TweakAction::Appx(_))) {
            assert!(
                t.tags.contains(&TweakTag::Irreversible),
                "{} must be tagged Irreversible",
                t.id
            );
        }
        for a in &t.actions {
            if let TweakAction::Registry(r) = a {
                assert!(
                    r.value.is_some() || r.delete == Some(true),
                    "{} registry action has a target",
                    t.id
                );
            }
        }
    }
    // Round-trip: Rust serialization reproduces the exported JSON exactly.
    let original: serde_json::Value = serde_json::from_str(TWEAKS_JSON).unwrap();
    assert_eq!(serde_json::to_value(&tweaks).unwrap(), original);
}

#[test]
fn whole_database_applies_and_reverts_in_simulation_over_a_mock() {
    let tweaks = load_tweaks(TWEAKS_JSON).unwrap();
    let base = Arc::new(MockExecutor {
        live: true,
        ..Default::default()
    });
    // Every service / task / power setting / AppX package exists on the mock machine.
    for t in &tweaks {
        for a in &t.actions {
            match a {
                TweakAction::Service(s) => {
                    base.add_service(&s.name, ServiceStartType::Manual, ServiceStatus::Running)
                }
                TweakAction::ScheduledTask(x) => base.set_task(&x.task, !x.enabled),
                TweakAction::PowerCfg(p) => base.set_power(
                    &p.subgroup,
                    &p.setting,
                    PowerSettingValue { ac: 999, dc: 999 },
                ),
                TweakAction::Appx(x) => base.add_appx(&x.package),
                TweakAction::PowerShell(p) => base.set_ps(&p.detect, "__initial__"),
                _ => {}
            }
        }
    }
    let sim = Arc::new(SimulationExecutor::new(base.clone(), &tweaks));
    let ids: Vec<String> = tweaks.iter().map(|t| t.id.clone()).collect();
    let e = TweakEngine::new(
        sim.clone(),
        tweaks,
        Box::new(MemoryHistoryStore::default()),
        admin_profile(),
    )
    .unwrap();

    let before: Vec<TweakState> = e
        .detect_all(None, 8)
        .into_iter()
        .map(Result::unwrap)
        .collect();
    let out = e.apply_many(
        &ids,
        &ApplyOptions {
            confirm_irreversible: true,
            ..Default::default()
        },
    );
    for r in &out.results {
        assert!(
            r.ok || r.skipped.is_some(),
            "{} failed: {:?}",
            r.id,
            r.error
        );
        assert!(r.simulated);
    }
    e.revert_all().unwrap();
    let after: Vec<TweakState> = e
        .detect_all(None, 8)
        .into_iter()
        .map(Result::unwrap)
        .collect();
    for (b, a) in before.iter().zip(&after) {
        // AppX removal is the one documented exception: it cannot be reverted.
        if e.get(&b.id).unwrap().tags.contains(&TweakTag::Irreversible) {
            continue;
        }
        let cur = |s: &TweakState| {
            s.actions
                .iter()
                .map(|x| x.current.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(cur(b), cur(a), "{} not restored", b.id);
    }
    assert!(!base.calls().iter().any(|c| c.starts_with("regWrite")
        || c.starts_with("serviceSetStart")
        || c.starts_with("appxRemove")));
}

fn nv_action(id: u32, value: u32, app: Option<&str>) -> TweakAction {
    TweakAction::NvidiaDrs(NvidiaDrsAction {
        setting_id: id,
        setting: suprabbys_engine::nvsettings::find(id).unwrap().name.into(),
        value,
        value_label: suprabbys_engine::nvsettings::value_label(id, value),
        app: app.map(Into::into),
        default_value: suprabbys_engine::nvsettings::find(id).map(|s| s.default),
    })
}

#[test]
fn nvidia_drs_applies_verifies_and_restores_previous_user_value() {
    use suprabbys_engine::nvsettings::{PREFERRED_PSTATE, PRERENDERLIMIT};
    let (e, m, store) = setup(vec![tweak(
        "nv",
        vec![
            nv_action(PREFERRED_PSTATE, 1, None),
            nv_action(PRERENDERLIMIT, 1, Some("game.exe")),
        ],
    )]);
    m.enable_nvidia();
    m.st()
        .nv
        .as_mut()
        .unwrap()
        .insert(format!("|{:08x}", PREFERRED_PSTATE), 0); // user had "Adaptive"

    assert_eq!(e.detect("nv").unwrap().status, TweakStatus::NotApplied);
    let r = e.apply("nv", &ApplyOptions::default()).unwrap();
    assert!(r.ok && r.verified, "{r:?}");
    assert_eq!(m.nv_user(None, PREFERRED_PSTATE), Some(1));
    assert_eq!(m.nv_user(Some("game.exe"), PRERENDERLIMIT), Some(1));
    assert_eq!(e.detect("nv").unwrap().status, TweakStatus::Applied);
    let snaps = &store.load().unwrap()[0].snapshots;
    assert_eq!(snaps[0].previous["user"], json!(0));
    assert_eq!(snaps[1].previous["user"], json!(null));

    let rv = e.revert("nv").unwrap();
    assert!(rv.ok, "{rv:?}");
    // Previous user value restored; a value that was not set is deleted again.
    assert_eq!(m.nv_user(None, PREFERRED_PSTATE), Some(0));
    assert_eq!(m.nv_user(Some("game.exe"), PRERENDERLIMIT), None);
    assert!(m
        .calls()
        .iter()
        .any(|c| c == &format!("nvDelete game.exe {:08x}", PRERENDERLIMIT)));
}

#[test]
fn nvidia_drs_is_unsupported_without_driver_and_rejects_undocumented_values() {
    use suprabbys_engine::nvsettings::PREFERRED_PSTATE;
    let (e, m, _) = setup(vec![
        tweak("nv", vec![nv_action(PREFERRED_PSTATE, 1, None)]),
        tweak(
            "bad",
            vec![{
                let mut a = nv_action(PREFERRED_PSTATE, 1, None);
                if let TweakAction::NvidiaDrs(n) = &mut a {
                    n.value = 77;
                }
                a
            }],
        ),
    ]);
    assert_eq!(e.detect("nv").unwrap().status, TweakStatus::Unsupported);
    m.enable_nvidia();
    let r = e.apply("bad", &ApplyOptions::default()).unwrap();
    assert!(!r.ok, "undocumented value must be refused");
    assert_eq!(m.nv_user(None, PREFERRED_PSTATE), None);
}
