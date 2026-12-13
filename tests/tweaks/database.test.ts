/**
 * Static validation of the entire tweak database. Every tweak must be fully
 * labelled, structurally valid, reversible where it claims to be, and must not
 * contain dangerous or fabricated content.
 */
import { TWEAKS } from '../../src/tweaks';
import { BUILTIN_PROFILES } from '../../src/profiles/builtin';
import { findConflicts } from '../../src/engine/conflicts';
import type { TweakAction } from '../../src/engine/types';

const IMPACTS = ['Very High', 'High', 'Medium', 'Low', 'Experimental'];
const RISKS = ['Low', 'Moderate', 'High'];
const RESTARTS = ['None', 'Recommended', 'Required'];
const HIVES = /^(HKLM|HKCU|HKCR|HKU|HKCC)\\/;
const FORBIDDEN_SCRIPT = [/Invoke-WebRequest/i, /\biwr\b/i, /DownloadString|DownloadFile/i, /Start-BitsTransfer/i, /curl\s/i, /wget\s/i, /Invoke-Expression|\biex\b/i, /Format-Volume|Clear-Disk|Remove-Partition/i, /bcdedit\s+\/delete\s/i, /vssadmin\s+delete/i];
const FPS_CLAIM = /\+?\d+\s*%\s*(more\s+)?fps|fps\s*(boost|increase)\s*of\s*\d+/i;

const scripts = (a: TweakAction) => (a.kind === 'powershell' ? [a.detect, a.apply, a.revert] : []);

