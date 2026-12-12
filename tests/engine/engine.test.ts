import { TweakEngine } from '../../src/engine/engine';
import { MockExecutor } from '../../src/engine/executors/mock';
import { MemoryHistoryStore } from '../../src/engine/history';
import type { SystemProfile } from '../../src/engine/compat';
import type { TweakDefinition } from '../../src/engine/types';
import { appx, bcdSet, dword, powercfg, ps, service, task } from '../../src/tweaks/define';

const base = {
  description: 'test tweak description',
  technical: 'x'.repeat(100),
  subcategory: 'Test',
  impact: 'Low' as const,
  risk: 'Low' as const,
  restart: 'None' as const,
  compatibility: {},
  tags: [],
};
const K = 'HKLM\\SOFTWARE\\Test';

const defs: TweakDefinition[] = [
  { ...base, id: 'cpu.single', name: 'Single', category: 'cpu', actions: [dword(K, 'A', 1, 0)] },
  { ...base, id: 'cpu.multi', name: 'Multi', category: 'cpu', actions: [dword(K, 'B', 1, null), service('SysMain', 'Disabled', 'Automatic'), bcdSet('disabledynamictick', 'yes')] },
  { ...base, id: 'cpu.failing', name: 'Failing', category: 'cpu', actions: [dword(K, 'C', 5, null), dword(K, 'FAILME', 1, null)] },
  { ...base, id: 'cpu.win11only', name: 'Win11', category: 'cpu', compatibility: { os: ['win11'] }, actions: [dword(K, 'D', 1, null)] },
  { ...base, id: 'gpu.nvidia', name: 'NV', category: 'gpu', compatibility: { gpuVendor: ['nvidia'] }, actions: [dword(K, 'E', 1, null)] },
  { ...base, id: 'services.missing', name: 'Missing svc', category: 'services', actions: [service('DoesNotExist', 'Disabled', 'Manual')] },
  { ...base, id: 'power.parking', name: 'Parking', category: 'power', actions: [powercfg('SUB_PROCESSOR', 'CPMINCORES', 100, undefined, { unhide: true })] },
  { ...base, id: 'windows.task', name: 'Task', category: 'windows', actions: [task('\\Microsoft\\Windows\\Test\\T')] },
  { ...base, id: 'debloat.app', name: 'App', category: 'debloat', tags: ['Irreversible'], warning: 'w', actions: [appx('Microsoft.BingNews', 'Microsoft News')] },
  {
    ...base,
    id: 'network.ps',
    name: 'PS',
    category: 'network',
    actions: [ps({ label: 'toggle', detect: 'DETECT', apply: 'APPLY', revert: 'REVERT', expected: 'on', unsupportedWhen: 'unsupported' })],
  },
];

const win10: SystemProfile = { os: 'win10', build: 19045, cpuVendor: 'amd', gpuVendors: ['amd'], hasBattery: false, systemDiskSsd: true, isAdmin: true };
const win11: SystemProfile = { ...win10, os: 'win11', build: 26100, gpuVendors: ['nvidia'] };

function setup(profile = win11) {
  const exec = new MockExecutor();
  exec.setReg(K, 'A', { type: 'REG_DWORD', data: 0 });
  exec.addService('SysMain', 'Automatic', 'Running');
  exec.setPower('SUB_PROCESSOR', 'CPMINCORES', { ac: 10, dc: 5 });
  exec.state.tasks['\\microsoft\\windows\\test\\t'] = true;
  exec.state.appx.add('microsoft.bingnews');
  let psState = 'off';
  exec.psHandler = (script, vars) => {
    if (script === 'DETECT') return { stdout: psState + '\n', stderr: '', code: 0 };
    if (script === 'APPLY') psState = 'on';
    if (script === 'REVERT') psState = vars?.Previous ?? '';
    return { stdout: '', stderr: '', code: 0 };
  };
  exec.failOn = ['regWrite HKLM\\SOFTWARE\\Test\\FAILME'];
  const history = new MemoryHistoryStore();
  const engine = new TweakEngine(exec, defs, history, profile);
  return { exec, history, engine };
}

