import { readFileSync } from 'node:fs';
import { gpuVendor, nvidiaDriverVersion, parseHardware, profileFromHardware, recommendationsFor } from '../../src/engine/hardware';
import { MonitorComputer, computeRates, parseNvidiaSmi, type RawSample } from '../../src/engine/monitor';
import { checkCompatibility } from '../../src/engine/compat';

const raw = JSON.parse(readFileSync('tests/fixtures/hardware-raw.json', 'utf8').replace(/^﻿/, ''));

describe('hardware detection', () => {
  const hw = parseHardware(raw);

  it('parses CPU, GPU, RAM, board, disks, network and OS from a real capture', () => {
    expect(hw.cpu.vendor).toBe('amd');
    expect(hw.cpu.cores).toBe(6);
    expect(hw.cpu.threads).toBe(12);
    expect(hw.gpus).toHaveLength(1);
    expect(hw.gpus[0]).toMatchObject({ vendor: 'nvidia', vendorDriverVersion: '621.47' });
    expect(hw.gpus[0]!.vramMB).toBeGreaterThan(7000);
    expect(hw.memory.totalGB).toBe(16);
    expect(hw.memory.modules).toHaveLength(1);
    expect(hw.motherboard.product).toBeTruthy();
    expect(hw.disks.some((d) => d.isSystem && d.mediaType === 'SSD' && d.busType === 'NVMe')).toBe(true);
    expect(hw.network.some((n) => n.wireless)).toBe(true);
    expect(hw.os.build).toBeGreaterThanOrEqual(22000);
  });

  it('derives a system profile', () => {
    expect(profileFromHardware(hw)).toMatchObject({ os: 'win11', cpuVendor: 'amd', gpuVendors: ['nvidia'], systemDiskSsd: true, hasBattery: false });
  });

  it('recommends based on facts only', () => {
    const recs = recommendationsFor(hw).map((r) => r.id);
    expect(recs).toContain('ram-single-channel');
    expect(recs).toContain('gpu-nvidia');
    for (const r of recommendationsFor(hw)) expect(r.detail).not.toMatch(/\d+\s*%\s*(more\s+)?fps/i);
  });

  it('handles missing / empty data without throwing', () => {
    const empty = parseHardware({});
    expect(empty.gpus).toEqual([]);
    expect(empty.cpu.vendor).toBe('other');
    expect(profileFromHardware(empty).os).toBe('unknown');
    expect(() => recommendationsFor(empty)).not.toThrow();
  });

  it('identifies GPU vendors', () => {
    expect(gpuVendor('NVIDIA GeForce RTX 4070')).toBe('nvidia');
    expect(gpuVendor('AMD Radeon RX 7800 XT')).toBe('amd');
    expect(gpuVendor('Intel(R) Arc(TM) A770 Graphics')).toBe('intel');
    expect(gpuVendor('Intel(R) UHD Graphics 770')).toBe('intel');
    expect(gpuVendor('Microsoft Basic Display Adapter')).toBe('other');
  });

  it('converts NVIDIA Windows driver versions', () => {
    expect(nvidiaDriverVersion('32.0.15.6636')).toBe('566.36');
    expect(nvidiaDriverVersion('31.0.15.3623')).toBe('536.23');
    expect(nvidiaDriverVersion('bad')).toBeUndefined();
  });
});

describe('compatibility', () => {
  const p = { os: 'win10' as const, build: 19045, cpuVendor: 'intel' as const, gpuVendors: ['amd' as const], hasBattery: true, systemDiskSsd: false, isAdmin: true };
  it('enforces OS, build, vendor and SSD requirements', () => {
    expect(checkCompatibility({ os: ['win11'] }, p).compatible).toBe(false);
    expect(checkCompatibility({ minBuild: 22000 }, p).compatible).toBe(false);
    expect(checkCompatibility({ gpuVendor: ['nvidia'] }, p).compatible).toBe(false);
    expect(checkCompatibility({ cpuVendor: ['amd'] }, p).compatible).toBe(false);
    expect(checkCompatibility({ requiresSsd: true }, p).compatible).toBe(false);
    expect(checkCompatibility({ gpuVendor: ['amd'] }, p).compatible).toBe(true);
  });
  it('desktop-only tweaks are allowed on laptops with a caution', () => {
    const r = checkCompatibility({ desktopOnly: true }, p);
    expect(r.compatible).toBe(true);
    expect(r.caution).toBeTruthy();
  });
});

describe('monitor', () => {
  it('computes CPU/disk/net/GPU rates from raw counters (BigInt-safe)', () => {
    const a: RawSample = { ts: '134415722540000000', idle: '182200000000', ppp: '1000', pppBase: '10', freq: 4200, diskT: '0', diskTs: '134415722540000000', diskR: '0', diskW: '0', pt: '0', pf: '10000000', rx: '0', tx: '0', gpu: [{ n: 'pid_1_luid_0x0_0xA_phys_0_eng_0_engtype_3D', u: '0', ts: '134415722540000000' }] };
    const b: RawSample = { ts: '134415722550000000', idle: '182202500000', ppp: '2100', pppBase: '20', freq: 4200, diskT: '2500000', diskTs: '134415722550000000', diskR: '1048576', diskW: '0', pt: '10000000', pf: '10000000', rx: '1000', tx: '500', gpu: [{ n: 'pid_1_luid_0x0_0xA_phys_0_eng_0_engtype_3D', u: '5000000', ts: '134415722550000000' }] };
    const r = computeRates(a, b);
    expect(r.cpu).toBe(75); // 1 - 0.25 idle
    expect(r.clock).toBe(4620); // 110% of 4200
    expect(r.diskPct).toBe(25);
    expect(r.diskR).toBe(1048576);
    expect(r.rx).toBe(1000);
    expect(r.gpu).toBe(50);
  });

  it('first sample yields nothing; real captured samples produce sane values', () => {
    const samples = JSON.parse(readFileSync('tests/fixtures/monitor-raw.json', 'utf8').replace(/^﻿/, '')) as RawSample[];
    const c = new MonitorComputer(8151);
    expect(c.push(samples[0]!, null)).toBeNull();
    const s = c.push(samples[1]!, null)!;
    expect(s.cpu.usage).toBeGreaterThanOrEqual(0);
    expect(s.cpu.usage).toBeLessThanOrEqual(100);
    expect(s.ram!.totalMB).toBeGreaterThan(1000);
    expect(s.gpu.vramTotalMB).toBe(8151);
  });

  it('parses nvidia-smi csv and N/A fields', () => {
    expect(parseNvidiaSmi('57, 2722, 25, 3425, 8151')).toEqual({ tempC: 57, clockMHz: 2722, usage: 25, vramUsedMB: 3425, vramTotalMB: 8151 });
    expect(parseNvidiaSmi('[N/A], 2722, 25, 3425, 8151')!.tempC).toBeNull();
    expect(parseNvidiaSmi('')).toBeNull();
  });
});
