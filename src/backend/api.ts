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

export type ExecutionMode = 'live' | 'simulation';

export interface AppStatus {
  mode: ExecutionMode;
  /** True when running in the browser preview with demo data (no Windows access at all). */
  preview: boolean;
  isAdmin: boolean;
  version: string;
  profile: SystemProfile;
  pendingRestart: boolean;
}

export interface Settings {
  mode: ExecutionMode;
  accent: 'blue' | 'purple';
  createRestorePoint: boolean;
  confirmHighRisk: boolean;
  presentMonPath: string;
  reduceMotion: boolean;
  monitorOnDashboard: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  mode: 'simulation',
  accent: 'blue',
  createRestorePoint: true,
  confirmHighRisk: true,
  presentMonPath: '',
  reduceMotion: false,
  monitorOnDashboard: true,
};

export interface Profile {
  id: string;
  name: string;
  description: string;
  builtin: boolean;
  tweakIds: string[];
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

export interface PresentMonRequest {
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
  createRestorePoint(description: string): Promise<{ ok: boolean; message: string }>;

  // profiles
  listProfiles(): Promise<Profile[]>;
  saveProfile(p: Omit<Profile, 'builtin' | 'createdAt'> & { createdAt?: string }): Promise<Profile>;
  deleteProfile(id: string): Promise<void>;
  exportProfile(id: string): Promise<boolean>;
  importProfile(): Promise<Profile | null>;

  // benchmarking
  listBenchmarks(): Promise<BenchmarkRun[]>;
  importBenchmarkCsv(meta: { name: string; group: string }): Promise<BenchmarkRun | null>;
  runPresentMon(req: PresentMonRequest): Promise<BenchmarkRun>;
  runMicroBenchmark(meta: { name: string; group: string }): Promise<BenchmarkRun>;
  deleteBenchmark(id: string): Promise<void>;
  compareBenchmarks(baselineIds: string[], candidateIds: string[]): Promise<MetricComparison[]>;
  exportBenchmarkReport(ids: string[]): Promise<boolean>;

  // diagnostics
  exportDiagnostics(): Promise<boolean>;
}
