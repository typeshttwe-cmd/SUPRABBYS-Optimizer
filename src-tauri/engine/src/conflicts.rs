//! Conflict detection: declared conflicts plus two tweaks writing different
//! values to the same resource.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

use crate::actions::target_text;
use crate::types::{TweakAction, TweakDefinition};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ConflictKind {
    Declared,
    SameTarget,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Conflict {
    pub a: String,
    pub b: String,
    pub kind: ConflictKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resource: Option<String>,
    pub explanation: String,
}

fn resource_key(a: &TweakAction) -> Option<String> {
    Some(match a {
        TweakAction::Registry(r) => {
            format!("reg:{}\\{}", r.path.to_lowercase(), r.name.to_lowercase())
        }
        TweakAction::Service(s) => format!("svc:{}", s.name.to_lowercase()),
        TweakAction::Bcd(b) => format!("bcd:{}", b.element.to_lowercase()),
        TweakAction::PowerCfg(p) => format!(
            "pwr:{}/{}",
            p.subgroup.to_lowercase(),
            p.setting.to_lowercase()
        ),
        TweakAction::ScheduledTask(t) => format!("task:{}", t.task.to_lowercase()),
        TweakAction::Appx(x) => format!("appx:{}", x.package.to_lowercase()),
        TweakAction::NvidiaDrs(n) => format!(
            "nvdrs:{}/{:08x}",
            n.app.as_deref().unwrap_or("global").to_lowercase(),
            n.setting_id
        ),
        TweakAction::PowerShell(_) => return None, // opaque script: rely on declared conflicts
    })
}

fn pair(a: &str, b: &str) -> String {
    if a <= b {
        format!("{a}|{b}")
    } else {
        format!("{b}|{a}")
    }
}

pub fn find_conflicts(tweaks: &[&TweakDefinition]) -> Vec<Conflict> {
    let mut out = Vec::new();
    let ids: HashSet<&str> = tweaks.iter().map(|t| t.id.as_str()).collect();
    let mut seen = HashSet::new();

    for t in tweaks {
        for c in t.conflicts.iter().flatten() {
            if !ids.contains(c.as_str()) || !seen.insert(pair(&t.id, c)) {
                continue;
            }
            let other = tweaks
                .iter()
                .find(|x| &x.id == c)
                .map(|x| x.name.as_str())
                .unwrap_or(c);
            out.push(Conflict {
                a: t.id.clone(),
                b: c.clone(),
                kind: ConflictKind::Declared,
                resource: None,
                explanation: format!("\"{}\" and \"{other}\" are mutually exclusive.", t.name),
            });
        }
    }

    // BTreeMap keeps the output order deterministic.
    let mut by_resource: BTreeMap<String, Vec<(&TweakDefinition, String)>> = BTreeMap::new();
    for t in tweaks {
        for a in &t.actions {
            if let Some(k) = resource_key(a) {
                by_resource.entry(k).or_default().push((t, target_text(a)));
            }
        }
    }
    for (res, list) in &by_resource {
        let name = &res[res.find(':').map(|i| i + 1).unwrap_or(0)..];
        for i in 0..list.len() {
            for j in i + 1..list.len() {
                let (x, xt) = &list[i];
                let (y, yt) = &list[j];
                if x.id == y.id || xt == yt || !seen.insert(pair(&x.id, &y.id)) {
                    continue;
                }
                out.push(Conflict {
                    a: x.id.clone(),
                    b: y.id.clone(),
                    kind: ConflictKind::SameTarget,
                    resource: Some(name.to_string()),
                    explanation: format!(
                        "Both change {name} to different values ({xt} vs {yt}); the one applied last wins."
                    ),
                });
            }
        }
    }
    out
}
