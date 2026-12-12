/**
 * Resolves the backend API: the Electron preload bridge when present,
 * otherwise an in-browser preview backend with demo data (lazy-loaded so it
 * never ships in the Electron code path's critical bundle).
 */
import type { SuprabbysApi } from '../backend/api';

declare global {
  interface Window {
    suprabbys?: SuprabbysApi;
  }
}

let apiPromise: Promise<SuprabbysApi> | null = null;
let resolved: SuprabbysApi | null = null;

export function getApi(): Promise<SuprabbysApi> {
  apiPromise ??= (async () => {
    if (window.suprabbys) return window.suprabbys;
    const tauri = await import('./tauri-bridge');
    if (tauri.isTauri()) return tauri.createTauriApi();
    const { createPreviewBackend } = await import('./preview/preview-backend');
    return createPreviewBackend();
  })().then((a) => (resolved = a));
  return apiPromise;
}

/** Synchronous access after `getApi()` resolved (App waits for it before rendering). */
export function api(): SuprabbysApi {
  if (!resolved) throw new Error('API not ready');
  return resolved;
}

/** Test hook. */
export function setApiForTests(a: SuprabbysApi) {
  resolved = a;
  apiPromise = Promise.resolve(a);
}
