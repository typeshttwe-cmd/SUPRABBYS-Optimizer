/**
 * SuprabbysApi over Tauri: every method is forwarded to the Rust backend's
 * single `api` command, mirroring the Electron preload bridge.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { SuprabbysApi } from '../backend/api';
import type { LogEntry } from '../engine/types';

type Method = Exclude<keyof SuprabbysApi, 'onLog' | 'onMonitorSample'>;

const METHODS: Method[] = [
  'getStatus', 'getSettings', 'updateSettings', 'setMode',
  'detect', 'apply', 'revert', 'revertBatch', 'revertAll', 'conflicts',
  'getHistory', 'clearSimulatedHistory', 'getLogs',
  'getHardware', 'getRecommendations', 'startMonitor', 'stopMonitor', 'getMonitorHistory',
  'listServices', 'setServiceStart', 'listStartup', 'setStartupEnabled', 'registryList', 'registrySet', 'registryDelete',
  'bcdRead', 'bcdSet', 'listPowerPlans', 'setActivePowerPlan', 'createRestorePoint',
  'listProfiles', 'saveProfile', 'deleteProfile', 'exportProfile', 'importProfile',
  'listBenchmarks', 'importBenchmarkCsv', 'runPresentMon', 'runMicroBenchmark', 'deleteBenchmark', 'compareBenchmarks', 'exportBenchmarkReport',
  'exportDiagnostics',
];

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function createTauriApi(): SuprabbysApi {
  const api: Record<string, unknown> = {};
  for (const m of METHODS) {
    api[m] = (...args: unknown[]) =>
      invoke('api', { method: m, args }).catch((e: unknown) => {
        // Rust returns errors as plain strings; surface them as Errors like the Electron bridge.
        throw e instanceof Error ? e : new Error(String(e));
      });
  }
  api.onLog = (cb: (e: LogEntry) => void) => {
    const off = listen<LogEntry>('log', (ev) => cb(ev.payload));
    return () => void off.then((f) => f());
  };
  // The live monitor is not ported to the Rust backend yet: no samples are sent.
  api.onMonitorSample = () => () => undefined;
  return api as unknown as SuprabbysApi;
}
