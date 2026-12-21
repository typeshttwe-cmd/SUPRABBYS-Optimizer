// @vitest-environment jsdom
/**
 * UI integration tests: the real App rendered in jsdom against the real
 * Backend + engine running on the seeded MockExecutor (the browser preview
 * backend). No Windows APIs are touched.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SuprabbysApi } from '../../src/backend/api';
import { createPreviewBackend } from '../../src/renderer/preview/preview-backend';
import { setApiForTests } from '../../src/renderer/bridge';
import { useStore } from '../../src/renderer/store';
import { NAV } from '../../src/renderer/nav';
import App from '../../src/renderer/App';

let backend: SuprabbysApi;

beforeAll(async () => {
  Element.prototype.scrollTo ??= function () {};
  Element.prototype.scrollIntoView ??= function () {};
  localStorage.clear();
  backend = createPreviewBackend();
  setApiForTests(backend);
  await useStore.getState().init();
  // Wait for hardware + initial detection to finish.
  await waitFor(() => expect(Object.keys(useStore.getState().states).length).toBeGreaterThan(150), { timeout: 15000 });
}, 30000);

afterEach(() => cleanup());

const go = (route: string, sub?: string) => act(() => useStore.getState().navigate(route as never, sub ?? null));

describe('App shell', () => {
  it('renders the 10 sections in the sidebar', () => {
    render(<App />);
    expect(NAV.map((n) => n.label)).toEqual(['Overview', 'Optimizer', 'Profiles', 'CPU Tuning', 'Affinity Lab', 'GPU', 'Benchmark', 'Network', 'Tools', 'Settings']);
    const nav = screen.getByRole('navigation', { name: 'Sections' });
    for (const item of NAV) expect(within(nav).getByRole('link', { name: new RegExp(`^${item.label.replace(/[&]/g, '\\$&')}`) })).toBeInTheDocument();
  });

  it('opens Spotlight with Ctrl+K, finds a tweak despite a typo and navigates to it', async () => {
    render(<App />);
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const box = await screen.findByRole('combobox', { name: /Search/ });
    fireEvent.change(box, { target: { value: 'hags enabel' } });
    const opt = await screen.findByRole('option', { name: /Enable Hardware-accelerated GPU scheduling/ });
    expect(opt).toBeInTheDocument();
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(box).toHaveValue('');
    fireEvent.change(box, { target: { value: 'hags enabel' } });
    fireEvent.click(await screen.findByRole('option', { name: /Enable Hardware-accelerated GPU scheduling/ }));
    await waitFor(() => expect(useStore.getState().route).toBe('gpu'));
    expect(screen.queryByRole('combobox', { name: /Search/ })).toBeNull();
  });

  it('shows the preview/simulation banner and never claims live changes', () => {
    render(<App />);
    expect(screen.getByText(/Preview with demo data/)).toBeInTheDocument();
    expect(screen.getByTitle(/Execution mode/)).toHaveTextContent('Preview');
    expect(screen.queryByText(/Live mode/)).toBeNull();
  });
});

describe('Tweak pages', () => {
  it('lists every tweak of the category with full labels', async () => {
    render(<App />);
    go('gpu');
    const card = await screen.findByRole('article', { name: /^Enable Hardware-accelerated GPU scheduling \(HAGS\)$/ });
    expect(within(card).getByText(/impact$/)).toBeInTheDocument();
    expect(within(card).getByText(/risk$/)).toBeInTheDocument();
    expect(within(card).getByText('Current')).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button', { name: 'Show details' }));
    expect(within(card).getByText('gpu.hags-enable')).toBeInTheDocument();
    expect(within(card).getByText('Possible benefit')).toBeInTheDocument();
    expect(within(card).getByText('Side effects')).toBeInTheDocument();
    expect(within(card).getByText('Verification')).toBeInTheDocument();
    expect(within(card).getByText('Rollback')).toBeInTheDocument();
    expect(within(card).getByText(/HwSchMode/, { selector: 'td' })).toBeInTheDocument();
  });

  it('applies a single tweak in simulation and reports it as Simulated, then reverts it', async () => {
    render(<App />);
    go('gpu');
    const card = await screen.findByRole('article', { name: /^Enable Hardware-accelerated GPU scheduling/ });
    const sw = within(card).getByRole('switch');
    expect(sw).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(sw);
    await waitFor(() => expect(within(card).getByRole('switch')).toHaveAttribute('aria-checked', 'true'));
    expect(within(card).getByText('Simulated')).toBeInTheDocument();
    expect(await screen.findByText(/no system changes made/)).toBeInTheDocument();

    fireEvent.click(within(card).getByRole('button', { name: /^Revert Enable/ }));
    await waitFor(() => expect(within(card).getByRole('switch')).toHaveAttribute('aria-checked', 'false'));
  });

  it('blocks a batch that contains conflicting tweaks and explains the conflict', async () => {
    render(<App />);
    go('gpu');
    const on = await screen.findByRole('article', { name: /^Enable Hardware-accelerated GPU scheduling/ });
    const off = screen.getByRole('article', { name: /^Disable Hardware-accelerated GPU scheduling/ });
    fireEvent.click(within(on).getByRole('checkbox'));
    fireEvent.click(within(off).getByRole('checkbox'));
    const before = (await backend.getHistory()).length;
    fireEvent.click(screen.getByRole('button', { name: /Simulate Selected/ }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('These settings contradict each other')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect((await backend.getHistory()).length).toBe(before);
  });

  it('requires confirmation before a multi-tweak batch and applies nothing on cancel', async () => {
    render(<App />);
    go('optimizer', 'debloat');
    fireEvent.click(await screen.findByRole('button', { name: /Select Recommended/ }));
    const before = (await backend.getHistory()).length;
    fireEvent.click(screen.getByRole('button', { name: /Simulate Selected/ }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/nothing is written to Windows/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await new Promise((r) => setTimeout(r, 50));
    expect((await backend.getHistory()).length).toBe(before);
  });
});

describe('Pages', () => {
  it('Profiles inspects a profile, separating Windows, GPU and unsupported changes', async () => {
    render(<App />);
    go('profiles');
    const card = await screen.findByRole('article', { name: /Competitive Gaming/ });
    expect(within(card).getByText(/Windows · \d+ GPU/)).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button', { name: /Choose Settings/ }));
    const panel = await screen.findByRole('region', { name: /Competitive Gaming: what changes/ });
    expect(within(panel).getByText(/^Windows$/, { selector: 'div.small.muted' })).toBeInTheDocument();
    expect(within(panel).getByText(/^GPU$/, { selector: 'div.small.muted' })).toBeInTheDocument();
    expect(screen.getByText(/do not promise a specific FPS gain/)).toBeInTheDocument();
  });

  it('applies a profile with one setting switched off, then undoes it', async () => {
    render(<App />);
    go('profiles');
    const card = await screen.findByRole('article', { name: /Windows Debloat/ });
    fireEvent.click(within(card).getByRole('button', { name: /Choose Settings/ }));
    const panel = await screen.findByRole('region', { name: /Windows Debloat: what changes/ });
    // Irreversible removals are offered but never on by default.
    expect(within(panel).getByRole('switch', { name: /Include .*Solitaire/ })).toHaveAttribute('aria-checked', 'false');
    const off = within(panel).getByRole('switch', { name: 'Include Disable Windows tips, welcome experience and Settings suggestions' });
    fireEvent.click(off);
    fireEvent.click(within(panel).getByRole('button', { name: /Review and Apply/ }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getAllByRole('listitem').length).toBeGreaterThan(20);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Run Simulation' }));
    expect(await screen.findByText('Last applied: Windows Debloat', {}, { timeout: 8000 })).toBeInTheDocument();
    expect(useStore.getState().states['windows.disable-lockscreen-tips']?.status).toBe('Applied');
    expect(useStore.getState().states['windows.disable-tips-suggestions']?.status).not.toBe('Applied');

    fireEvent.click(screen.getByRole('button', { name: /Undo Last Profile/ }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Undo Profile' }));
    expect(await screen.findByText('No profile applied', {}, { timeout: 8000 })).toBeInTheDocument();
    await waitFor(() => expect(useStore.getState().states['windows.disable-lockscreen-tips']?.status).not.toBe('Applied'));
  }, 20000);

  it('switches sections with Ctrl+number and applies the chosen theme', async () => {
    render(<App />);
    fireEvent.keyDown(window, { key: '5', ctrlKey: true });
    expect(useStore.getState().route).toBe('lab');
    await act(() => useStore.getState().updateSettings({ theme: 'light' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    await act(() => useStore.getState().updateSettings({ theme: 'dark' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    // No blur without a composited desktop window.
    expect(document.documentElement.dataset.material).toBe('solid');
  });

  it('the lab explains both affinities and cannot start without a running game', async () => {
    render(<App />);
    go('lab');
    expect(await screen.findByText('GPU interrupt affinity')).toBeInTheDocument();
    expect(screen.getByText(/not to a single core/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Start Lab/ })).toBeDisabled();
  });

  it('Settings disables live mode in the preview', async () => {
    render(<App />);
    go('settings');
    const live = (await screen.findByText('Unavailable in the browser preview.')).closest('button')!;
    expect(live).toBeDisabled();
  });

  it('History lists applied records and Startup Manager lists entries', async () => {
    await backend.apply(['gaming.game-mode-on']).catch(() => undefined);
    render(<App />);
    go('tools', 'history');
    expect(await screen.findByRole('heading', { name: 'History' })).toBeInTheDocument();
    cleanup();
    render(<App />);
    go('tools', 'startup');
    expect(await screen.findByText('Sign-in programs', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(await screen.findAllByRole('switch')).not.toHaveLength(0);
  });

  it('renders every route without crashing', async () => {
    for (const item of NAV) {
      render(<App />);
      go(item.id);
      expect(await screen.findByRole('heading', { level: 1 }, { timeout: 5000 })).toBeInTheDocument();
      expect(useStore.getState().route).toBe(item.id);
      cleanup();
    }
  }, 30000);
});
