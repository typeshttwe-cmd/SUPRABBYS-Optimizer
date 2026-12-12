---
name: rollback-engineering
description: The SUPRABBYS change-safety model — write-ahead snapshots, atomic per-tweak rollback, read-back verification, history records, batch/global revert, simulation overlay, irreversible-action gating and restore points. Use when touching src/engine/engine.ts, executors, history stores, or any code path that writes to the system, and when reviewing a change for safety.
---

# Rollback engineering

The guarantee SUPRABBYS makes: **every change the app makes can be inspected and undone, and nothing is reported as applied unless it was read back from the system.** This skill explains how that guarantee is implemented and what must not break it.

## Lifecycle of an apply (TweakEngine.apply)

1. **Serialize.** All mutating operations go through one queue (`this.queue`). Never call executors in parallel for writes.
2. **Detect.** Read every action. If all match → `skipped: 'already-applied'` (no write, no history record). Unsupported actions or an incompatible profile → skipped, never applied.
3. **Gate.** Irreversible actions (AppX) require `confirmIrreversible: true`, otherwise `skipped: 'requires-confirmation'`.
4. **Write-ahead snapshot.** A `HistoryRecord` with `outcome: 'pending'` and one `ActionSnapshot` per action (the *previous* value, including "did not exist") is **persisted before the first write**. If the process dies mid-apply, the record still describes how to undo.
5. **Apply actions in order.**
6. **Verify by reading back.** Each action is re-read and compared with its target. A write that "succeeded" but reads back different is a failure.
7. **On any failure: roll back this tweak atomically**, restoring already-written actions from their snapshots in reverse order. `ApplyResult.rolledBack` lists the restored action indices. The record becomes `failed` when every written action was restored, or `revert-failed` when restoration itself failed (shown in red; `revert(id)` can retry a `revert-failed` record).
8. **Commit.** Record → `applied`. `ApplyResult.simulated` mirrors the executor.

`applyMany` runs this per tweak with one shared `batchId`. A failure in one tweak never rolls back the others (partial-failure handling); the batch result lists each outcome.

## Revert paths

| Call | Behaviour |
|---|---|
| `revert(id)` | Latest `applied` record of that tweak; restore snapshots in reverse; verify; record → `reverted`. |
| `revertBatch(batchId)` | Every applied record of the batch, newest first. |
| `revertAll()` | Every applied record for the current mode (live or simulated), newest first. |
| No snapshot (applied outside SUPRABBYS) | `restoreDefault` uses the action's documented default (`defaultValue`, `defaultStartType`, delete BCD element…). `RevertResult.usedDefaults = true`, and the UI says so. |

Ad-hoc manual changes (registry editor, services, startup, BCD, power plans) are stored with their full definition in `HistoryRecord.adhoc`, so they stay revertible after a restart.

## Executors

- `WindowsExecutor` — the only code that writes to Windows. Uses `execFile` with argument arrays (no shell), PowerShell via `-EncodedCommand`. Variables are passed through `psQuote`, never string-concatenated.
- `SimulationExecutor(base)` — reads the real system, keeps all writes in an in-memory overlay (registry listings merge the overlay). PowerShell: only registered read-only detect scripts run; apply/revert scripts are recorded as their expected effect; **unknown scripts are refused**. Results are flagged `simulated` and shown as "Simulated", never "Applied".
- `MockExecutor` — fully in-memory with failure injection (`failOn`) for tests.

Simulation is the default mode. Live mode requires an explicit confirmation dialog and is impossible in the browser preview.

## Extra safety layers

- **Restore point**: in live mode, before batches with more than one tweak (`Checkpoint-Computer`, setting on by default). Windows rate-limits restore points to one per 24 h, so the result message is shown to the user but a failure does not block the batch; the snapshots remain the primary rollback mechanism.
- **Confirmation dialogs** list high-risk and irreversible items, restart requirements, and whether changes are live or simulated. Conflicting selections are blocked before anything runs.
- **Manager allow-lists**: BCD elements and values (`BCD_EDITABLE`), power-plan GUID regex, core-service warning.

## Invariants (tested in tests/engine and tests/backend)

- Simulation mode produces **zero** write calls on the real executor.
- A failed action leaves the system exactly as before (atomic rollback test).
- Already-applied tweaks are never re-applied or re-recorded.
- Revert restores the *exact* previous value, including "value did not exist".
- Irreversible actions never run without explicit confirmation.

If you change engine code, run `npx vitest run tests/engine tests/backend`, and add a test for any new path.
