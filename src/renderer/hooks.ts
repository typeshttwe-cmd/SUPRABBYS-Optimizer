import { useEffect, useRef, useState } from 'react';
import type { MonitorSample } from '../engine/monitor';
import { api } from './bridge';

/** Subscribes to the live monitor while mounted; keeps the last `keep` samples. */
export function useMonitor(keep = 60, enabled = true): MonitorSample[] {
  const [samples, setSamples] = useState<MonitorSample[]>([]);
  const buf = useRef<MonitorSample[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void api()
      .getMonitorHistory()
      .then((h) => {
        if (!alive) return;
        buf.current = h.slice(-keep);
        setSamples(buf.current);
      });
    // Nothing is sampled while the window is minimized or fully covered.
    let on = false;
    const sync = () => {
      const want = !document.hidden;
      if (want === on) return;
      on = want;
      void (want ? api().startMonitor() : api().stopMonitor());
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    const off = api().onMonitorSample((s) => {
      buf.current = [...buf.current.slice(-(keep - 1)), s];
      setSamples(buf.current);
    });
    return () => {
      alive = false;
      off();
      document.removeEventListener('visibilitychange', sync);
      if (on) void api().stopMonitor();
    };
  }, [keep, enabled]);
  return samples;
}

/** Load async data once (and on demand) with loading/error state. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    fnRef
      .current()
      .then((data) => alive && setState({ data, error: null, loading: false }))
      .catch((e: Error) => alive && setState({ data: null, error: e.message, loading: false }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, ...deps]);
  return { ...state, reload: () => setTick((t) => t + 1) };
}
