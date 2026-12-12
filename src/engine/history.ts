import type { HistoryRecord } from './types';

/** Persistent store for applied-tweak snapshots. Written before any change is made (write-ahead). */
export interface HistoryStore {
  load(): Promise<HistoryRecord[]>;
  save(records: HistoryRecord[]): Promise<void>;
}

export class MemoryHistoryStore implements HistoryStore {
  records: HistoryRecord[] = [];
  saves = 0;
  async load() {
    return structuredClone(this.records);
  }
  async save(records: HistoryRecord[]) {
    this.saves++;
    this.records = structuredClone(records);
  }
}
