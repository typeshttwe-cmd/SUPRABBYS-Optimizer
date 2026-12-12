---
name: tweak-engineering
description: How to add, change or review a tweak in the SUPRABBYS database — the TweakDefinition schema, action helpers, labelling rules (impact, risk, tags, restart), evidence and conflict requirements, and the validation tests a tweak must pass. Use whenever editing files under src/tweaks/ or src/profiles/.
---

# Tweak engineering

A tweak is **data**, not code. The engine (`src/engine`) applies, verifies and reverts any tweak generically from its `actions`. Never add tweak-specific logic to the engine.

## Admission rules (non-negotiable)

1. **Real and documented.** The setting must exist and be read by Windows or a driver. Cite Microsoft docs, ADMX/CSP references, or a vendor document in `references`. Folklore values (`TcpNoDelay` as an interface value, `IRQ8Priority`, `SvcHostSplitThresholdInKB` "for FPS", `LargeSystemCache` for games) do not ship.
2. **No performance promises.** Never write FPS percentages or "X% faster". Describe *what changes* and *what the effect can be*. Say when the effect is usually negligible.
3. **Reversible, or explicitly irreversible.** Every action needs a rollback path. If none exists (AppX removal), tag `Irreversible` and give a `warning`.
4. **No duplicates.** `tests/tweaks/database.test.ts` fails if two tweaks write the same setting unless they declare each other in `conflicts` as alternatives (e.g. enable vs. disable HAGS).
5. **Honest labels.** Risk reflects the worst realistic outcome, not the average one.

## Schema (src/engine/types.ts)

```ts
{
  id: 'category.kebab-name',          // must start with its category
  name: 'Imperative short title',
  description: 'One sentence a gamer understands.',
  technical: '≥ 80 chars: mechanism, default value, side effects, when it does nothing.',
  category, subcategory,
  impact: 'Very High' | 'High' | 'Medium' | 'Low' | 'Experimental',
  risk: 'Low' | 'Moderate' | 'High',
  restart: 'None' | 'Sign out' | 'Recommended' | 'Required',
  compatibility: { os?, minBuild?, maxBuild?, gpuVendor?, cpuVendor?, desktopOnly?, requiresSsd?, note? },
  tags: TweakTag[],
  actions: TweakAction[],
  conflicts?: string[],               // symmetric — both sides must list each other
  warning?: string,                   // required for High risk and Irreversible
  references?: string[],
}
```

## Action helpers (src/tweaks/define.ts)

| Helper | Use | Rollback without snapshot |
|---|---|---|
| `dword(path, name, value, defaultValue)` / `qword` / `sz` | registry value | `defaultValue` (`null` = delete) |
| `regDelete(path, name, defaultValue)` | remove a value | restore default |
| `service(name, startType, defaultStartType, {stop})` | start type | `defaultStartType` (required) |
| `bcdSet(element, value)` / `bcdDelete` | boot config | delete element |
| `powercfg(sub, setting, ac, dc?, {unhide})` | active plan; omit `dc` to leave battery alone | Windows default index |
| `task(path, enabled=false)` | scheduled task | re-enable |
| `ps({label, detect, apply, revert, expected, unsupportedWhen})` | anything else | revert script with `$Previous` |
| `appx(package, displayName)` | app removal | **none** → Irreversible |

### PowerShell action contract

- `detect` is **read-only**, prints one line, and is registered as safe to run in simulation. It must print `expected` exactly when applied and `unsupportedWhen` when the feature is absent.
- `apply` / `revert` are idempotent. `revert` receives the snapshot as `$Previous` and must handle an empty value.
- Forbidden patterns (enforced by `FORBIDDEN_SCRIPT` in `tests/tweaks/database.test.ts`): `Invoke-WebRequest`/`iwr`, `DownloadString`/`DownloadFile`, `Start-BitsTransfer`, `curl`, `wget`, `Invoke-Expression`/`iex`, `Format-Volume`/`Clear-Disk`/`Remove-Partition`, `bcdedit /delete`, `vssadmin delete`. FPS-percentage claims in any text are rejected by `FPS_CLAIM`. `apply` and `revert` must differ.
- By review (not test-enforced): no network access at all, no recursive deletes outside a documented cache path, no writes outside the setting the tweak names.

## Labels

- **Impact:** *Very High* only for changes with large measured effects in their domain (e.g. power plan on a parked-core system). Most registry tweaks are *Low*. *Experimental* = effect disputed or hardware-dependent.
- **Risk:** *Low* = cosmetic or trivially reversible. *Moderate* = can break a feature (printing, Bluetooth, Store). *High* = security reduction, boot change, or stability risk. High always needs a `warning`.
- **Tags:** `Recommended` (safe default for most gamers), `Gaming`, `Latency`, `Privacy`, `Advanced`, `Experimental`, `Hardware-specific`, `Requires restart`, `Potentially conflicting`, `Laptop caution` (costs battery or heat), `Irreversible`.

## Workflow

1. Write the tweak in the category file.
2. Run `npm run validate:tweaks` (= `vitest run tests/tweaks`) → schema, duplicates, conflicts and forbidden patterns, plus profiles staying conflict-free with no High-risk, Experimental or Irreversible tweaks.
3. If it belongs in a built-in profile, add its id to the right list in `src/profiles/builtin.ts` and re-run step 2.
4. Check detection on a real machine, read-only: bundle and run `scripts/detect-real.ts` (it only calls `detect()`).
5. In the preview (`npm run dev:web`), expand the tweak and confirm current → target and the rollback text read correctly.
