import { lazy, Suspense, useEffect, type ComponentType, type LazyExoticComponent } from 'react';
import { FlaskConical } from 'lucide-react';
import { ConfirmHost } from './components/confirm';
import { CommandPalette, Sidebar, Titlebar } from './components/Shell';
import { Toasts } from './components/ui';
import { navById, type RouteId } from './nav';
import { useStore } from './store';
import Dashboard from './pages/Dashboard';
import CategoryPage from './pages/CategoryPage';

const PAGES: Partial<Record<RouteId, LazyExoticComponent<ComponentType>>> = {
  quick: lazy(() => import('./pages/QuickOptimize')),
  startup: lazy(() => import('./pages/StartupPage')),
  registry: lazy(() => import('./pages/RegistryPage')),
  bcd: lazy(() => import('./pages/BcdPage')),
  diagnostics: lazy(() => import('./pages/DiagnosticsPage')),
  benchmark: lazy(() => import('./pages/BenchmarkPage')),
  profiles: lazy(() => import('./pages/ProfilesPage')),
  history: lazy(() => import('./pages/HistoryPage')),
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
          <strong>Simulation mode.</strong> SUPRABBYS reads your real configuration but writes nothing — every change is held in memory and shown as “Simulated”.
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

export default function App() {
  const route = useStore((s) => s.route);
  const accent = useStore((s) => s.settings?.accent);
  const reduceMotion = useStore((s) => s.settings?.reduceMotion);

  useEffect(() => {
    document.documentElement.dataset.accent = accent ?? 'blue';
    document.documentElement.dataset.reduceMotion = String(!!reduceMotion);
  }, [accent, reduceMotion]);

  useEffect(() => {
    document.title = `${navById(route).label} · SUPRABBYS`;
  }, [route]);

  const nav = navById(route);
  const Lazy = PAGES[route];
  let page;
  if (route === 'dashboard') page = <Dashboard />;
  else if (nav.category) page = <CategoryPage key={route} category={nav.category} />;
  else if (Lazy) page = <Lazy />;
  else page = <Dashboard />;

  return (
    <div className="app">
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <Titlebar />
      <Sidebar />
      <main className="main" id="main" tabIndex={-1}>
        <div className="page" key={route}>
          <ModeBanner />
          <Suspense fallback={<div className="skeleton" style={{ height: 240 }} />}>{page}</Suspense>
        </div>
      </main>
      <CommandPalette />
      <ConfirmHost />
      <Toasts />
    </div>
  );
}
