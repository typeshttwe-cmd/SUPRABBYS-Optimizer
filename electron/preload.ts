/**
 * Preload (sandboxed): exposes `window.suprabbys`, forwarding each call over the
 * single "api" IPC channel. No Node APIs reach the renderer; the main process
 * re-validates every method name against its own whitelist.
 */
import { contextBridge, ipcRenderer } from 'electron';

const METHODS = [
  'getStatus', 'getSettings', 'updateSettings', 'setMode', 'detect', 'apply', 'revert', 'revertBatch', 'revertAll', 'conflicts',
  'getHistory', 'clearSimulatedHistory', 'getLogs', 'getHardware', 'getRecommendations', 'startMonitor', 'stopMonitor', 'getMonitorHistory',
  'listServices', 'setServiceStart', 'listStartup', 'setStartupEnabled', 'registryList', 'registrySet', 'registryDelete', 'bcdRead', 'bcdSet',
  'listPowerPlans', 'setActivePowerPlan', 'createRestorePoint', 'elevate', 'listProfiles', 'saveProfile', 'deleteProfile', 'exportProfile', 'importProfile',
  'listBenchmarks', 'importBenchmarkCsv', 'runCapture', 'cancelCapture', 'runMicroBenchmark', 'deleteBenchmark', 'compareBenchmarks', 'exportBenchmarks', 'getTopology', 'listGames', 'saveGameConfig', 'deleteGameConfig', 'restoreAffinity', 'runLab', 'listLabs', 'deleteLab', 'runCpuBenchmark', 'listCpuBenchmarks', 'applyProfile', 'getLastProfile', 'undoLastProfile', 'restoreDefaults', 'exportDiagnostics',
  'getGpuDetails', 'setNvidiaSetting',
] as const;

const subscribe = (channel: string) => (cb: (payload: unknown) => void) => {
  const h = (_: unknown, payload: unknown) => cb(payload);
  ipcRenderer.on(channel, h);
  return () => {
    ipcRenderer.removeListener(channel, h);
  };
};

const api: Record<string, unknown> = {
  onLog: subscribe('event:log'),
  onMonitorSample: subscribe('event:monitor'),
};
for (const m of METHODS) api[m] = (...args: unknown[]) => ipcRenderer.invoke('api', m, args);

contextBridge.exposeInMainWorld('suprabbys', api);
