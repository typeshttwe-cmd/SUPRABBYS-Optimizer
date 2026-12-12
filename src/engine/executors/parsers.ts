/** Pure parsers for native tool output (unit-tested with captured samples). */
import type { RegValue, ServiceInfo, PowerSettingValue } from '../executor';
import type { RegType, ServiceStartType } from '../types';

const REG_LINE = /^ {4}(.*?) {4}(REG_[A-Z_]+)(?: {4}(.*))?$/;

export function parseRegValue(type: RegType, raw: string): RegValue['data'] {
  switch (type) {
    case 'REG_DWORD':
    case 'REG_QWORD':
      return Number(BigInt(raw.trim()));
    case 'REG_MULTI_SZ':
      return raw === '' ? [] : raw.split('\\0').filter((x, i, arr) => !(x === '' && i === arr.length - 1));
    case 'REG_BINARY':
      return raw.trim().toLowerCase();
    default:
      return raw;
  }
}

/** Parse `reg query` output. Subkeys are lines that start with the hive name. */
export function parseRegQuery(stdout: string, basePath?: string): { subkeys: string[]; values: Array<{ name: string } & RegValue> } {
  const values: Array<{ name: string } & RegValue> = [];
  const subkeys: string[] = [];
  const lines = stdout.split(/\r?\n/);
  let headerSeen = false;
  for (const line of lines) {
    if (!line.trim()) continue;
    const m = REG_LINE.exec(line);
    if (m) {
      const type = m[2] as RegType;
      const name = m[1] === '(Default)' || m[1] === '(Standard)' ? '' : m[1]!;
      try {
        values.push({ name, type, data: parseRegValue(type, m[3] ?? '') });
      } catch {
        /* unsupported type such as REG_NONE */
      }
      continue;
    }
    if (/^HKEY_/i.test(line)) {
      if (!headerSeen) {
        headerSeen = true;
        continue;
      }
      if (basePath !== undefined) subkeys.push(line.trim().split('\\').pop()!);
    }
  }
  return { subkeys, values };
}

const START_CODES: Record<number, ServiceStartType> = { 0: 'Boot', 1: 'System', 2: 'Automatic', 3: 'Manual', 4: 'Disabled' };

/** Parse `sc qc <name>`; relies on numeric start code + the (DELAYED) marker, not localized words. */
export function parseScQc(stdout: string): { startType: ServiceStartType; displayName: string } | null {
  const m = /START_TYPE\s*:\s*(\d)\s+\S+(\s+\(DELAYED\))?/.exec(stdout);
  if (!m) return null;
  let startType = START_CODES[Number(m[1])] ?? 'Manual';
  if (startType === 'Automatic' && m[2]) startType = 'AutomaticDelayed';
  const d = /DISPLAY_NAME\s*:\s*(.+)/.exec(stdout);
  return { startType, displayName: d?.[1]?.trim() ?? '' };
}

export function parseScQueryState(stdout: string): ServiceInfo['status'] {
  const m = /STATE\s*:\s*(\d)/.exec(stdout);
  switch (Number(m?.[1])) {
    case 1:
      return 'Stopped';
    case 2:
      return 'StartPending';
    case 3:
      return 'StopPending';
    case 4:
      return 'Running';
    case 7:
      return 'Paused';
    default:
      return 'Unknown';
  }
}

/** Parse `bcdedit /enum {current}`: lines of `element<spaces>value`. Keys are lowercased. */
export function parseBcdEnum(stdout: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim() || /^-+$/.test(line.trim())) continue;
    const m = /^(\S+)\s{2,}(.*)$/.exec(line);
    if (m) out[m[1]!.toLowerCase()] = m[2]!.trim();
  }
  return out;
}

/**
 * Parse `powercfg /qh SCHEME_CURRENT <sub> <setting>`. The last two hex
 * values on their own lines are the AC and DC indices (language-independent).
 */
export function parsePowerQuery(stdout: string): PowerSettingValue | null {
  const hex = [...stdout.matchAll(/:\s*(0x[0-9a-fA-F]+)\s*$/gm)].map((m) => Number.parseInt(m[1]!, 16));
  if (hex.length < 2) return null;
  return { ac: hex[hex.length - 2]!, dc: hex[hex.length - 1]! };
}
