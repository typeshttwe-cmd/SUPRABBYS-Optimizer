// Dev helper: run the read-only hardware detection script and save the raw JSON as a test fixture.
import { writeFileSync } from 'node:fs';
import { HARDWARE_SCRIPT, parseHardware } from '../src/engine/hardware';
import { runPowerShell } from '../src/engine/executors/windows';

const r = await runPowerShell(HARDWARE_SCRIPT);
if (r.code !== 0) throw new Error(r.stderr);
writeFileSync('tests/fixtures/hardware-raw.json', r.stdout.trim());
console.log(JSON.stringify(parseHardware(JSON.parse(r.stdout)), null, 2));
