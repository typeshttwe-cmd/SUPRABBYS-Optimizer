import { readFileSync } from 'node:fs';
import { parseBcdEnum, parsePowerQuery, parseRegQuery, parseScQc, parseScQueryState } from '../../src/engine/executors/parsers';

const fx = (f: string) => readFileSync(`tests/fixtures/${f}`, 'utf8').replace(/^﻿/, '');

describe('native tool parsers (real captured output)', () => {
  it('parses reg query', () => {
    const r = parseRegQuery(fx('reg-query-priority.txt'));
    expect(r.values.find((v) => v.name === 'Win32PrioritySeparation')).toEqual({ name: 'Win32PrioritySeparation', type: 'REG_DWORD', data: 2 });
  });

  it('parses value names with spaces, strings, multi-sz, binary, qword and default', () => {
    const out = [
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\X',
      '    (Default)    REG_SZ    hello',
      '    Scheduling Category    REG_SZ    High',
      '    List    REG_MULTI_SZ    a\\0b c',
      '    Bin    REG_BINARY    0A0B',
      '    Big    REG_QWORD    0xffffffff',
      '    Empty    REG_SZ    ',
      '',
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\X\\Sub1',
    ].join('\r\n');
    const r = parseRegQuery(out, 'HKLM\\SOFTWARE\\X');
    expect(r.values).toEqual([
      { name: '', type: 'REG_SZ', data: 'hello' },
      { name: 'Scheduling Category', type: 'REG_SZ', data: 'High' },
      { name: 'List', type: 'REG_MULTI_SZ', data: ['a', 'b c'] },
      { name: 'Bin', type: 'REG_BINARY', data: '0a0b' },
      { name: 'Big', type: 'REG_QWORD', data: 4294967295 },
      { name: 'Empty', type: 'REG_SZ', data: '' },
    ]);
    expect(r.subkeys).toEqual(['Sub1']);
  });

  it('parses sc qc start types including delayed auto start', () => {
    expect(parseScQc(fx('sc-qc-wsearch.txt'))).toEqual({ startType: 'Automatic', displayName: 'Windows Search' });
    expect(parseScQc('        START_TYPE         : 2   AUTO_START  (DELAYED)\n        DISPLAY_NAME       : X')?.startType).toBe('AutomaticDelayed');
    expect(parseScQc('        START_TYPE         : 4   DISABLED')?.startType).toBe('Disabled');
    expect(parseScQc('        START_TYPE         : 3   DEMAND_START')?.startType).toBe('Manual');
    expect(parseScQc('[SC] OpenService FAILED 1060')).toBeNull();
  });

  it('parses sc query state', () => {
    expect(['Running', 'Stopped']).toContain(parseScQueryState(fx('sc-query-sysmain.txt')));
    expect(parseScQueryState('        STATE              : 4  RUNNING')).toBe('Running');
    expect(parseScQueryState('        STATE              : 1  STOPPED')).toBe('Stopped');
  });

  it('parses powercfg /qh for ranged and enumerated settings', () => {
    expect(parsePowerQuery(fx('powercfg-boostmode.txt'))).toEqual({ ac: 2, dc: 2 });
    const cp = parsePowerQuery(fx('powercfg-cpmincores.txt'));
    expect(cp).not.toBeNull();
    expect(cp!.ac).toBeGreaterThanOrEqual(0);
    expect(cp!.ac).toBeLessThanOrEqual(100);
    expect(parsePowerQuery('Invalid parameters')).toBeNull();
  });

  it('parses bcdedit /enum', () => {
    const out = [
      'Windows Boot Loader',
      '-------------------',
      'identifier              {current}',
      'device                  partition=C:',
      'description             Windows 11',
      'disabledynamictick      Yes',
      'useplatformtick         Yes',
    ].join('\r\n');
    expect(parseBcdEnum(out)).toMatchObject({ identifier: '{current}', disabledynamictick: 'Yes', useplatformtick: 'Yes' });
  });
});
