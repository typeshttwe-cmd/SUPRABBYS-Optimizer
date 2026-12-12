import { lazy, Suspense, type ComponentType, type LazyExoticComponent } from 'react';
import { TOOL_SECTIONS, type ToolId } from '../nav';
import { useStore } from '../store';
import { ServiceManager } from './CategoryPage';
import { PageHead } from '../components/ui';

const TOOLS: Record<Exclude<ToolId, 'services'>, LazyExoticComponent<ComponentType>> = {
  history: lazy(() => import('./HistoryPage')),
  startup: lazy(() => import('./StartupPage')),
  registry: lazy(() => import('./RegistryPage')),
  bcd: lazy(() => import('./BcdPage')),
  diagnostics: lazy(() => import('./DiagnosticsPage')),
  benchmark: lazy(() => import('./BenchmarkPage')),
};

/** System tools. The tool pages render their own header; this adds the tool rail. */
export default function ToolsPage() {
  const sub = useStore((s) => s.sub);
  const navigate = useStore((s) => s.navigate);
  const current = TOOL_SECTIONS.find((t) => t.id === sub) ?? TOOL_SECTIONS[0]!;
  const Tool = current.id === 'services' ? null : TOOLS[current.id];
  return (
    <>
      <div className="segmented" role="tablist" aria-label="Tools" style={{ marginTop: 0 }}>
        {TOOL_SECTIONS.map((t) => (
          <button key={t.id} role="tab" aria-selected={t.id === current.id} className="seg" onClick={() => navigate('tools', t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <Suspense fallback={<div className="skeleton" style={{ height: 240 }} />}>
        {Tool ? (
          <Tool />
        ) : (
          <>
            <PageHead title="Services" description={current.description} />
            <ServiceManager />
          </>
        )}
      </Suspense>
    </>
  );
}
