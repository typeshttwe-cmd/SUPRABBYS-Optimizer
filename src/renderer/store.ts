import { create } from 'zustand';
import type { AppStatus, BatchResult, Settings } from '../backend/api';
import type { HardwareInfo } from '../engine/hardware';
import type { TweakState } from '../engine/types';
import { api } from './bridge';
import { areaOf, locationOfArea, parseHash, type RouteId } from './nav';
import { TWEAKS } from './tweak-data';

export interface Toast {
  id: number;
  kind: 'ok' | 'error' | 'info' | 'sim' | 'warn';
  title: string;
  body?: string;
}

interface State {
  ready: boolean;
  status: AppStatus | null;
  settings: Settings | null;
  hardware: HardwareInfo | null;
  states: Record<string, TweakState>;
  detecting: boolean;
  busy: Set<string>;
  route: RouteId;
  /** Second-level section (tweak category, tool), or null for the default. */
  sub: string | null;
  /** Element to scroll to and highlight after navigation (e.g. a tweak id). */
  focusId: string | null;
  toasts: Toast[];
  paletteOpen: boolean;

  init(): Promise<void>;
  navigate(r: RouteId, sub?: string | null, focusId?: string | null): void;
  refreshStatus(): Promise<void>;
  refreshStates(ids?: string[]): Promise<void>;
  setBusy(ids: string[], on: boolean): void;
  toast(t: Omit<Toast, 'id'>): void;
  dismissToast(id: number): void;
  setPalette(open: boolean): void;
  updateSettings(patch: Partial<Settings>): Promise<void>;
  /** Apply tweaks and summarize the outcome as a toast. Confirmation dialogs happen in the UI before calling this. */
  applyTweaks(ids: string[], opts?: { confirmIrreversible?: boolean; profile?: { id: string; name: string } }): Promise<BatchResult | null>;
  revertTweak(id: string): Promise<void>;
}

const fromHash = () => parseHash(window.location.hash);

let toastId = 0;
const DETECT_BATCH = 24;

export const useStore = create<State>((set, get) => ({
  ready: false,
  status: null,
  settings: null,
  hardware: null,
  states: {},
  detecting: false,
  busy: new Set(),
  route: fromHash().route,
  sub: fromHash().sub,
  focusId: null,
  toasts: [],
  paletteOpen: false,

  async init() {
    const [status, settings] = await Promise.all([api().getStatus(), api().getSettings()]);
    set({ status, settings, ready: true });
    window.addEventListener('hashchange', () => set(fromHash()));
    // Hardware first (compatibility depends on it), then detection.
    void api()
      .getHardware()
      .then(async (hardware) => {
        set({ hardware });
        await get().refreshStatus();
        await get().refreshStates();
      });
  },

  navigate(r, sub = null, focusId = null) {
    const hash = `#/${r}${sub ? `/${sub}` : ''}`;
    if (window.location.hash !== hash) window.history.pushState(null, '', hash);
    set({ route: r, sub, focusId, paletteOpen: false });
    if (!focusId) document.getElementById('main')?.scrollTo({ top: 0 });
  },

  async refreshStatus() {
    set({ status: await api().getStatus() });
  },

  async refreshStates(ids) {
    const merge = (list: TweakState[]) =>
      set((s) => {
        const states = { ...s.states };
        for (const st of list) states[st.id] = st;
        return { states };
      });
    if (ids) {
      merge(await api().detect(ids));
      return;
    }
    // Full scan: real detection takes tens of seconds, so stream results in
    // batches, starting with the category on screen.
    set({ detecting: true });
    try {
      const route = get().route;
      const all = [...TWEAKS].sort((a, b) => Number(locationOfArea(areaOf(b)).route === route) - Number(locationOfArea(areaOf(a)).route === route)).map((t) => t.id);
      for (let i = 0; i < all.length; i += DETECT_BATCH) merge(await api().detect(all.slice(i, i + DETECT_BATCH)));
    } finally {
      set({ detecting: false });
    }
  },

  setBusy(ids, on) {
    set((s) => {
      const busy = new Set(s.busy);
      for (const id of ids) {
        if (on) busy.add(id);
        else busy.delete(id);
      }
      return { busy };
    });
  },

  toast(t) {
    const id = ++toastId;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { ...t, id }] }));
    setTimeout(() => get().dismissToast(id), t.kind === 'error' ? 9000 : 5000);
  },
  dismissToast(id) {
    set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) }));
  },
  setPalette(open) {
    set({ paletteOpen: open });
  },

  async updateSettings(patch) {
    const settings = await api().updateSettings(patch);
    set({ settings });
    await get().refreshStatus();
  },

  async applyTweaks(ids, { profile, ...opts } = {}) {
    if (!ids.length) return null;
    get().setBusy(ids, true);
    try {
      const res = await (profile ? api().applyProfile(profile, ids, opts) : api().apply(ids, opts));
      const applied = res.results.filter((r) => r.ok && !r.skipped);
      const skipped = res.results.filter((r) => r.skipped);
      const failed = res.results.filter((r) => !r.ok && !r.skipped);
      const sim = res.results.some((r) => r.simulated);
      const parts = [`${applied.length} ${sim ? 'simulated' : 'applied'}`];
      if (skipped.length) parts.push(`${skipped.length} skipped`);
      if (failed.length) parts.push(`${failed.length} failed`);
      get().toast({
        kind: failed.length ? 'error' : sim ? 'sim' : 'ok',
        title: sim ? 'Simulated, no system changes made' : failed.length ? 'Completed with errors' : 'Applied and verified',
        body: [parts.join(' · '), failed[0]?.error ? `${failed[0].id}: ${failed[0].error}` : '', res.restorePoint ? res.restorePoint.message : ''].filter(Boolean).join('\n'),
      });
      await get().refreshStates(ids);
      await get().refreshStatus();
      return res;
    } catch (e) {
      get().toast({ kind: 'error', title: 'Apply failed', body: (e as Error).message });
      return null;
    } finally {
      get().setBusy(ids, false);
    }
  },

  async revertTweak(id) {
    get().setBusy([id], true);
    try {
      const r = await api().revert(id);
      get().toast({
        kind: r.ok ? (r.simulated ? 'sim' : 'ok') : 'error',
        title: r.ok ? (r.simulated ? 'Simulated rollback' : 'Reverted') : 'Rollback incomplete',
        body: r.ok ? (r.usedDefaults ? 'No snapshot found — restored Windows defaults.' : 'Previous values restored from snapshot.') : r.error,
      });
      await get().refreshStates([id]);
    } catch (e) {
      get().toast({ kind: 'error', title: 'Rollback failed', body: (e as Error).message });
    } finally {
      get().setBusy([id], false);
    }
  },
}));
