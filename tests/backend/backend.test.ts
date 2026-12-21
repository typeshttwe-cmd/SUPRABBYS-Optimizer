/**
 * Backend integration tests: Backend + TweakEngine + SimulationExecutor over a
 * MockExecutor standing in for Windows. Verifies the safety contract —
 * simulation never writes to the real executor, live writes are verified and
 * revertible, manual managers are guarded.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Backend, BCD_EDITABLE, isApprovedEnabled, parsePowerPlans, type Platform } from '../../src/backend/backend';
import { buildBenchmarkReport } from '../../src/backend/report';
import { MockExecutor } from '../../src/engine/executors/mock';
import { MemoryHistoryStore } from '../../src/engine/history';
import type { MonitorSample } from '../../src/engine/monitor';
import { TWEAKS } from '../../src/tweaks';

const HW_RAW = JSON.parse(readFileSync(join(__dirname, '../fixtures/hardware-raw.json'), 'utf8'));
const WRITE_CALL = /^(regWrite|regDelete|serviceSetStart|serviceStop|serviceStart|bcdSet|bcdDelete|powerWrite|powerUnhide|taskSet|appxRemove)\b/;

function seededMock() {
  const m = new MockExecutor();
  // Seed every registry/service default so detection has a defined baseline.
  for (const t of TWEAKS)
    for (const a of t.actions) {
      if (a.kind === 'service') m.addService(a.name, a.defaultStartType ?? 'Manual');
    }
  m.setReg('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', 'Discord', { type: 'REG_SZ', data: 'C:\\discord.exe' });
  return m;
}

function makePlatform(over: Partial<Platform> = {}) {
  const files = new Map<string, unknown>();
  const saved: Array<{ name: string; content: string }> = [];
  let nextOpen: { name: string; content: string } | null = null;
  const monitor = { history: [] as MonitorSample[], start() {}, stop() {}, onSample: () => () => {} };
  const real = seededMock();
  // Stand in for WindowsExecutor: a real (non-simulated) executor.
  Object.defineProperty(real, 'simulated', { value: false });
  real.psHandler = (script) => {
    if (script.includes('Win32_Processor')) return { code: 0, stdout: JSON.stringify(HW_RAW), stderr: '' };
    if (script.includes('powercfg /list')) return { code: 0, stdout: 'Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced) *', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const platform: Platform = {
    version: 'test',
    preview: false,
    realExecutor: real,
    history: new MemoryHistoryStore(),
    async readJson(name, fb) {
      return (files.has(name) ? structuredClone(files.get(name)) : fb) as never;
    },
    async writeJson(name, data) {
      files.set(name, structuredClone(data));
    },
    async detectHardwareRaw() {
      return HW_RAW;
    },
    monitor,
    async openTextFile() {
      const f = nextOpen;
      nextOpen = null;
      return f;
    },
    async saveTextFile(name, content) {
      saved.push({ name, content });
      return true;
    },
    async runPresentMon() {
      throw new Error('not available');
    },
    async timerBenchmark() {
      return { sleepRequestedMs: 1, sleepAvgMs: 1.1, sleepP99Ms: 1.6, sleepMaxMs: 2.1, iterations: 300 };
    },
    ...over,
  };
  return { platform, real, files, saved, setOpen: (f: { name: string; content: string }) => (nextOpen = f) };
}

const writes = (m: MockExecutor) => m.calls.filter((c) => WRITE_CALL.test(c));

describe('Backend safety contract', () => {
  it('starts in simulation mode and never writes to the real system', async () => {
    const { platform, real } = makePlatform();
    const b = new Backend(platform);
    expect((await b.getSettings()).mode).toBe('simulation');
    const ids = TWEAKS.filter((t) => t.risk === 'Low' && !t.tags.includes('Irreversible')).map((t) => t.id).slice(0, 40);
    const res = await b.apply(ids);
    expect(res.results.some((r) => r.ok && !r.skipped)).toBe(true);
    for (const r of res.results) if (r.ok && !r.skipped) expect(r.simulated).toBe(true);
    await b.revertAll();
    await b.setServiceStart('SysMain', 'Disabled');
    await b.registrySet('HKCU\\Software\\Test', 'X', 'REG_DWORD', 1);
    await b.bcdSet('disabledynamictick', 'Yes');
    expect(writes(real)).toEqual([]);
    expect(res.restorePoint).toBeUndefined();
  });

  it('live mode writes, verifies and reverts to the exact previous value', async () => {
    const { platform, real } = makePlatform();
    const b = new Backend(platform);
    await b.setMode('live');
    real.setReg('HKCU\\Control Panel\\Mouse', 'MouseSpeed', { type: 'REG_SZ', data: '1' });
    const t = TWEAKS.find((x) => x.actions.some((a) => a.kind === 'registry' && a.name === 'MouseSpeed'))!;
    const r = await b.apply([t.id]);
    expect(r.results[0]).toMatchObject({ ok: true, simulated: false, verified: true });
    expect(writes(real).length).toBeGreaterThan(0);
    const rv = await b.revert(t.id);
    expect(rv.ok).toBe(true);
    expect(real.getReg('HKCU\\Control Panel\\Mouse', 'MouseSpeed')?.data).toBe('1');
  });

  it('refuses live mode in the browser preview', async () => {
    const { platform } = makePlatform({ preview: true });
    const b = new Backend(platform);
    await expect(b.setMode('live')).rejects.toThrow(/not available/);
  });

  it('requests a restore point before multi-tweak live batches only', async () => {
    const { platform, real } = makePlatform();
    const b = new Backend(platform);
    await b.setMode('live');
    const scripts: string[] = [];
    const prev = real.psHandler!;
    real.psHandler = (s, v) => {
      scripts.push(s);
      return prev(s, v);
    };
    const two = TWEAKS.filter((t) => t.actions.every((a) => a.kind === 'registry') && t.risk === 'Low').slice(0, 2).map((t) => t.id);
    const res = await b.apply(two);
    expect(res.restorePoint).toBeDefined();
    expect(scripts.some((s) => s.includes('Checkpoint-Computer'))).toBe(true);
  });

  it('BCD manager only accepts allow-listed elements and values', async () => {
    const { platform } = makePlatform();
    const b = new Backend(platform);
    expect(() => b.bcdSet('osdevice', 'partition=C:')).toThrow(/cannot be edited/);
    expect(() => b.bcdSet('path', '\\evil.efi')).toThrow(/cannot be edited/);
    expect(() => b.bcdSet('nx', 'AlwaysOff')).toThrow(/not an allowed value/);
    expect(() => b.bcdSet('useplatformclock', 'Yes; bcdedit /delete')).toThrow(/not an allowed value/);
    expect(Object.keys(BCD_EDITABLE)).not.toContain('device');
    const r = await b.bcdSet('disabledynamictick', 'Yes');
    expect(r.ok).toBe(true);
  });

  it('manual changes are recorded in history and revertible', async () => {
    const { platform } = makePlatform();
    const b = new Backend(platform);
    await b.registrySet('HKCU\\Software\\SuprabbysTest', 'Value', 'REG_DWORD', 7);
    const listing = await b.registryList('HKCU\\Software\\SuprabbysTest');
    expect(listing.values.find((v) => v.name === 'Value')?.data).toBe(7);
    const rec = (await b.getHistory())[0]!;
    expect(rec.adhoc).toBeDefined();
    const rv = await b.revert(rec.tweakId);
    expect(rv.ok).toBe(true);
    const after = await b.registryList('HKCU\\Software\\SuprabbysTest');
    expect(after.values.find((v) => v.name === 'Value')).toBeUndefined();
  });
});

describe('Startup & power plan helpers', () => {
  it('decodes StartupApproved flags like Task Manager', () => {
    expect(isApprovedEnabled('020000000000000000000000')).toBe(true);
    expect(isApprovedEnabled('060000000000000000000000')).toBe(true);
    expect(isApprovedEnabled('030000000000000000000000')).toBe(false);
    expect(isApprovedEnabled('07000000a1b2c3d4e5f60708')).toBe(false);
    expect(isApprovedEnabled(null)).toBe(true);
  });

  it('lists startup entries and toggles them through StartupApproved', async () => {
    const { platform } = makePlatform();
    const b = new Backend(platform);
    const items = await b.listStartup();
    const discord = items.find((i) => i.name.toLowerCase() === 'discord')!;
    expect(discord.enabled).toBe(true);
    await b.setStartupEnabled(discord, false);
    expect((await b.listStartup()).find((i) => i.name.toLowerCase() === 'discord')!.enabled).toBe(false);
  });

  it('parses powercfg /list output', () => {
    const out = [
      'Existing Power Schemes (* Active)',
      '-----------------------------------',
      'Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced)',
      'Power Scheme GUID: e9a42b02-d5df-448d-aa00-03f14749eb61  (Ultimate Performance) *',
    ].join('\r\n');
    expect(parsePowerPlans(out)).toEqual([
      { guid: '381b4222-f694-41f0-9685-ff5bb260df2e', name: 'Balanced', active: false },
      { guid: 'e9a42b02-d5df-448d-aa00-03f14749eb61', name: 'Ultimate Performance', active: true },
    ]);
  });

  it('rejects malformed power plan GUIDs', async () => {
    const { platform } = makePlatform();
    const b = new Backend(platform);
    expect(() => b.setActivePowerPlan('x; Remove-Item C:\\')).toThrow();
  });
});

describe('Profiles', () => {
  it('round-trips export/import and drops unknown tweak ids', async () => {
    const { platform, saved, setOpen } = makePlatform();
    const b = new Backend(platform);
    const p = await b.saveProfile({ id: 'custom-1', name: 'Mine', description: 'd', tweakIds: [TWEAKS[0]!.id, 'not.a-tweak', TWEAKS[0]!.id] });
    expect(p.tweakIds).toEqual([TWEAKS[0]!.id]);
    await b.exportProfile('custom-1');
    setOpen({ name: 'x.json', content: saved[0]!.content });
    const imported = await b.importProfile();
    expect(imported?.tweakIds).toEqual([TWEAKS[0]!.id]);
    expect(imported?.id).not.toBe('custom-1');
  });

  it('rejects non-profile files and protects built-ins', async () => {
    const { platform, setOpen } = makePlatform();
    const b = new Backend(platform);
    setOpen({ name: 'x.json', content: '{"hello":1}' });
    await expect(b.importProfile()).rejects.toThrow(/Not a SUPRABBYS profile/);
    await expect(b.saveProfile({ id: 'builtin.balanced', name: 'x', description: '', tweakIds: [] })).rejects.toThrow(/Built-in/);
  });
});

describe('Profile runs', () => {
  it('undoes only the last profile, and restoreDefaults clears everything', async () => {
    const b = new Backend(makePlatform().platform);
    const [one, two] = ['windows.disable-lockscreen-tips', 'windows.explorer-show-file-extensions'] as const;
    await b.applyProfile({ id: 'p1', name: 'One' }, [one]);
    await b.applyProfile({ id: 'p2', name: 'Two' }, [two]);
    expect((await b.undoLastProfile()).profile.name).toBe('Two');
    expect((await b.getLastProfile())?.name).toBe('One');
    const s = await b.detect([one, two]);
    expect(s.map((x) => x.status === 'Applied')).toEqual([true, false]);
    await b.restoreDefaults();
    expect(await b.getLastProfile()).toBeNull();
    expect((await b.detect([one]))[0]!.status).not.toBe('Applied');
    await expect(b.undoLastProfile()).rejects.toThrow(/no profile/i);
  });
});

describe('Benchmarks', () => {
  const csv = (ft: number, n = 400) => ['Application,ProcessID,MsBetweenPresents', ...Array.from({ length: n }, (_, i) => `game.exe,1,${i % 50 === 0 ? ft * 3 : ft}`)].join('\n');

  it('imports captures, compares groups and builds an escaped HTML report', async () => {
    const { platform, saved, setOpen } = makePlatform();
    const b = new Backend(platform);
    setOpen({ name: 'a.csv', content: csv(10) });
    const a = (await b.importBenchmarkCsv({ name: '<script>alert(1)</script>', group: 'Baseline' }))!;
    setOpen({ name: 'b.csv', content: csv(8) });
    const c = (await b.importBenchmarkCsv({ name: 'After', group: 'After' }))!;
    expect(a.stats!.avgFps).toBeLessThan(c.stats!.avgFps);
    const cmp = await b.compareBenchmarks([a.id], [c.id]);
    expect(cmp.find((m) => m.metric === 'Average FPS')!.verdict).toBe('improved');
    const runs = await b.listBenchmarks();
    await b.exportBenchmarks([a.id, c.id], 'html', buildBenchmarkReport(runs, cmp, ['Baseline', 'After']));
    const html = saved.at(-1)!.content;
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
    await b.exportBenchmarks([], 'csv');
    expect(saved.at(-1)!.content.trim().split('\n')).toHaveLength(3);
    await b.exportBenchmarks([c.id], 'json');
    expect(JSON.parse(saved.at(-1)!.content).runs).toHaveLength(1);
  });

  it('builds a report without comparison data', () => {
    expect(buildBenchmarkReport([], null, [])).toContain('<!DOCTYPE html>');
  });
});
