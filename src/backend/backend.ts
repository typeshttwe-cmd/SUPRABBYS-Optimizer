/**
 * Backend — implements SuprabbysApi on top of the engine. Environment-specific
 * capabilities (process spawning, files, dialogs) are injected via `Platform`,
 * so the same code runs in Electron's main process and in the browser preview.
 *
 * Safety model:
 *  - Simulation mode (default) wraps the real executor in SimulationExecutor:
 *    reads hit the real system, writes never leave memory.
 *  - Live mode must be switched on explicitly by the user.
 *  - Read-only queries that need PowerShell (startup folders, power plans)
 *    always use the real executor directly and never modify anything.
 */
import { TweakEngine, newId } from '../engine/engine';
import { SimulationExecutor } from '../engine/executors/simulation';
import type { SystemExecutor } from '../engine/executor';
import type { HistoryStore } from '../engine/history';
import { parseHardware, profileFromHardware, recommendationsFor, type HardwareInfo } from '../engine/hardware';
import { UNKNOWN_PROFILE } from '../engine/compat';
import type { MonitorSample } from '../engine/monitor';
import {
  compareRuns,
  computeFrameStats,
  downsample,
  parsePresentMonCsv,
  runsToCsv,
  summarizeUsage,
  type BenchmarkRun,
  type MicroBenchResult,
} from '../engine/benchmark';
import type { ApplyResult, Category, LogEntry, RegType, TweakAction, TweakDefinition } from '../engine/types';
import { TWEAKS } from '../tweaks';
import { BUILTIN_PROFILES } from '../profiles/builtin';
import {
  DEFAULT_SETTINGS,
  type AppStatus,
  type BatchResult,
  type ExecutionMode,
  type GpuDetails,
  type PowerPlan,
  type CaptureRequest,
  type CpuBenchmark,
  type GameInfo,
  type LabProgress,
  type LabResult,
  type ProfileRun,
  type TopologyInfo,
  type Profile,
  type RegistryListing,
  type Settings,
  type StartupItem,
  type SuprabbysApi,
} from './api';

export interface MonitorSource {
  start(): void;
  stop(): void;
  onSample(cb: (s: MonitorSample) => void): () => void;
  readonly history: MonitorSample[];
  setVramTotal?(mb: number | null): void;
}

export interface Platform {
  version: string;
  preview: boolean;
  /** Executor that talks to the real system (MockExecutor in the browser preview). */
  realExecutor: SystemExecutor;
  history: HistoryStore;
  readJson<T>(name: string, fallback: T): Promise<T>;
  writeJson(name: string, data: unknown): Promise<void>;
  detectHardwareRaw(): Promise<unknown>;
  monitor: MonitorSource;
  openTextFile(title: string, extensions: string[]): Promise<{ name: string; content: string } | null>;
  saveTextFile(defaultName: string, content: string, extensions: string[]): Promise<boolean>;
  /** Run PresentMon and return the CSV text. */
  runPresentMon(exePath: string, processName: string, seconds: number): Promise<string>;
  timerBenchmark(): Promise<MicroBenchResult>;
  /** CPU layout for the lab page (demo data in the preview). */
  topology?: TopologyInfo;
}

const DESKTOP_ONLY = 'This needs the SUPRABBYS desktop app.';

const STARTUP_ROOTS: Array<{ run: string; approved: string; location: StartupItem['location'] }> = [
  {
    run: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
    approved: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run',
    location: 'HKCU Run',
  },
  {
    run: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run',
    approved: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run',
    location: 'HKLM Run',
  },
  {
    run: 'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run',
    approved: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32',
    location: 'HKLM Run (32-bit)',
  },
];

/** StartupApproved values: 12 bytes; first byte even (02/06) = enabled, odd (03/07) = disabled. */
const APPROVED_ENABLED = '020000000000000000000000';
const APPROVED_DISABLED = '030000000000000000000000';
export const isApprovedEnabled = (hex: string | null | undefined) => {
  if (!hex) return true;
  const b = Number.parseInt(hex.slice(0, 2), 16);
  return Number.isFinite(b) ? b % 2 === 0 : true;
};

