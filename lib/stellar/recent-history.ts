// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
import type { HistoryEntry } from "./payments";

export interface RecentHistorySnapshot {
  account: string;
  entries: HistoryEntry[];
  fetchedAt: number;
}

let snapshot: RecentHistorySnapshot | null = null;
const listeners = new Set<() => void>();

export function publishRecentHistory(account: string, entries: HistoryEntry[]): void {
  snapshot = { account, entries, fetchedAt: Date.now() };
  listeners.forEach((listener) => listener());
}

export function subscribeRecentHistory(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getRecentHistorySnapshot(): RecentHistorySnapshot | null {
  return snapshot;
}
