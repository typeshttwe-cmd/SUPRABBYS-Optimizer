/**
 * The contract between the UI and the backend. The renderer only ever sees
 * this interface — in Electron it is implemented over IPC (preload bridge), in
 * the browser preview by an in-process Backend running a mock executor.
 */
import type { Conflict } from '../engine/conflicts';
import type { HardwareInfo, Recommendation } from '../engine/hardware';
import type { MonitorSample } from '../engine/monitor';
import type { BenchmarkRun, MetricComparison } from '../engine/benchmark';
import type { ServiceInfo } from '../engine/executor';
import type { ApplyResult, HistoryRecord, LogEntry, RegType, RevertResult, ServiceStartType, TweakState } from '../engine/types';
import type { SystemProfile } from '../engine/compat';
import type { FrameStats } from '../engine/benchmark';

export type ExecutionMode = 'live' | 'simulation';

/** One NVIDIA driver setting exposed by SUPRABBYS (ids/values from NvApiDriverSettings.h). */
export interface NvidiaSettingInfo {
  id: number;
  name: string;
  key: string;
  default: number;
  values: { value: number; label: string }[];
  help: string;
  range: [number, number] | null;
  /** Value set by the user in the global profile (null = not set). */
  userValue?: number | null;
  effective?: number;
  effectiveLabel?: string;
  error?: string;
}

export interface NvmlGpuInfo {
  index: number;
  name: string;
  vramTotalMb: number | null;
  maxCoreClockMhz: number | null;
  maxMemClockMhz: number | null;
  powerLimitW: number | null;
  pcieGen: number | null;
  pcieWidth: number | null;
  pcieMaxGen: number | null;
  pcieMaxWidth: number | null;
  bar1TotalMb: number | null;
}

export interface GpuDetails {
  adapters: HardwareInfo['gpus'] | null;
  nvml: { available: boolean; driverVersion: string | null; gpus: NvmlGpuInfo[] };
  nvapi: { available: boolean; reason: string | null; driver: { version: string; branch: string } | null };
  hags: { value: number | null; enabled: boolean | null; label: string; restartRequired: boolean };
  resizableBar: { enabled: boolean; bar1MB: number; source: string } | null;
  nvidiaSettings: NvidiaSettingInfo[];
  simulated: boolean;
}

export interface AppStatus {
  mode: ExecutionMode;
  /** True when running in the browser preview with demo data (no Windows access at all). */
  preview: boolean;
  isAdmin: boolean;
  /** Administrator operations work without another prompt (this process or its helper is elevated). */
  elevated: boolean;
  version: string;
  profile: SystemProfile;
  pendingRestart: boolean;
}

export interface Settings {
  mode: ExecutionMode;
  accent: 'blue' | 'purple';
  theme: 'system' | 'dark' | 'light';
  /** Window backdrop. `auto` uses acrylic where Windows supports it. */
  material: 'auto' | 'acrylic' | 'mica' | 'solid';
  createRestorePoint: boolean;
  confirmHighRisk: boolean;
  /** Only the legacy Electron build uses PresentMon; the desktop app captures natively. */
  presentMonPath?: string;
  reduceMotion: boolean;
  monitorOnDashboard: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  mode: 'simulation',
  accent: 'blue',
  theme: 'system',
  material: 'auto',
  createRestorePoint: true,
  confirmHighRisk: true,
  reduceMotion: false,
  monitorOnDashboard: true,
};

export interface Profile {
  id: string;
  name: string;
  description: string;
  builtin: boolean;
  tweakIds: string[];
  /** Offered with the profile but off by default (irreversible or with a real trade-off). */
  optionalIds?: string[];
  createdAt: string;
  icon?: string;
}

export interface StartupItem {
  id: string;
  name: string;
  command: string;
  location: 'HKCU Run' | 'HKLM Run' | 'HKLM Run (32-bit)' | 'Startup folder (user)' | 'Startup folder (all users)';
  enabled: boolean;
  /** Registry key of the StartupApproved entry controlling this item. */
  approvedKey: string;
  approvedName: string;
}

export interface PowerPlan {
  guid: string;
  name: string;
  active: boolean;
}

export interface RegistryListing {
  path: string;
  exists: boolean;
  subkeys: string[];
  values: Array<{ name: string; type: RegType; data: number | string | string[] }>;
}