export const STARTUP_FOLDER_SCRIPT = String.raw`
$out = @()
foreach ($e in @(@{ p = [Environment]::GetFolderPath('Startup'); l = 'Startup folder (user)' }, @{ p = [Environment]::GetFolderPath('CommonStartup'); l = 'Startup folder (all users)' })) {
  if ($e.p -and (Test-Path $e.p)) {
    Get-ChildItem -LiteralPath $e.p -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'desktop.ini' } | ForEach-Object { $out += [pscustomobject]@{ n = $_.Name; p = $_.FullName; l = $e.l } }
  }
}
ConvertTo-Json -InputObject @($out) -Compress
`;

const ACTIVE_SCHEME_DETECT = String.raw`$o = powercfg /getactivescheme; if ("$o" -match '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})') { $Matches[1].ToLower() } else { 'unknown' }`;

export function parsePowerPlans(stdout: string): PowerPlan[] {
  const plans: PowerPlan[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s+\((.+?)\)\s*(\*)?\s*$/i.exec(line);
    if (m) plans.push({ guid: m[1]!.toLowerCase(), name: m[2]!, active: !!m[3] });
  }
  return plans;
}

/** BCD elements editable from the manual BCD page ({current} entry), with their allowed values. */
export const BCD_EDITABLE: Record<string, string[]> = {
  useplatformclock: ['Yes', 'No'],
  useplatformtick: ['Yes', 'No'],
  disabledynamictick: ['Yes', 'No'],
  tscsyncpolicy: ['Default', 'Legacy', 'Enhanced'],
  bootmenupolicy: ['Standard', 'Legacy'],
  hypervisorlaunchtype: ['Auto', 'Off'],
  nx: ['OptIn', 'OptOut', 'AlwaysOn'],
  quietboot: ['Yes', 'No'],
  bootux: ['Disabled', 'Basic', 'Standard'],
};

const safeId = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'x';

function adhoc(category: Category, idSuffix: string, name: string, description: string, actions: TweakAction[], extra: Partial<TweakDefinition> = {}): TweakDefinition {
  return {
    id: `${category}.manual-${safeId(idSuffix)}-${Date.now().toString(36)}`,
    name,
    description,
    technical: `Manual change made from the ${category} manager. The previous value was snapshotted before the change and can be restored from History.`,
    category,
    subcategory: 'Manual change',
    impact: 'Low',
    risk: 'Moderate',
    restart: 'None',
    compatibility: {},
    tags: ['Advanced'],
    actions,
    ...extra,
  };
}

export class Backend implements SuprabbysApi {
  private engine: TweakEngine;
  private sim: SimulationExecutor;
  private settings: Settings = DEFAULT_SETTINGS;
  private hardware: HardwareInfo | null = null;
  private hardwarePromise: Promise<HardwareInfo | null> | null = null;
  private profiles: Profile[] = [];
  private benchmarks: BenchmarkRun[] = [];
  private pendingRestart = false;
  private ready: Promise<void>;

  constructor(private readonly platform: Platform) {
    this.sim = new SimulationExecutor(platform.realExecutor);
    this.sim.linkTweaks(TWEAKS);
    this.sim.linkPowerShell(ACTIVE_SCHEME_DETECT, '__never__', '__never__', '');
    this.engine = new TweakEngine(this.sim, TWEAKS, platform.history, UNKNOWN_PROFILE);
    this.ready = this.init();
  }

  private async init() {
    const s = await this.platform.readJson<Partial<Settings>>('settings.json', {});
    this.settings = { ...DEFAULT_SETTINGS, ...s };
    if (this.platform.preview) this.settings.mode = 'simulation';
    this.engine.setExecutor(this.executorFor(this.settings.mode));
    this.profiles = await this.platform.readJson<Profile[]>('profiles.json', []);
    this.benchmarks = await this.platform.readJson<BenchmarkRun[]>('benchmarks.json', []);
    // Re-link any ad-hoc PowerShell actions from history so simulation can replay them.
    for (const r of await this.engine.getHistory()) if (r.adhoc) this.sim.linkTweaks([r.adhoc]);
    void this.getHardware();
  }

