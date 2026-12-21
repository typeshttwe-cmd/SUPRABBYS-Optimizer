/**
 * Electron main process. Hosts the Backend and exposes it to the renderer over
 * a single whitelisted IPC channel. The renderer has no Node access.
 */
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { join } from 'node:path';
import { Backend } from '../src/backend/backend';
import type { SuprabbysApi } from '../src/backend/api';
import { createNodePlatform } from '../src/node/platform';

const isDev = !!process.env.VITE_DEV_SERVER_URL;
let win: BrowserWindow | null = null;

/** Methods the renderer may call. Event subscriptions are handled separately. */
const METHODS: Array<keyof SuprabbysApi> = [
  'getStatus', 'getSettings', 'updateSettings', 'setMode',
  'detect', 'apply', 'revert', 'revertBatch', 'revertAll', 'conflicts',
  'getHistory', 'clearSimulatedHistory', 'getLogs',
  'getHardware', 'getRecommendations', 'startMonitor', 'stopMonitor', 'getMonitorHistory',
  'listServices', 'setServiceStart', 'listStartup', 'setStartupEnabled', 'registryList', 'registrySet', 'registryDelete',
  'bcdRead', 'bcdSet', 'listPowerPlans', 'setActivePowerPlan', 'createRestorePoint', 'elevate',
  'listProfiles', 'saveProfile', 'deleteProfile', 'exportProfile', 'importProfile',
  'listBenchmarks', 'importBenchmarkCsv', 'runCapture', 'cancelCapture', 'runMicroBenchmark', 'deleteBenchmark', 'compareBenchmarks', 'exportBenchmarks', 'getTopology', 'listGames', 'saveGameConfig', 'deleteGameConfig', 'restoreAffinity', 'runLab', 'listLabs', 'deleteLab', 'runCpuBenchmark', 'listCpuBenchmarks', 'applyProfile', 'getLastProfile', 'undoLastProfile', 'restoreDefaults',
  'exportDiagnostics',
  'getGpuDetails',
  'setNvidiaSetting',
];

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1080,
    minHeight: 680,
    backgroundColor: '#0e0f11',
    title: 'SUPRABBYS',
    show: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0e0f11', symbolColor: '#9aa0aa', height: 40 },
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.once('ready-to-show', () => win?.show());
  // Never navigate away or open windows from the renderer; external links go to the browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!isDev || !url.startsWith(process.env.VITE_DEV_SERVER_URL!)) e.preventDefault();
  });
  if (isDev) void win.loadURL(process.env.VITE_DEV_SERVER_URL!);
  else void win.loadFile(join(__dirname, '../renderer/index.html'));
}

app.whenReady().then(() => {
  const platform = createNodePlatform({
    dataDir: app.getPath('userData'),
    version: app.getVersion(),
    dialogs: {
      async open(title, extensions) {
        const r = await dialog.showOpenDialog(win!, { title, properties: ['openFile'], filters: [{ name: extensions.join(', ').toUpperCase(), extensions }] });
        return r.canceled ? null : (r.filePaths[0] ?? null);
      },
      async save(defaultName, extensions) {
        const r = await dialog.showSaveDialog(win!, { defaultPath: defaultName, filters: [{ name: extensions.join(', ').toUpperCase(), extensions }] });
        return r.canceled ? null : (r.filePath ?? null);
      },
    },
  });
  const backend = new Backend(platform);

  ipcMain.handle('api', async (event, method: string, args: unknown[]) => {
    if (event.senderFrame?.url && !isDev && !event.senderFrame.url.startsWith('file://')) throw new Error('Untrusted sender');
    if (!METHODS.includes(method as keyof SuprabbysApi)) throw new Error(`Unknown method ${method}`);
    const fn = (backend as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!;
    return fn.apply(backend, Array.isArray(args) ? args : []);
  });

  backend.onLog((e) => win?.webContents.send('event:log', e));
  backend.onMonitorSample((s) => win?.webContents.send('event:monitor', s));

  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
  app.on('before-quit', () => void backend.stopMonitor());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