export interface BatchResult {
  batchId: string;
  results: ApplyResult[];
  conflicts: Conflict[];
  restorePoint?: { ok: boolean; message: string };
}

/** A profile that was applied and can be undone. */
export interface ProfileRun {
  batchId: string;
  profileId: string;
  name: string;
  at: string;
  count: number;
  simulated: boolean;
  undone: boolean;
}

export interface CpuCore {
  index: number;
  /** Logical processors of this core. */
  lps: number[];
  /** Cores with the same value share an L3 cache. */
  llc: number;
  efficiencyClass: number;
  /** Higher = preferred by the Windows scheduler. */
  schedulingClass: number;
}

export interface CpuTopology {
  cores: CpuCore[];
  threads: number;
  smt: boolean;
  llcGroups: number;
  hybrid: boolean;
  affinitySupported: boolean;
}

export interface AffinityCandidate {
  id: string;
  label: string;
  description: string;
  lps: number[];
}

/** `affinity` is a hard limit; `cpusets` is a preference the scheduler may override. */
export type AffinityMode = 'affinity' | 'cpusets';

export interface TopologyInfo {
  topology: CpuTopology;
  candidates: AffinityCandidate[];
  /** Interrupt policy of each display adapter (read-only). */
  gpuInterrupts: { name: string; policy: number | null; policyLabel: string; msi: boolean | null }[];
}

export interface GameConfig {
  exe: string;
  name: string;
  mode: AffinityMode;
  lps: number[];
  label: string;
  enabled: boolean;
  source: 'lab' | 'manual';
}

export interface GameInfo {
  exe: string;
  name: string;
  running: boolean;
  /** The saved configuration is in effect right now. */
  active: boolean;
  /** Why it could not be applied (e.g. refused by an anti-cheat). */
  error: string | null;
  config: GameConfig | null;
}

export interface LabRequest {
  exe: string;
  seconds: number;
  repeats: number;
  mode: AffinityMode;
  candidateIds: string[];
}

export type LabDecision = 'baseline' | 'better' | 'no-difference' | 'rejected-slower' | 'rejected-unstable';

export interface LabResult {
  id: string;
  exe: string;
  createdAt: string;
  seconds: number;
  repeats: number;
  mode: AffinityMode;
  api: string;
  completed: boolean;
  /** Candidate id; `default` when nothing was measurably better. */
  recommended: string;
  results: (AffinityCandidate & { runs: FrameStats[]; comparison: MetricComparison[]; decision: LabDecision; reason: string })[];
}

export interface LabProgress {
  exe: string;
  step: number;
  total?: number;
  phase: 'detect' | 'capture' | 'result';
  candidate?: string;
  seconds?: number;
  avgFps?: number;
  low1Fps?: number;
}

export interface CpuBenchmark {
  id: string;
  at: string;
  /** Kernel iterations per second. */
  single: number;
  multi: number;
  scaling: number;
  multiSpreadPct: number;
  cores: { core: number; score: number; spreadPct: number }[];
}

export interface CaptureRequest {
  processName: string;
  seconds: number;
  name: string;
  group: string;
}

export interface SuprabbysApi {
  // status & settings
  getStatus(): Promise<AppStatus>;
  getSettings(): Promise<Settings>;
  updateSettings(patch: Partial<Settings>): Promise<Settings>;
  setMode(mode: ExecutionMode): Promise<AppStatus>;

  // tweaks
  detect(ids?: string[]): Promise<TweakState[]>;
  apply(ids: string[], opts?: { confirmIrreversible?: boolean; force?: boolean }): Promise<BatchResult>;
  revert(id: string): Promise<RevertResult>;
  revertBatch(batchId: string): Promise<RevertResult[]>;
  revertAll(): Promise<RevertResult[]>;
  conflicts(ids: string[]): Promise<Conflict[]>;

  // history & logs
  getHistory(): Promise<HistoryRecord[]>;
  clearSimulatedHistory(): Promise<void>;
  getLogs(): Promise<LogEntry[]>;
  onLog(cb: (e: LogEntry) => void): () => void;