  private executorFor(mode: ExecutionMode): SystemExecutor {
    return mode === 'live' && !this.platform.preview ? this.platform.realExecutor : this.sim;
  }

  // ─────────── status & settings ───────────
  async getStatus(): Promise<AppStatus> {
    await this.ready;
    const hw = this.hardware;
    return {
      mode: this.settings.mode,
      preview: this.platform.preview,
      isAdmin: hw?.system.isAdmin ?? false,
      elevated: hw?.system.isAdmin ?? false,
      version: this.platform.version,
      profile: this.engine.getProfile(),
      pendingRestart: this.pendingRestart,
    };
  }

  async getSettings() {
    await this.ready;
    return { ...this.settings };
  }

  async updateSettings(patch: Partial<Settings>) {
    await this.ready;
    const { mode, ...rest } = patch;
    this.settings = { ...this.settings, ...rest };
    await this.platform.writeJson('settings.json', this.settings);
    if (mode && mode !== this.settings.mode) await this.setMode(mode);
    return { ...this.settings };
  }

  async setMode(mode: ExecutionMode) {
    await this.ready;
    if (mode === 'live' && this.platform.preview) throw new Error('Live mode is not available in the browser preview.');
    this.settings.mode = mode;
    this.engine.setExecutor(this.executorFor(mode));
    await this.platform.writeJson('settings.json', this.settings);
    return this.getStatus();
  }

  // ─────────── tweaks ───────────
  async detect(ids?: string[]) {
    await this.ready;
    await this.hardwareReady();
    return this.engine.detectAll(ids);
  }

  async apply(ids: string[], opts: { confirmIrreversible?: boolean; force?: boolean } = {}): Promise<BatchResult> {
    await this.ready;
    await this.hardwareReady();
    let restorePoint: BatchResult['restorePoint'];
    if (this.settings.mode === 'live' && this.settings.createRestorePoint && ids.length > 1) {
      restorePoint = await this.createRestorePoint(`SUPRABBYS — before applying ${ids.length} tweaks`);
    }
    const res = await this.engine.applyMany(ids, opts);
    for (const r of res.results) {
      if (r.ok && !r.skipped && !r.simulated) {
        const t = this.engine.get(r.id);
        if (t.restart !== 'None') this.pendingRestart = true;
      }
    }
    return { ...res, restorePoint };
  }

  async revert(id: string) {
    await this.ready;
    return this.engine.revert(id);
  }
  async revertBatch(batchId: string) {
    await this.ready;
    return this.engine.revertBatch(batchId);
  }
  async revertAll() {
    await this.ready;
    return this.engine.revertAll();
  }
  async conflicts(ids: string[]) {
    return this.engine.conflicts(ids);
  }

  // ─────────── history & logs ───────────
  async getHistory() {
    await this.ready;
    return [...(await this.engine.getHistory())].reverse();
  }
  async clearSimulatedHistory() {
    await this.ready;
    await this.engine.clearSimulatedHistory();
    this.sim.reset();
  }
  async getLogs() {
    return this.engine.getLogs();
  }
  onLog(cb: (e: LogEntry) => void) {
    const off = this.engine.onLog(cb);
    return () => void off();
  }

  // ─────────── hardware & monitor ───────────
  private hardwareReady() {
    return this.hardwarePromise ?? this.getHardware();
  }

  getHardware(refresh = false): Promise<HardwareInfo | null> {
    if (this.hardwarePromise && !refresh) return this.hardwarePromise;
    this.hardwarePromise = (async () => {
      try {
        const raw = await this.platform.detectHardwareRaw();
        this.hardware = parseHardware(raw);
        this.engine.setProfile(profileFromHardware(this.hardware));
        this.platform.monitor.setVramTotal?.(this.hardware.gpus[0]?.vramMB ?? null);
        return this.hardware;
      } catch {
        return null;
      }
    })();
    return this.hardwarePromise;
  }