describe('tweak database', () => {
  it('has a substantial number of tweaks', () => {
    expect(TWEAKS.length).toBeGreaterThan(150);
  });

  it('has unique ids with category prefix', () => {
    const ids = new Set<string>();
    for (const t of TWEAKS) {
      expect(ids.has(t.id), `duplicate id ${t.id}`).toBe(false);
      ids.add(t.id);
      expect(t.id.startsWith(`${t.category}.`), `${t.id} must start with ${t.category}.`).toBe(true);
      expect(t.id).toMatch(/^[a-z]+\.[a-z0-9-]+$/);
    }
  });

  it.each(TWEAKS.map((t) => [t.id, t] as const))('%s is fully labelled', (_id, t) => {
    expect(t.name.length).toBeGreaterThan(3);
    expect(t.description.length).toBeGreaterThan(15);
    expect(t.technical.length, 'technical explanation too short').toBeGreaterThan(80);
    expect(t.subcategory.length).toBeGreaterThan(1);
    expect(IMPACTS).toContain(t.impact);
    expect(RISKS).toContain(t.risk);
    expect(RESTARTS).toContain(t.restart);
    expect(Array.isArray(t.tags)).toBe(true);
    expect(t.actions.length).toBeGreaterThan(0);
    expect(`${t.description} ${t.technical} ${t.name}`).not.toMatch(FPS_CLAIM);
    if (t.restart === 'Required') expect(t.tags).toContain('Requires restart');
    if (t.impact === 'Experimental') expect(t.tags.some((x) => x === 'Experimental' || x === 'Advanced')).toBe(true);
    if (t.actions.some((a) => a.kind === 'appx')) {
      expect(t.tags).toContain('Irreversible');
      expect(t.warning).toBeTruthy();
    }
    if (t.risk === 'High') expect(t.warning ?? t.technical, 'high-risk tweaks must explain the risk').toBeTruthy();
    for (const c of t.conflicts ?? []) expect(TWEAKS.some((x) => x.id === c), `${t.id} conflicts with unknown ${c}`).toBe(true);
  });

  it.each(TWEAKS.map((t) => [t.id, t] as const))('%s has valid actions', (_id, t) => {
    for (const a of t.actions) {
      switch (a.kind) {
        case 'registry':
          expect(a.path).toMatch(HIVES);
          expect(a.path).not.toMatch(/\\$/);
          expect(a.name.length).toBeGreaterThan(0);
          if (!a.delete) expect(a.value, `${a.path}\\${a.name} needs a value`).not.toBeUndefined();
          if (a.type === 'REG_DWORD' && !a.delete) {
            expect(typeof a.value).toBe('number');
            expect(Number.isInteger(a.value)).toBe(true);
            expect(a.value as number).toBeGreaterThanOrEqual(0);
            expect(a.value as number).toBeLessThanOrEqual(0xffffffff);
          }
          expect(a.defaultValue, `${t.id}: registry action ${a.name} must declare defaultValue for rollback`).not.toBeUndefined();
          break;
        case 'service':
          expect(a.name).toMatch(/^[A-Za-z0-9_.$-]+$/);
          expect(a.defaultStartType, `${t.id}: service ${a.name} needs defaultStartType`).toBeTruthy();
          expect(['Rpcss', 'RpcSs', 'Winmgmt', 'TrustedInstaller', 'CryptSvc', 'Dhcp', 'Dnscache', 'AudioSrv', 'BFE', 'mpssvc', 'StateRepository']).not.toContain(a.name);
          break;
        case 'bcd':
          expect(a.element).toMatch(/^[a-z0-9]+$/i);
          expect(['bootmgr', 'device', 'osdevice', 'path', 'systemroot', 'resumeobject']).not.toContain(a.element.toLowerCase());
          break;
        case 'powercfg':
          expect(a.subgroup.length).toBeGreaterThan(2);
          expect(Number.isInteger(a.ac)).toBe(true);
          break;
        case 'scheduledTask':
          expect(a.task.startsWith('\\')).toBe(true);
          break;
        case 'powershell':
          expect(a.label.length).toBeGreaterThan(3);
          expect(a.expected.length).toBeGreaterThan(0);
          for (const s of scripts(a)) {
            expect(s.trim().length).toBeGreaterThan(0);
            for (const f of FORBIDDEN_SCRIPT) expect(s, `${t.id} script matches forbidden pattern ${f}`).not.toMatch(f);
          }
          expect(a.revert).not.toBe(a.apply);
          break;
        case 'appx':
          expect(a.package).not.toMatch(/WindowsStore|DesktopAppInstaller|StorePurchaseApp|VCLibs|UI\.Xaml|NET\.Native|SecHealthUI|ShellExperienceHost|StartMenuExperienceHost/i);
          expect(a.reinstallHint.length).toBeGreaterThan(2);
          break;
      }
    }
  });

  it('declared conflicts are symmetric', () => {
    for (const t of TWEAKS)
      for (const c of t.conflicts ?? []) {
        const other = TWEAKS.find((x) => x.id === c)!;
        expect(other.conflicts ?? [], `${c} should list ${t.id} as conflict`).toContain(t.id);
      }
  });

  it('undeclared same-resource conflicts are declared explicitly', () => {
    const implicit = findConflicts(TWEAKS).filter((c) => c.kind === 'same-target');
    const undeclared = implicit.filter((c) => {
      const a = TWEAKS.find((t) => t.id === c.a)!;
      return !(a.conflicts ?? []).includes(c.b);
    });
    expect(undeclared.map((c) => `${c.a} ↔ ${c.b} (${c.resource})`)).toEqual([]);
  });

  it('no two tweaks change the same setting unless they are declared alternatives', () => {
    const key = (a: TweakAction) =>
      a.kind === 'registry' ? `reg:${a.path}\\${a.name}`.toLowerCase()
      : a.kind === 'service' ? `svc:${a.name}`.toLowerCase()
      : a.kind === 'bcd' ? `bcd:${a.element}`.toLowerCase()
      : a.kind === 'powercfg' ? `pwr:${a.subgroup}/${a.setting}`.toLowerCase()
      : a.kind === 'scheduledTask' ? `task:${a.task}`.toLowerCase()
      : a.kind === 'appx' ? `appx:${a.package}`.toLowerCase()
      : a.kind === 'nvidiaDrs' ? `nv:${a.app ?? 'global'}/${a.settingId}`.toLowerCase()
      : `ps:${a.detect.replace(/\s+/g, ' ').trim()}`;
    const owners = new Map<string, string[]>();
    for (const t of TWEAKS) for (const a of t.actions) owners.set(key(a), [...new Set([...(owners.get(key(a)) ?? []), t.id])]);
    const problems: string[] = [];
    for (const [k, ids] of owners)
      for (let i = 0; i < ids.length; i++)
        for (let j = i + 1; j < ids.length; j++) {
          const a = TWEAKS.find((t) => t.id === ids[i])!;
          if (!(a.conflicts ?? []).includes(ids[j]!)) problems.push(`${ids[i]} & ${ids[j]} both change ${k.slice(0, 80)}`);
        }
    expect(problems).toEqual([]);
  });

  it('covers every category', () => {
    const cats = new Set(TWEAKS.map((t) => t.category));
    for (const c of ['cpu', 'gpu', 'ram', 'gaming', 'latency', 'network', 'windows', 'services', 'debloat', 'storage', 'boot', 'usb', 'power', 'advanced']) expect(cats.has(c as never), c).toBe(true);
  });
});

describe('anti-cheat / platform security', () => {
  const SECURITY = /hvci|memory integrity|virtualization-based|hypervisorlaunchtype|spectre|meltdown|secure boot|\btpm\b/i;
  it('tweaks touching VBS/HVCI/hypervisor/mitigations are tagged "Anti-cheat caution" and carry a warning', () => {
    for (const t of TWEAKS) {
      const touches = t.actions.some((a) => SECURITY.test(JSON.stringify(a))) || /memory integrity|hypervisor|spectre/i.test(t.name);
      if (touches && !/^gpu\./.test(t.id)) {
        expect(t.tags, t.id).toContain('Anti-cheat caution');
        expect(t.warning, t.id).toMatch(/anti-cheat/i);
      }
    }
  });
  it('no tweak changes TPM or Secure Boot', () => {
    for (const t of TWEAKS) for (const a of t.actions) expect(JSON.stringify(a), t.id).not.toMatch(/secureboot|\btpm\b|tpm\.msc|Clear-Tpm|Disable-Tpm/i);
  });
  it('built-in profiles never include anti-cheat-sensitive tweaks', () => {
    const byId = new Map(TWEAKS.map((t) => [t.id, t]));
    for (const p of BUILTIN_PROFILES) for (const id of p.tweakIds) expect(byId.get(id)?.tags ?? [], `${p.id}:${id}`).not.toContain('Anti-cheat caution');
  });
});
