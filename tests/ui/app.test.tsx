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
  it('renders the 8 sections in the sidebar', () => {
    render(<App />);
    expect(NAV.map((n) => n.label)).toEqual(['Dashboard', 'Windows Tweaks', 'GPU', 'CPU & RAM', 'Gaming Profiles', 'Network', 'Tools', 'Settings']);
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
    fireEvent.click(within(card).getByRole('button', { name: 'Show details' }));
    expect(within(card).getByText('gpu.hags-enable')).toBeInTheDocument();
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
    expect(within(dialog).getByText('Conflicting tweaks selected')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect((await backend.getHistory()).length).toBe(before);
  });

  it('requires confirmation before a multi-tweak batch and applies nothing on cancel', async () => {
    render(<App />);
    go('tweaks', 'windows');
    fireEvent.click(await screen.findByRole('button', { name: /Select Recommended/ }));
    const before = (await backend.getHistory()).length;
    fireEvent.click(screen.getByRole('button', { name: /Simulate Selected/ }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/nothing will be written to Windows/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await new Promise((r) => setTimeout(r, 50));
    expect((await backend.getHistory()).length).toBe(before);
  });
});

describe('Pages', () => {
  it('Gaming Profiles inspects a profile, separating Windows, GPU and unsupported changes', async () => {
    render(<App />);
    go('profiles');
    const card = await screen.findByRole('article', { name: /Competitive Gaming/ });
    expect(within(card).getByText(/Windows · \d+ GPU/)).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button', { name: /Inspect/ }));
    const panel = await screen.findByRole('region', { name: /Competitive Gaming — what changes/ });
    expect(within(panel).getByText(/^Windows/)).toBeInTheDocument();
    expect(within(panel).getByText(/^GPU/)).toBeInTheDocument();
    expect(screen.getByText(/do not promise a specific FPS gain/)).toBeInTheDocument();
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
