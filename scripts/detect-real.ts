/**
 * Dev check: run detection for every tweak against THIS machine through the
 * real Node backend in SIMULATION mode. Read-only — only detect() is called;
 * nothing is applied. Data dir is a temp folder.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Backend } from '../src/backend/backend';
import { createNodePlatform } from '../src/node/platform';

const dataDir = mkdtempSync(join(tmpdir(), 'suprabbys-detect-'));
const platform = createNodePlatform({ dataDir, version: 'dev', dialogs: { open: async () => null, save: async () => null } });
const backend = new Backend(platform);

const t0 = Date.now();
const settings = await backend.getSettings();
if (settings.mode !== 'simulation') throw new Error('expected simulation mode');
const states = await backend.detect();
const counts: Record<string, number> = {};
for (const s of states) counts[s.status] = (counts[s.status] ?? 0) + 1;
console.log(JSON.stringify({ ms: Date.now() - t0, total: states.length, counts }, null, 1));
for (const s of states.filter((x) => x.status === 'Unknown' || x.status === 'Failed' || x.actions.some((a) => a.error)))
  console.log('ISSUE', s.id, s.status, s.actions.filter((a) => a.error).map((a) => a.error).join(' | ').slice(0, 220));
for (const s of states.filter((x) => x.status === 'Unsupported')) console.log('UNSUPPORTED', s.id, '-', s.compatibilityReason ?? s.actions.find((a) => !a.supported)?.current);
for (const s of states.filter((x) => x.status === 'Applied')) console.log('APPLIED', s.id);
process.exit(0);
