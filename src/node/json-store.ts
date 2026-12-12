import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import type { HistoryStore } from '../engine/history';
import type { HistoryRecord } from '../engine/types';

/** Atomic JSON file read/write (temp file + rename). Corrupt files are preserved for recovery. */
export async function readJsonFile<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') await fs.copyFile(file, `${file}.corrupt-${Date.now()}`).catch(() => undefined);
    return fallback;
  }
}

export async function writeJsonFile(file: string, data: unknown): Promise<void> {
  await fs.mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmp, file);
}

export class FileHistoryStore implements HistoryStore {
  constructor(readonly file: string) {}
  async load(): Promise<HistoryRecord[]> {
    const parsed = await readJsonFile<{ version: number; records: HistoryRecord[] }>(this.file, { version: 1, records: [] });
    return Array.isArray(parsed.records) ? parsed.records : [];
  }
  async save(records: HistoryRecord[]): Promise<void> {
    await writeJsonFile(this.file, { version: 1, records });
  }
}