  /** The Electron build has no NVML/NVAPI bridge: report adapters only, no driver settings. */
  async getGpuDetails(): Promise<GpuDetails> {
    const hw = await this.getHardware();
    return {
      adapters: hw?.gpus ?? null,
      nvml: { available: false, driverVersion: null, gpus: [] },
      nvapi: { available: false, reason: 'NVIDIA driver settings require the Rust (Tauri) build', driver: null },
      hags: { value: null, enabled: null, label: 'Unknown', restartRequired: true },
      resizableBar: null,
      nvidiaSettings: [],
      simulated: this.engine.executor.simulated,
    };
  }
  async setNvidiaSetting(): Promise<ApplyResult> {
    throw new Error('NVIDIA driver settings require the Rust (Tauri) build.');
  }

  async getRecommendations() {
    const hw = await this.getHardware();
    return hw ? recommendationsFor(hw) : [];
  }
  async startMonitor() {
    this.platform.monitor.start();
  }
  async stopMonitor() {
    this.platform.monitor.stop();
  }
  async getMonitorHistory() {
    return [...this.platform.monitor.history];
  }
  onMonitorSample(cb: (s: MonitorSample) => void) {
    const off = this.platform.monitor.onSample(cb);
    return () => void off();
  }

  // ─────────── managers ───────────
  private async applyManual(def: TweakDefinition): Promise<ApplyResult> {
    await this.ready;
    this.sim.linkTweaks([def]);
    return this.engine.applyAdHoc(def, { confirmIrreversible: false });
  }

  async listServices() {
    await this.ready;
    return this.engine.executor.serviceList();
  }

  setServiceStart(name: string, startType: import('../engine/types').ServiceStartType) {
    return this.applyManual(
      adhoc('services', `svc-${name}-${startType}`, `Service ${name} → ${startType}`, `Set the startup type of "${name}" to ${startType}.`, [
        { kind: 'service', name, startType, stop: startType === 'Disabled' },
      ]),
    );
  }

  async listStartup(): Promise<StartupItem[]> {
    await this.ready;
    const exec = this.engine.executor;
    const items: StartupItem[] = [];
    for (const root of STARTUP_ROOTS) {
      const [run, approved] = await Promise.all([exec.regList(root.run), exec.regList(root.approved)]);
      for (const v of run?.values ?? []) {
        if (!v.name) continue;
        const ap = approved?.values.find((a) => a.name.toLowerCase() === v.name.toLowerCase());
        // In simulation, overlay changes made in memory through the engine.
        const cur = exec.simulated ? await exec.regRead(root.approved, v.name) : null;
        items.push({
          id: `${root.location}:${v.name}`,
          name: v.name,
          command: String(v.data),
          location: root.location,
          enabled: isApprovedEnabled((cur?.data as string | undefined) ?? (ap?.data as string | undefined)),
          approvedKey: root.approved,
          approvedName: v.name,
        });
      }
    }
    try {
      const r = await this.platform.realExecutor.ps(STARTUP_FOLDER_SCRIPT);
      const files = JSON.parse(r.stdout || '[]') as Array<{ n: string; p: string; l: StartupItem['location'] }>;
      for (const f of files) {
        const key = f.l === 'Startup folder (user)' ? 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder' : 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder';
        const cur = await exec.regRead(key, f.n);
        items.push({ id: `${f.l}:${f.n}`, name: f.n.replace(/\.lnk$/i, ''), command: f.p, location: f.l, enabled: isApprovedEnabled(cur?.data as string | undefined), approvedKey: key, approvedName: f.n });
      }
    } catch {
      /* startup folders unavailable */
    }
    return items;
  }