describe('TweakEngine', () => {
  it('rejects duplicate ids', () => {
    expect(() => new TweakEngine(new MockExecutor(), [defs[0]!, defs[0]!], new MemoryHistoryStore())).toThrow(/Duplicate/);
  });

  it('detects state per action', async () => {
    const { engine } = setup();
    const s = await engine.detect('cpu.single');
    expect(s.status).toBe('Not Applied');
    expect(s.actions[0]!.current).toContain('0');
    expect(s.actions[0]!.target).toContain('1');
  });

  it('applies, verifies, records snapshot and reverts a registry tweak', async () => {
    const { engine, exec, history } = setup();
    const r = await engine.apply('cpu.single');
    expect(r).toMatchObject({ ok: true, status: 'Applied', verified: true, simulated: true });
    expect(exec.getReg(K, 'A')?.data).toBe(1);
    expect(history.records).toHaveLength(1);
    expect(history.records[0]!.snapshots[0]!.previous).toEqual({ type: 'REG_DWORD', data: 0 });
    expect(history.records[0]!.outcome).toBe('applied');

    const rv = await engine.revert('cpu.single');
    expect(rv.ok).toBe(true);
    expect(rv.usedDefaults).toBe(false);
    expect(exec.getReg(K, 'A')?.data).toBe(0);
    expect(history.records[0]!.outcome).toBe('reverted');
  });

  it('writes the snapshot before changing anything (write-ahead)', async () => {
    const { engine, exec, history } = setup();
    const origWrite = exec.regWrite.bind(exec);
    let savedBeforeWrite = false;
    exec.regWrite = async (...args) => {
      savedBeforeWrite = history.records.some((r) => r.tweakId === 'cpu.single' && r.outcome === 'pending');
      return origWrite(...args);
    };
    await engine.apply('cpu.single');
    expect(savedBeforeWrite).toBe(true);
  });

  it('skips already-applied tweaks', async () => {
    const { engine, exec } = setup();
    await engine.apply('cpu.single');
    const writes = exec.calls.filter((c) => c.startsWith('regWrite')).length;
    const r = await engine.apply('cpu.single');
    expect(r.skipped).toBe('already-applied');
    expect(exec.calls.filter((c) => c.startsWith('regWrite')).length).toBe(writes);
  });

  it('applies multi-kind tweaks and restores everything including absent values', async () => {
    const { engine, exec } = setup();
    const r = await engine.apply('cpu.multi');
    expect(r.ok).toBe(true);
    expect(exec.state.services['sysmain']).toMatchObject({ startType: 'Disabled', status: 'Stopped' });
    expect(exec.state.bcd['disabledynamictick']).toBe('yes');
    await engine.revert('cpu.multi');
    expect(exec.getReg(K, 'B')).toBeNull();
    expect(exec.state.services['sysmain']).toMatchObject({ startType: 'Automatic', status: 'Running' });
    expect(exec.state.bcd['disabledynamictick']).toBeUndefined();
  });

  it('rolls back earlier actions when a later action fails (atomic per tweak)', async () => {
    const { engine, exec, history } = setup();
    const r = await engine.apply('cpu.failing');
    expect(r.ok).toBe(false);
    expect(r.status).toBe('Failed');
    expect(r.rolledBack).toEqual([0]);
    expect(exec.getReg(K, 'C')).toBeNull();
    expect(history.records[0]!.outcome).toBe('failed');
  });

  it('never applies incompatible tweaks', async () => {
    const { engine, exec } = setup(win10);
    const r = await engine.apply('cpu.win11only');
    expect(r.skipped).toBe('incompatible');
    const r2 = await engine.apply('gpu.nvidia');
    expect(r2.skipped).toBe('incompatible');
    expect(exec.calls.some((c) => c.startsWith('regWrite'))).toBe(false);
  });

  it('reports unsupported when the target does not exist', async () => {
    const { engine } = setup();
    expect((await engine.detect('services.missing')).status).toBe('Unsupported');
    expect((await engine.apply('services.missing')).skipped).toBe('unsupported');
  });

  it('handles power settings: AC-only leaves the battery value untouched, restores both', async () => {
    const { engine, exec } = setup();
    await engine.apply('power.parking');
    expect(exec.state.power['sub_processor/cpmincores']).toEqual({ ac: 100, dc: 5 });
    expect(exec.calls).toContain('powerUnhide SUB_PROCESSOR/CPMINCORES');
    await engine.revert('power.parking');
    expect(exec.state.power['sub_processor/cpmincores']).toEqual({ ac: 10, dc: 5 });
  });

  it('handles scheduled tasks', async () => {
    const { engine, exec } = setup();
    await engine.apply('windows.task');
    expect(exec.state.tasks['\\microsoft\\windows\\test\\t']).toBe(false);
    await engine.revert('windows.task');
    expect(exec.state.tasks['\\microsoft\\windows\\test\\t']).toBe(true);
  });

  it('handles PowerShell actions with $Previous on revert', async () => {
    const { engine } = setup();
    expect((await engine.detect('network.ps')).status).toBe('Not Applied');
    expect((await engine.apply('network.ps')).ok).toBe(true);
    expect((await engine.detect('network.ps')).status).toBe('Applied');
    await engine.revert('network.ps');
    expect((await engine.detect('network.ps')).status).toBe('Not Applied');
  });

  it('requires explicit confirmation for irreversible actions and cannot revert them', async () => {
    const { engine, exec } = setup();
    const r = await engine.apply('debloat.app');
    expect(r.skipped).toBe('requires-confirmation');
    expect(exec.state.appx.has('microsoft.bingnews')).toBe(true);
    const r2 = await engine.apply('debloat.app', { confirmIrreversible: true });
    expect(r2.ok).toBe(true);
    expect(exec.state.appx.has('microsoft.bingnews')).toBe(false);
    const rv = await engine.revert('debloat.app');
    expect(rv.ok).toBe(false);
    expect(rv.error).toMatch(/Microsoft Store/);
  });

  it('falls back to Windows defaults when no snapshot exists', async () => {
    const { engine, exec } = setup();
    exec.setReg(K, 'A', { type: 'REG_DWORD', data: 1 });
    const rv = await engine.revert('cpu.single');
    expect(rv.usedDefaults).toBe(true);
    expect(rv.ok).toBe(true);
    expect(exec.getReg(K, 'A')?.data).toBe(0);
  });

  it('bulk applies with one batch id and reverts the batch', async () => {
    const { engine, exec } = setup();
    const { batchId, results } = await engine.applyMany(['cpu.single', 'cpu.multi', 'cpu.failing', 'power.parking']);
    expect(results.map((r) => r.ok)).toEqual([true, true, false, true]);
    const reverted = await engine.revertBatch(batchId);
    expect(reverted).toHaveLength(3);
    expect(reverted.every((r) => r.ok)).toBe(true);
    expect(exec.getReg(K, 'A')?.data).toBe(0);
    expect(exec.state.power['sub_processor/cpmincores']).toEqual({ ac: 10, dc: 5 });
  });

  it('revertAll restores in reverse order', async () => {
    const { engine, exec } = setup();
    await engine.apply('cpu.single');
    await engine.apply('cpu.multi');
    const out = await engine.revertAll();
    expect(out.map((r) => r.id)).toEqual(['cpu.multi', 'cpu.single']);
    expect(exec.getReg(K, 'A')?.data).toBe(0);
  });

  it('reports verification failure when a value does not stick (e.g. policy override)', async () => {
    const { engine, exec } = setup();
    const orig = exec.regWrite.bind(exec);
    exec.regWrite = async (p, n, v) => orig(p, n, { ...v, data: 42 });
    const r = await engine.apply('cpu.single');
    expect(r.ok).toBe(false);
    expect(r.verified).toBe(false);
    expect(r.status).toBe('Failed');
  });

  it('serializes concurrent applies', async () => {
    const { engine, history } = setup();
    await Promise.all([engine.apply('cpu.single'), engine.apply('cpu.single'), engine.apply('cpu.single')]);
    expect(history.records.filter((r) => r.tweakId === 'cpu.single')).toHaveLength(1);
  });

  it('emits logs', async () => {
    const { engine } = setup();
    const seen: string[] = [];
    engine.onLog((e) => seen.push(e.message));
    await engine.apply('cpu.single');
    expect(seen.some((m) => m.includes('Applied and verified'))).toBe(true);
  });
});

describe('elevation-aware detection', () => {
  it('reports probes that fail without elevation as Unknown, never Unsupported', async () => {
    const { engine, exec } = setup({ ...win11, isAdmin: false });
    exec.psHandler = () => ({ code: 0, stdout: 'unsupported', stderr: '' });
    const st = await engine.detect('network.ps');
    expect(st.status).toBe('Unknown');
    expect(st.actions[0]!.current).toMatch(/administrator/);
  });

  it('keeps a genuine Unsupported verdict when elevated', async () => {
    const { engine, exec } = setup({ ...win11, isAdmin: true });
    exec.psHandler = () => ({ code: 0, stdout: 'unsupported', stderr: '' });
    expect((await engine.detect('network.ps')).status).toBe('Unsupported');
  });
});
