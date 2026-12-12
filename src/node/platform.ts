/** Node/Electron implementation of the backend Platform. */
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Platform } from '../backend/backend';
import type { MicroBenchResult } from '../engine/benchmark';
import { WindowsExecutor, runPowerShell } from '../engine/executors/windows';
import { HARDWARE_SCRIPT } from '../engine/hardware';
import { SystemMonitor } from '../engine/monitor';
import { FileHistoryStore, readJsonFile, writeJsonFile } from './json-store';

export interface DialogFns {
  open(title: string, extensions: string[]): Promise<string | null>;
  save(defaultName: string, extensions: string[]): Promise<string | null>;
}

/** Measure how long a requested 1 ms wait really takes (reflects the system timer resolution). */
export function timerBenchmark(iterations = 300): MicroBenchResult {
  const sab = new Int32Array(new SharedArrayBuffer(4));
  const samples: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    Atomics.wait(sab, 0, 0, 1);
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  const r = (x: number) => Math.round(x * 1000) / 1000;
  return {
    sleepRequestedMs: 1,
    sleepAvgMs: r(samples.reduce((s, x) => s + x, 0) / samples.length),
    sleepP99Ms: r(samples[Math.ceil(samples.length * 0.99) - 1]!),
    sleepMaxMs: r(samples[samples.length - 1]!),
    iterations,
  };
}

export function createNodePlatform(opts: { dataDir: string; version: string; dialogs: DialogFns }): Platform {
  const file = (name: string) => join(opts.dataDir, name);
  return {
    version: opts.version,
    preview: false,
    realExecutor: new WindowsExecutor(),
    history: new FileHistoryStore(file('history.json')),
    readJson: (name, fallback) => readJsonFile(file(name), fallback),
    writeJson: (name, data) => writeJsonFile(file(name), data),
    async detectHardwareRaw() {
      const r = await runPowerShell(HARDWARE_SCRIPT);
      if (!r.stdout.trim()) throw new Error(`Hardware detection failed: ${r.stderr}`);
      return JSON.parse(r.stdout);
    },
    monitor: new SystemMonitor(),
    async openTextFile(title, extensions) {
      const p = await opts.dialogs.open(title, extensions);
      if (!p) return null;
      const stat = await fs.stat(p);
      if (stat.size > 200 * 1024 * 1024) throw new Error('File too large');
      return { name: p.split(/[\\/]/).pop()!, content: await fs.readFile(p, 'utf8') };
    },
    async saveTextFile(defaultName, content, extensions) {
      const p = await opts.dialogs.save(defaultName, extensions);
      if (!p) return false;
      await fs.writeFile(p, content, 'utf8');
      return true;
    },
    async runPresentMon(exePath, processName, seconds) {
      await fs.access(exePath).catch(() => {
        throw new Error(`PresentMon not found at ${exePath}`);
      });
      const out = join(tmpdir(), `suprabbys-presentmon-${Date.now()}.csv`);
      // PresentMon 2.x CLI flags (1.x uses -process_name/-output_file/-timed/-terminate_after_timed).
      const v2 = ['--process_name', processName, '--output_file', out, '--timed', String(seconds), '--terminate_after_timed', '--stop_existing_session', '--no_console_stats'];
      const v1 = ['-process_name', processName, '-output_file', out, '-timed', String(seconds), '-terminate_after_timed', '-stop_existing_session', '-no_top'];
      const runWith = (args: string[]) =>
        new Promise<{ code: number; stderr: string }>((resolve) => {
          const p = spawn(exePath, args, { windowsHide: true });
          let stderr = '';
          p.stderr.on('data', (d) => (stderr += String(d)));
          const timer = setTimeout(() => p.kill(), (seconds + 30) * 1000);
          p.on('close', (code) => {
            clearTimeout(timer);
            resolve({ code: code ?? 1, stderr });
          });
          p.on('error', (e) => resolve({ code: 1, stderr: e.message }));
        });
      let r = await runWith(v2);
      if (r.code !== 0 && /unrecognized|unknown|invalid/i.test(r.stderr)) r = await runWith(v1);
      const csv = await fs.readFile(out, 'utf8').catch(() => '');
      await fs.rm(out, { force: true });
      if (!csv.trim()) throw new Error(`PresentMon captured no frames. Is "${processName}" running and presenting frames? PresentMon needs administrator rights. ${r.stderr.trim()}`);
      return csv;
    },
    async timerBenchmark() {
      return timerBenchmark();
    },
  };
}