  setStartupEnabled(item: StartupItem, enabled: boolean) {
    return this.applyManual(
      adhoc('windows', `startup-${item.name}-${enabled ? 'on' : 'off'}`, `Startup: ${enabled ? 'enable' : 'disable'} ${item.name}`, `${enabled ? 'Enable' : 'Disable'} "${item.name}" at sign-in (same mechanism as Task Manager → Startup apps).`, [
        { kind: 'registry', path: item.approvedKey, name: item.approvedName, type: 'REG_BINARY', value: enabled ? APPROVED_ENABLED : APPROVED_DISABLED },
      ]),
    );
  }

  async registryList(path: string): Promise<RegistryListing> {
    await this.ready;
    const clean = path.trim().replace(/^Computer\\/i, '').replace(/^HKEY_LOCAL_MACHINE/i, 'HKLM').replace(/^HKEY_CURRENT_USER/i, 'HKCU').replace(/\\+$/, '');
    const r = await this.engine.executor.regList(clean);
    if (!r) return { path: clean, exists: false, subkeys: [], values: [] };
    // In simulation, overlay values changed in memory (live listings are already current).
    const exec = this.engine.executor;
    const values = exec.simulated ? (await Promise.all(r.values.map(async (v) => {
      const cur = await exec.regRead(clean, v.name);
      return cur ? { ...v, ...cur } : null;
    }))).filter((v): v is NonNullable<typeof v> => v !== null) : r.values;
    return { path: clean, exists: true, subkeys: r.subkeys.sort((a, b) => a.localeCompare(b)), values: values.sort((a, b) => a.name.localeCompare(b.name)) };
  }

  registrySet(path: string, name: string, type: RegType, data: number | string | string[]) {
    return this.applyManual(adhoc('advanced', `reg-${name}`, `Registry: ${path}\\${name}`, `Set ${path}\\${name} (${type}).`, [{ kind: 'registry', path, name, type, value: data }]));
  }

  registryDelete(path: string, name: string) {
    return this.applyManual(adhoc('advanced', `regdel-${name}`, `Registry: delete ${path}\\${name}`, `Delete ${path}\\${name}.`, [{ kind: 'registry', path, name, type: 'REG_SZ', delete: true }]));
  }

  async bcdRead() {
    await this.ready;
    try {
      return { ok: true, entries: await this.engine.executor.bcdRead() };
    } catch (e) {
      return { ok: false, entries: {}, error: (e as Error).message };
    }
  }

  bcdSet(element: string, value: string | null) {
    const allowed = BCD_EDITABLE[element.toLowerCase()];
    if (!allowed) throw new Error(`"${element}" cannot be edited here. Only timer, boot-menu and hypervisor elements are editable; boot-device and path elements are protected.`);
    if (value !== null && !allowed.some((v) => v.toLowerCase() === value.toLowerCase())) throw new Error(`"${value}" is not an allowed value for ${element} (allowed: ${allowed.join(', ')}).`);
    return this.applyManual(
      adhoc(
        'boot',
        `bcd-${element}`,
        value === null ? `BCD: delete ${element}` : `BCD: ${element} = ${value}`,
        value === null ? `bcdedit /deletevalue {current} ${element}` : `bcdedit /set {current} ${element} ${value}`,
        [value === null ? { kind: 'bcd', element, delete: true } : { kind: 'bcd', element, value }],
        { restart: 'Required', tags: ['Advanced', 'Requires restart'], risk: 'High', warning: 'Incorrect boot settings can prevent Windows from starting. Suspend BitLocker before changing boot configuration.' },
      ),
    );
  }

  async listPowerPlans(): Promise<PowerPlan[]> {
    await this.ready;
    const r = await this.platform.realExecutor.ps('powercfg /list');
    const plans = parsePowerPlans(r.stdout);
    const active = (await this.engine.executor.ps(ACTIVE_SCHEME_DETECT)).stdout.trim();
    return plans.map((p) => ({ ...p, active: active && active !== 'unknown' ? p.guid === active : p.active }));
  }

