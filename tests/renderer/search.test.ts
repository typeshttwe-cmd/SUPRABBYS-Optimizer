import { describe, expect, it } from 'vitest';
import { TWEAKS } from '../../src/tweaks';
import { BUILTIN_PROFILES } from '../../src/profiles/builtin';
import { buildIndex, norm, prepare, search } from '../../src/renderer/search';

const index = buildIndex(TWEAKS, BUILTIN_PROFILES);
const prepared = prepare(index);
const top = (q: string, n = 5) => search(prepared, q, n);
const titles = (q: string, n = 5) => top(q, n).map((e) => e.title);

describe('spotlight index', () => {
  it('indexes every tweak, page, tool, profile and NVIDIA setting with a real target', () => {
    expect(index.filter((e) => e.kind === 'tweak')).toHaveLength(TWEAKS.length);
    expect(index.filter((e) => e.kind === 'page').length).toBeGreaterThanOrEqual(20);
    expect(index.filter((e) => e.kind === 'profile')).toHaveLength(BUILTIN_PROFILES.length);
    expect(index.filter((e) => e.kind === 'gpu-setting').length).toBe(7);
    expect(new Set(index.map((e) => e.key)).size).toBe(index.length);
    for (const e of index) expect(e.route).toBeTruthy();
  });

  it('finds the examples from the brief', () => {
    expect(titles('NVIDIA Low Latency')[0]).toMatch(/Low Latency/);
    expect(titles('Disable Game DVR').some((t) => /Game DVR/i.test(t))).toBe(true);
    expect(titles('HAGS').some((t) => /Hardware-Accelerated GPU Scheduling|HAGS/i.test(t))).toBe(true);
    expect(titles('Mouse Acceleration').some((t) => /mouse acceleration|pointer precision/i.test(t))).toBe(true);
    expect(titles('Power Plan', 8).some((t) => /plan/i.test(t))).toBe(true);
    expect(titles('Shader Cache')[0]).toMatch(/Shader Cache/);
    expect(titles('Resizable BAR')[0]).toMatch(/Resizable BAR/);
    expect(top('Network Optimization', 10).some((e) => e.category === 'network' || e.route === 'network')).toBe(true);
  });

  it('tolerates typos, aliases and abbreviations', () => {
    expect(titles('shdaer cache')[0]).toMatch(/Shader Cache/);
    expect(titles('rebar')[0]).toMatch(/Resizable BAR/);
    expect(titles('vsync').some((t) => /Vertical Sync/i.test(t))).toBe(true);
    expect(titles('superfetch').some((t) => /SysMain/i.test(t))).toBe(true);
    expect(titles('core isolation').some((t) => /Memory Integrity/i.test(t))).toBe(true);
  });

  it('ranks exact page names first and returns nothing for an empty query', () => {
    expect(top('gpu')[0]!.title).toBe('GPU');
    expect(top('settings')[0]!.kind).toBe('page');
    expect(search(prepared, '   ')).toEqual([]);
    expect(search(prepared, 'zzzzqqqq')).toEqual([]);
  });

  it('normalizes accents and punctuation', () => {
    expect(norm('Café — Résumé!')).toBe('cafe resume');
  });
});
