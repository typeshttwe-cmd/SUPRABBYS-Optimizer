import { lazy, Suspense, useEffect, type ComponentType, type LazyExoticComponent } from 'react';
import { FlaskConical } from 'lucide-react';
import { ConfirmHost } from './components/confirm';
import { CommandPalette, Sidebar, Titlebar } from './components/Shell';
import { Toasts } from './components/ui';
import { navById, type RouteId } from './nav';
import { useStore } from './store';
import Dashboard from './pages/Dashboard';

const PAGES: Record<Exclude<RouteId, 'dashboard'>, LazyExoticComponent<ComponentType>> = {
  tweaks: lazy(() => import('./pages/WindowsTweaksPage')),
  gpu: lazy(() => import('./pages/GpuPage')),
  cpuram: lazy(() => import('./pages/CpuRamPage')),
  profiles: lazy(() => import('./pages/ProfilesPage')),
  network: lazy(() => import('./pages/NetworkPage')),
  tools: lazy(() => import('./pages/ToolsPage')),
  settings: lazy(() => import('./pages/SettingsPage')),
};

function ModeBanner() {
  const status = useStore((s) => s.status);
  const navigate = useStore((s) => s.navigate);
  const route = useStore((s) => s.route);
  if (!status || status.mode === 'live' || route === 'settings') return null;
  return (
    <div className="banner sim" role="note">
      <FlaskConical size={15} aria-hidden="true" />
      {status.preview ? (
        <span>
          <strong>Preview with demo data.</strong> This browser preview runs the real engine against a simulated system. Install the desktop app to optimize Windows.
        </span>
      ) : (
        <span>
          <strong>Simulation mode.</strong> SUPRABBYS reads your real configuration but writes nothing — changes are held in memory and marked “Simulated”.
        </span>
      )}
      {!status.preview ? (
        <button className="btn sm" onClick={() => navigate('settings')}>
          Switch to Live Mode
        </button>
      ) : null}
    </div>
  );
}

/** After a Spotlight jump, scroll the target into view and highlight it briefly. */
function useFocusTarget() {
  const focusId = useStore((s) => s.focusId);
  const route = useStore((s) => s.route);
  const sub = useStore((s) => s.sub);
  useEffect(() => {
    if (!focusId) return;
    let tries = 0;
    let timer = 0;
    const find = () => {
      // NVIDIA rows only exist when NVAPI loaded; fall back to the panel itself.
      const el = document.getElementById(focusId) ?? (tries > 12 && focusId.startsWith('nv-') ? document.getElementById('nv-settings') : null);
      if (el) {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el.classList.remove('flash');
        void el.offsetWidth;
        el.classList.add('flash');
        useStore.setState({ focusId: null });
        return;
      }
      if (++tries < 40) timer = window.setTimeout(find, 75);
    };
    find();
    return () => window.clearTimeout(timer);
  }, [focusId, route, sub]);
}

export default function App() {
  const route = useStore((s) => s.route);
  const sub = useStore((s) => s.sub);
  const accent = useStore((s) => s.settings?.accent);
  const reduceMotion = useStore((s) => s.settings?.reduceMotion);
  useFocusTarget();

  useEffect(() => {
    document.documentElement.dataset.accent = accent ?? 'blue';
    document.documentElement.dataset.reduceMotion = String(!!reduceMotion);
  }, [accent, reduceMotion]);

  useEffect(() => {
    document.title = `${navById(route).label} · SUPRABBYS`;
  }, [route]);

  const Page = route === 'dashboard' ? null : PAGES[route];
  return (
    <div className="app">
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <Titlebar />
      <Sidebar />
      <main className="main" id="main" tabIndex={-1}>
        <div className="page" key={`${route}/${sub ?? ''}`}>
          <ModeBanner />
          <Suspense fallback={<div className="skeleton" style={{ height: 240 }} />}>{Page ? <Page /> : <Dashboard />}</Suspense>
        </div>
      </main>
      <CommandPalette />
      <ConfirmHost />
      <Toasts />
    </div>
  );
}
