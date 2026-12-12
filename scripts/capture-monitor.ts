// Dev helper: run three iterations of the monitor script and print computed samples (read-only).
import { writeFileSync } from 'node:fs';
import { MONITOR_SCRIPT, MonitorComputer, parseNvidiaSmi } from '../src/engine/monitor';
import { run, runPowerShell } from '../src/engine/executors/windows';

const t0 = Date.now();
const r = await runPowerShell(MONITOR_SCRIPT.replace('while ($true)', 'for ($i = 0; $i -lt 3; $i++)'));
console.log('elapsed', Date.now() - t0, 'ms', r.stderr);
const lines = r.stdout.trim().split(/\r?\n/);
writeFileSync('tests/fixtures/monitor-raw.json', JSON.stringify(lines.slice(0, 2).map((l) => JSON.parse(l))));
const nv = await run('C:\\Windows\\System32\\nvidia-smi.exe', ['--query-gpu=temperature.gpu,clocks.gr,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits']);
const c = new MonitorComputer(8151);
for (const l of lines) console.log(JSON.stringify(c.push(JSON.parse(l), null)));
console.log('with nvidia-smi:', JSON.stringify(parseNvidiaSmi(nv.stdout)));