  setActivePowerPlan(guid: string) {
    if (!/^[0-9a-f-]{36}$/i.test(guid)) throw new Error('Invalid power plan GUID');
    return this.applyManual(
      adhoc('power', `plan-${guid}`, `Activate power plan ${guid}`, `powercfg /setactive ${guid}`, [
        {
          kind: 'powershell',
          label: `Activate power plan ${guid}`,
          detect: ACTIVE_SCHEME_DETECT,
          apply: `powercfg /setactive ${guid}; if ($LASTEXITCODE) { throw 'powercfg /setactive failed' }`,
          revert: `if ($Previous -match '^[0-9a-f-]{36}$') { powercfg /setactive $Previous; if ($LASTEXITCODE) { throw 'powercfg /setactive failed' } }`,
          expected: guid.toLowerCase(),
        },
      ], { risk: 'Low' }),
    );
  }

  elevate() {
    return this.getStatus();
  }

  async createRestorePoint(description: string) {
    await this.ready;
    if (this.settings.mode !== 'live' || this.platform.preview) return { ok: false, message: 'Skipped — simulation mode makes no system changes.' };
    const desc = description.replace(/'/g, "''").slice(0, 200);
    const r = await this.platform.realExecutor.ps(
      `try { Checkpoint-Computer -Description '${desc}' -RestorePointType 'MODIFY_SETTINGS' -WarningVariable w -ErrorAction Stop 3>$null; if ($w) { 'WARN:' + ($w -join ' ') } else { 'OK' } } catch { 'ERR:' + $_.Exception.Message }`,
    );
    const out = r.stdout.trim();
    if (out === 'OK') return { ok: true, message: 'System restore point created.' };
    if (out.startsWith('WARN:')) return { ok: false, message: `Windows did not create a restore point: ${out.slice(5)} (Windows allows one restore point per 24 h by default.)` };
    return { ok: false, message: `Restore point failed: ${out.replace(/^ERR:/, '') || r.stderr.trim()} — is System Protection enabled for the system drive?` };
  }

  // ─────────── CPU lab (native build only) ───────────
  async getTopology() {
    if (!this.platform.topology) throw new Error(DESKTOP_ONLY);
    return this.platform.topology;
  }
  async listGames(): Promise<GameInfo[]> {
    return [];
  }
  async saveGameConfig(): Promise<GameInfo[]> {
    throw new Error(DESKTOP_ONLY);
  }
  async deleteGameConfig(): Promise<GameInfo[]> {
    throw new Error(DESKTOP_ONLY);
  }
  async restoreAffinity(): Promise<GameInfo[]> {
    return [];
  }
  async runLab(): Promise<LabResult> {
    throw new Error(DESKTOP_ONLY);
  }
  async listLabs(): Promise<LabResult[]> {
    return [];
  }
  async deleteLab() {}
  onLab(_cb: (p: LabProgress) => void) {
    return () => undefined;
  }
  async runCpuBenchmark(): Promise<CpuBenchmark> {
    throw new Error(DESKTOP_ONLY);
  }
  async listCpuBenchmarks(): Promise<CpuBenchmark[]> {
    return [];
  }
  async cancelCapture() {}

  // ─────────── profiles ───────────
  private profileRuns() {
    return this.platform.readJson<ProfileRun[]>('profile-runs.json', []);
  }

  async applyProfile(p: { id: string; name: string }, ids: string[], opts: { confirmIrreversible?: boolean } = {}) {
    const res = await this.apply(ids, opts);
    const count = res.results.filter((r) => r.ok && !r.skipped).length;
    if (count) {
      const run: ProfileRun = { batchId: res.batchId, profileId: p.id, name: p.name, at: new Date().toISOString(), count, simulated: this.settings.mode !== 'live', undone: false };
      await this.platform.writeJson('profile-runs.json', [...(await this.profileRuns()), run].slice(-100));
    }
    return res;
  }

  async getLastProfile() {
    await this.ready;
    const simulated = this.settings.mode !== 'live';
    return (await this.profileRuns()).reverse().find((r) => !r.undone && r.simulated === simulated) ?? null;
  }

  async undoLastProfile() {
    const profile = await this.getLastProfile();
    if (!profile) throw new Error('There is no profile to undo.');
    const results = await this.revertBatch(profile.batchId);
    if (results.every((r) => r.ok)) await this.markUndone((r) => r.batchId === profile.batchId);
    return { profile, results };
  }

  private async markUndone(which: (r: ProfileRun) => boolean) {
    await this.platform.writeJson('profile-runs.json', (await this.profileRuns()).map((r) => (which(r) ? { ...r, undone: true } : r)));
  }

  async restoreDefaults() {
    const results = await this.revertAll();
    const simulated = this.settings.mode !== 'live';
    await this.markUndone((r) => r.simulated === simulated);
    return results;
  }

  async listProfiles() {
    await this.ready;
    return [...BUILTIN_PROFILES, ...this.profiles];
  }

  async saveProfile(p: Omit<Profile, 'builtin' | 'createdAt'> & { createdAt?: string }) {
    await this.ready;
    if (p.id.startsWith('builtin.')) throw new Error('Built-in profiles cannot be modified — save a copy instead.');
    const valid = new Set(TWEAKS.map((t) => t.id));
    const profile: Profile = { ...p, tweakIds: [...new Set(p.tweakIds.filter((id) => valid.has(id)))], builtin: false, createdAt: p.createdAt ?? new Date().toISOString() };
    this.profiles = [...this.profiles.filter((x) => x.id !== profile.id), profile];
    await this.platform.writeJson('profiles.json', this.profiles);
    return profile;
  }

  async deleteProfile(id: string) {
    await this.ready;
    this.profiles = this.profiles.filter((p) => p.id !== id);
    await this.platform.writeJson('profiles.json', this.profiles);
  }

  async exportProfile(id: string) {
    const p = (await this.listProfiles()).find((x) => x.id === id);
    if (!p) throw new Error('Profile not found');
    const doc = { format: 'suprabbys-profile', version: 1, profile: { name: p.name, description: p.description, tweakIds: p.tweakIds } };
    return this.platform.saveTextFile(`${safeId(p.name)}.suprabbys.json`, JSON.stringify(doc, null, 2), ['json']);
  }

  async importProfile() {
    const f = await this.platform.openTextFile('Import SUPRABBYS profile', ['json']);
    if (!f) return null;
    const doc = JSON.parse(f.content) as { format?: string; profile?: { name?: string; description?: string; tweakIds?: unknown } };
    if (doc.format !== 'suprabbys-profile' || !doc.profile || !Array.isArray(doc.profile.tweakIds)) throw new Error('Not a SUPRABBYS profile file');
    return this.saveProfile({
      id: newId('profile'),
      name: String(doc.profile.name ?? 'Imported profile').slice(0, 80),
      description: String(doc.profile.description ?? '').slice(0, 500),
      tweakIds: doc.profile.tweakIds.filter((x): x is string => typeof x === 'string'),
    });
  }

  // ─────────── benchmarking ───────────
  async listBenchmarks() {
    await this.ready;
    return [...this.benchmarks].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private async appliedLiveTweaks() {
    const recs = await this.engine.getHistory();
    return [...new Set(recs.filter((r) => r.outcome === 'applied' && !r.simulated && !r.adhoc).map((r) => r.tweakId))];
  }

  private async saveRun(run: BenchmarkRun) {
    this.benchmarks.push(run);
    await this.platform.writeJson('benchmarks.json', this.benchmarks);
    return run;
  }

  async importBenchmarkCsv(meta: { name: string; group: string }) {
    await this.ready;
    const f = await this.platform.openTextFile('Import PresentMon / CapFrameX CSV', ['csv']);
    if (!f) return null;
    const cap = parsePresentMonCsv(f.content);
    return this.saveRun({
      id: newId('bench'),
      name: meta.name || f.name,
      group: meta.group || 'Imported',
      createdAt: new Date().toISOString(),
      source: 'import',
      application: cap.application,
      stats: computeFrameStats(cap),
      system: null,
      appliedTweaks: await this.appliedLiveTweaks(),
      frametimes: downsample(cap.frametimes),
      notes: `Imported from ${f.name}`,
    });
  }

  async runCapture(req: CaptureRequest) {
    await this.ready;
    if (!this.settings.presentMonPath) throw new Error(DESKTOP_ONLY);
    if (!/^[\w .()+-]+\.exe$/i.test(req.processName)) throw new Error('Enter the game process name, e.g. game.exe');
    const seconds = Math.min(600, Math.max(5, Math.round(req.seconds)));
    const wasRunning = this.platform.monitor.history.length > 0;
    this.platform.monitor.start();
    const startAt = Date.now();
    const csv = await this.platform.runPresentMon(this.settings.presentMonPath, req.processName, seconds);
    const samples = this.platform.monitor.history.filter((s) => s.at >= startAt);
    if (!wasRunning) this.platform.monitor.stop();
    const cap = parsePresentMonCsv(csv, req.processName);
    return this.saveRun({
      id: newId('bench'),
      name: req.name || `${req.processName} ${new Date().toLocaleString()}`,
      group: req.group || 'Baseline',
      createdAt: new Date().toISOString(),
      source: 'presentmon',
      application: cap.application,
      stats: computeFrameStats(cap),
      system: summarizeUsage(samples),
      appliedTweaks: await this.appliedLiveTweaks(),
      frametimes: downsample(cap.frametimes),
    });
  }

  async runMicroBenchmark(meta: { name: string; group: string }) {
    await this.ready;
    const micro = await this.platform.timerBenchmark();
    return this.saveRun({
      id: newId('bench'),
      name: meta.name || `Timer precision ${new Date().toLocaleString()}`,
      group: meta.group || 'Baseline',
      createdAt: new Date().toISOString(),
      source: 'microbench',
      application: 'Timer precision (1 ms sleep)',
      stats: null,
      system: null,
      appliedTweaks: await this.appliedLiveTweaks(),
      frametimes: [],
      micro,
    });
  }

  async deleteBenchmark(id: string) {
    await this.ready;
    this.benchmarks = this.benchmarks.filter((b) => b.id !== id);
    await this.platform.writeJson('benchmarks.json', this.benchmarks);
  }

  async compareBenchmarks(baselineIds: string[], candidateIds: string[]) {
    await this.ready;
    const pick = (ids: string[]) => this.benchmarks.filter((b) => ids.includes(b.id));
    return compareRuns(pick(baselineIds), pick(candidateIds));
  }

  async exportBenchmarks(ids: string[], format: 'csv' | 'json' | 'html', report = '') {
    await this.ready;
    const runs = ids.length ? this.benchmarks.filter((b) => ids.includes(b.id)) : this.benchmarks;
    if (!runs.length) throw new Error('There are no runs to export.');
    const at = new Date().toISOString();
    const text = format === 'html' ? report : format === 'csv' ? runsToCsv(runs) : JSON.stringify({ format: 'suprabbys-benchmarks', version: 1, exportedAt: at, runs }, null, 2);
    return this.platform.saveTextFile(`suprabbys-benchmarks-${at.slice(0, 10)}.${format}`, text, [format]);
  }

  // ─────────── diagnostics ───────────
  async exportDiagnostics() {
    await this.ready;
    const states = await this.engine.detectAll();
    const summary = states.reduce<Record<string, number>>((acc, s) => ((acc[s.status] = (acc[s.status] ?? 0) + 1), acc), {});
    const doc = {
      generatedAt: new Date().toISOString(),
      app: { version: this.platform.version, mode: this.settings.mode },
      hardware: this.hardware,
      tweakStatusSummary: summary,
      applied: states.filter((s) => s.status === 'Applied').map((s) => s.id),
      history: await this.engine.getHistory(),
      logs: this.engine.getLogs().slice(-1000),
    };
    return this.platform.saveTextFile(`suprabbys-diagnostics-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(doc, null, 2), ['json']);
  }
}