  // hardware & monitor
  getHardware(refresh?: boolean): Promise<HardwareInfo | null>;
  getRecommendations(): Promise<Recommendation[]>;
  startMonitor(): Promise<void>;
  stopMonitor(): Promise<void>;
  getMonitorHistory(): Promise<MonitorSample[]>;
  onMonitorSample(cb: (s: MonitorSample) => void): () => void;

  // GPU
  getGpuDetails(): Promise<GpuDetails>;
  /** Change one NVIDIA driver setting (global, or the profile of `app`); snapshotted and revertible. */
  setNvidiaSetting(settingId: number, value: number, app?: string | null): Promise<ApplyResult>;

  // managers (every change is snapshotted and revertible from History)
  listServices(): Promise<ServiceInfo[]>;
  setServiceStart(name: string, startType: ServiceStartType): Promise<ApplyResult>;
  listStartup(): Promise<StartupItem[]>;
  setStartupEnabled(item: StartupItem, enabled: boolean): Promise<ApplyResult>;
  registryList(path: string): Promise<RegistryListing>;
  registrySet(path: string, name: string, type: RegType, data: number | string | string[]): Promise<ApplyResult>;
  registryDelete(path: string, name: string): Promise<ApplyResult>;
  bcdRead(): Promise<{ ok: boolean; entries: Record<string, string>; error?: string }>;
  bcdSet(element: string, value: string | null): Promise<ApplyResult>;
  listPowerPlans(): Promise<PowerPlan[]>;
  setActivePowerPlan(guid: string): Promise<ApplyResult>;
  /** Start the elevated helper now (Windows asks for permission); later changes need no prompt. */
  elevate(): Promise<AppStatus>;
  createRestorePoint(description: string): Promise<{ ok: boolean; message: string }>;

  // CPU topology, per-game affinity and the lab
  getTopology(): Promise<TopologyInfo>;
  listGames(): Promise<GameInfo[]>;
  saveGameConfig(c: GameConfig): Promise<GameInfo[]>;
  deleteGameConfig(exe: string): Promise<GameInfo[]>;
  /** Turn off every per-game configuration and undo the ones in effect. */
  restoreAffinity(): Promise<GameInfo[]>;
  runLab(req: LabRequest): Promise<LabResult>;
  listLabs(): Promise<LabResult[]>;
  deleteLab(id: string): Promise<void>;
  onLab(cb: (p: LabProgress) => void): () => void;
  runCpuBenchmark(): Promise<CpuBenchmark>;
  listCpuBenchmarks(): Promise<CpuBenchmark[]>;

  // profiles
  /** Apply a selection as one batch that `undoLastProfile` can take back. */
  applyProfile(p: { id: string; name: string }, ids: string[], opts?: { confirmIrreversible?: boolean }): Promise<BatchResult>;
  /** The latest applied profile that has not been undone (in the current mode). */
  getLastProfile(): Promise<ProfileRun | null>;
  undoLastProfile(): Promise<{ profile: ProfileRun; results: RevertResult[] }>;
  /** Revert every recorded change and turn off per-game affinities. */
  restoreDefaults(): Promise<RevertResult[]>;
  listProfiles(): Promise<Profile[]>;
  saveProfile(p: Omit<Profile, 'builtin' | 'createdAt'> & { createdAt?: string }): Promise<Profile>;
  deleteProfile(id: string): Promise<void>;
  exportProfile(id: string): Promise<boolean>;
  importProfile(): Promise<Profile | null>;

  // benchmarking
  listBenchmarks(): Promise<BenchmarkRun[]>;
  importBenchmarkCsv(meta: { name: string; group: string }): Promise<BenchmarkRun | null>;
  runCapture(req: CaptureRequest): Promise<BenchmarkRun>;
  /** Stops a running capture or lab. */
  cancelCapture(): Promise<void>;
  runMicroBenchmark(meta: { name: string; group: string }): Promise<BenchmarkRun>;
  deleteBenchmark(id: string): Promise<void>;
  compareBenchmarks(baselineIds: string[], candidateIds: string[]): Promise<MetricComparison[]>;
  /** Save runs as a file; an empty list exports all of them. */
  exportBenchmarks(ids: string[], format: 'csv' | 'json'): Promise<boolean>;
  exportBenchmarks(ids: string[], format: 'html', report: string): Promise<boolean>;

  // diagnostics
  exportDiagnostics(): Promise<boolean>;
}
