// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MAX_SECURITY_LOG_BYTES,
  MAX_SECURITY_LOG_EVENTS,
  SECURITY_LOG_STORAGE_KEY,
  SECURITY_LOG_VERSION,
  clearSecurityLog,
  loadSecurityLog,
  recordBackupConfirmed,
  recordSecurityEvent,
  recordUnlockFailed,
  subscribeSecurityLog,
  type SecurityEventInput,
} from "../lib/wallet/security-log";

/**
 * Hostile-input suite for the local security event log (issue #25).
 * The log must never become a side channel for secrets: extra/banned
 * fields are dropped before persistence, unknown types are dropped,
 * rotation bounds hold, corruption reads as empty+flagged, and storage
 * failures are swallowed so logging can never break unlocking.
 */

class FakeStorage {
  readonly map = new Map<string, string>();
  failGetWith: unknown = null;
  failSetWith: unknown = null;
  failRemoveWith: unknown = null;

  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    if (this.failGetWith !== null) throw this.failGetWith;
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    if (this.failSetWith !== null) throw this.failSetWith;
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    if (this.failRemoveWith !== null) throw this.failRemoveWith;
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
}

let backend: FakeStorage;
let now: number;

function installBackend(): void {
  backend = new FakeStorage();
  Object.defineProperty(globalThis, "localStorage", {
    value: backend,
    configurable: true,
    writable: true,
  });
}

function raw(): string {
  return backend.map.get(SECURITY_LOG_STORAGE_KEY) ?? "";
}

beforeEach(() => {
  installBackend();
  now = 1_700_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
});

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(globalThis, "localStorage");
});

describe("record / load round-trip", () => {
  it("records allowlisted events, newest first, under its own key", () => {
    expect(recordSecurityEvent({ type: "unlock_succeeded" })).toBe(true);
    now += 1_000;
    expect(recordSecurityEvent({ type: "wallet_locked", detail: "manual" })).toBe(true);

    const { events, corrupted } = loadSecurityLog();
    expect(corrupted).toBe(false);
    expect(events).toEqual([
      { type: "wallet_locked", at: now, detail: "manual" },
      { type: "unlock_succeeded", at: now - 1_000 },
    ]);
    expect([...backend.map.keys()]).toEqual([SECURITY_LOG_STORAGE_KEY]);
    expect(JSON.parse(raw()).version).toBe(SECURITY_LOG_VERSION);
  });

  it("empty storage reads as empty and not corrupted", () => {
    expect(loadSecurityLog()).toEqual({ events: [], corrupted: false });
  });

  it("convenience recorders record their event types", () => {
    expect(recordUnlockFailed()).toBe(true);
    now += 1;
    expect(recordBackupConfirmed()).toBe(true);
    expect(loadSecurityLog().events.map((e) => e.type)).toEqual([
      "backup_confirmed",
      "unlock_failed",
    ]);
  });

  it("repeated unlock failures are just entries — nothing throws or locks", () => {
    for (let i = 0; i < 20; i++) {
      now += 1;
      expect(recordUnlockFailed()).toBe(true);
    }
    expect(loadSecurityLog().events).toHaveLength(20);
  });
});

describe("strict allowlist (hostile input)", () => {
  it("extra and banned fields are never persisted", () => {
    const hostile = {
      type: "unlock_failed",
      password: "correct horse battery staple",
      secretKey: "SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
      address: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      amount: "10000.0000000",
      horizonResponse: { balances: [{ balance: "10000" }] },
      note: "free text",
      at: 1, // caller-supplied timestamp must not backdate the entry
    } as unknown as SecurityEventInput;

    expect(recordSecurityEvent(hostile)).toBe(true);
    const stored = raw();
    for (const banned of [
      "correct horse",
      "SAAAA",
      "GAAAA",
      "10000",
      "horizonResponse",
      "free text",
      "password",
      "secretKey",
      "address",
      "amount",
      "note",
    ]) {
      expect(stored).not.toContain(banned);
    }
    const parsed = JSON.parse(stored);
    expect(Object.keys(parsed).sort()).toEqual(["events", "version"]);
    expect(Object.keys(parsed.events[0]).sort()).toEqual(["at", "type"]);
    expect(parsed.events[0].at).toBe(now);
  });

  it.each([
    ["unknown type", { type: "password_changed" }],
    ["type with injected text", { type: "unlock_failed GAAAA" }],
    ["non-string type", { type: 42 }],
    ["missing type", {}],
    ["null input", null],
    ["array input", [{ type: "unlock_failed" }]],
    ["string input", "unlock_failed"],
    ["undefined input", undefined],
  ])("drops %s and stores nothing", (_label, input) => {
    expect(recordSecurityEvent(input as SecurityEventInput)).toBe(false);
    expect(backend.length).toBe(0);
    expect(loadSecurityLog()).toEqual({ events: [], corrupted: false });
  });

  it("invalid detail is dropped; the event is kept without it", () => {
    const hostile = {
      type: "wallet_locked",
      detail: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    } as unknown as SecurityEventInput;
    expect(recordSecurityEvent(hostile)).toBe(true);
    expect(raw()).not.toContain("GAAAA");
    expect(loadSecurityLog().events).toEqual([{ type: "wallet_locked", at: now }]);
  });

  it("detail on a type that takes none is dropped", () => {
    const hostile = {
      type: "unlock_succeeded",
      detail: "manual",
    } as unknown as SecurityEventInput;
    expect(recordSecurityEvent(hostile)).toBe(true);
    expect(loadSecurityLog().events).toEqual([{ type: "unlock_succeeded", at: now }]);
  });
});

describe("rotation bounds", () => {
  it("count bound: oldest entries rotate out", () => {
    const total = MAX_SECURITY_LOG_EVENTS + 25;
    for (let i = 0; i < total; i++) {
      now = 1_700_000_000_000 + i;
      recordSecurityEvent({ type: "unlock_succeeded" });
    }
    const { events } = loadSecurityLog();
    // The byte bound may bite first; either way the count bound holds
    // and the newest entry survives while the oldest is gone.
    expect(events.length).toBeLessThanOrEqual(MAX_SECURITY_LOG_EVENTS);
    expect(events[0].at).toBe(1_700_000_000_000 + total - 1);
    expect(events[events.length - 1].at).toBeGreaterThan(1_700_000_000_000);
  });

  it("byte bound: serialized log never exceeds the cap", () => {
    for (let i = 0; i < MAX_SECURITY_LOG_EVENTS + 100; i++) {
      now = 1_700_000_000_000 + i;
      recordSecurityEvent({
        type: "account_summary_download_started",
      });
    }
    const bytes = new TextEncoder().encode(raw()).length;
    expect(bytes).toBeLessThanOrEqual(MAX_SECURITY_LOG_BYTES);
    expect(loadSecurityLog().events.length).toBeGreaterThan(0);
  });

  it("an oversized planted log is trimmed to the bound on next record", () => {
    const planted = Array.from({ length: 5_000 }, (_, i) => ({
      type: "unlock_succeeded",
      at: 1_600_000_000_000 + i,
    }));
    backend.map.set(
      SECURITY_LOG_STORAGE_KEY,
      JSON.stringify({ version: SECURITY_LOG_VERSION, events: planted })
    );
    // Load already caps what is surfaced.
    expect(loadSecurityLog().events.length).toBeLessThanOrEqual(MAX_SECURITY_LOG_EVENTS);
    expect(loadSecurityLog().corrupted).toBe(true);

    expect(recordSecurityEvent({ type: "wallet_locked" })).toBe(true);
    expect(new TextEncoder().encode(raw()).length).toBeLessThanOrEqual(
      MAX_SECURITY_LOG_BYTES
    );
    expect(loadSecurityLog().events[0].type).toBe("wallet_locked");
  });
});

describe("corruption", () => {
  it.each([
    ["not JSON", "{not json"],
    ["empty string", ""],
    ["JSON null", "null"],
    ["JSON array", "[]"],
    ["wrong shape", JSON.stringify({ hello: "world" })],
    ["future version", JSON.stringify({ version: SECURITY_LOG_VERSION + 1, events: [] })],
    ["events not an array", JSON.stringify({ version: 1, events: {} })],
    ["oversized raw value", "x".repeat(200_000)],
  ])("%s reads as empty + corrupted, never throws", (_label, value) => {
    backend.map.set(SECURITY_LOG_STORAGE_KEY, value);
    expect(loadSecurityLog()).toEqual({ events: [], corrupted: true });
  });

  it("invalid entries are dropped, valid ones kept and sanitised", () => {
    backend.map.set(
      SECURITY_LOG_STORAGE_KEY,
      JSON.stringify({
        version: SECURITY_LOG_VERSION,
        events: [
          { type: "unlock_succeeded", at: now, password: "hunter2hunter2" },
          { type: "made_up_type", at: now },
          { type: "wallet_locked", at: "yesterday" },
          { type: "wallet_locked", at: -5 },
          { type: "wallet_locked", at: Number.MAX_SAFE_INTEGER },
          { type: "wallet_locked", at: now + 1, detail: "manual" },
          "garbage",
          null,
        ],
      })
    );
    const { events, corrupted } = loadSecurityLog();
    expect(corrupted).toBe(true);
    expect(events).toEqual([
      { type: "wallet_locked", at: now + 1, detail: "manual" },
      { type: "unlock_succeeded", at: now },
    ]);
    expect(JSON.stringify(events)).not.toContain("hunter2");
  });

  it("recording over a corrupted log starts fresh and succeeds", () => {
    backend.map.set(SECURITY_LOG_STORAGE_KEY, "{corrupted");
    expect(recordSecurityEvent({ type: "unlock_succeeded" })).toBe(true);
    expect(loadSecurityLog()).toEqual({
      events: [{ type: "unlock_succeeded", at: now }],
      corrupted: false,
    });
  });
});

describe("storage failures are swallowed", () => {
  it("quota error on write: record returns false, never throws", () => {
    const quota = new Error("The quota has been exceeded.");
    quota.name = "QuotaExceededError";
    backend.failSetWith = quota;
    expect(() => recordSecurityEvent({ type: "unlock_failed" })).not.toThrow();
    expect(recordSecurityEvent({ type: "unlock_failed" })).toBe(false);
  });

  it("throwing getItem: load reads corrupted, record still attempts", () => {
    backend.failGetWith = new Error("Access is denied.");
    expect(loadSecurityLog()).toEqual({ events: [], corrupted: true });
    expect(() => recordSecurityEvent({ type: "unlock_failed" })).not.toThrow();
  });

  it("throwing removeItem: clear returns false, never throws", () => {
    recordSecurityEvent({ type: "unlock_succeeded" });
    backend.failRemoveWith = new Error("Access is denied.");
    expect(clearSecurityLog()).toBe(false);
    backend.failRemoveWith = null;
    expect(loadSecurityLog().events).toHaveLength(1);
  });

  it("absent localStorage (SSR): everything is a safe no-op", () => {
    Reflect.deleteProperty(globalThis, "localStorage");
    expect(recordSecurityEvent({ type: "unlock_failed" })).toBe(false);
    expect(loadSecurityLog()).toEqual({ events: [], corrupted: false });
    expect(clearSecurityLog()).toBe(false);
  });
});

describe("clear", () => {
  it("removes only the security log, leaves other keys untouched", () => {
    backend.map.set("nyx.keystore.v1", '{"version":1}');
    recordSecurityEvent({ type: "unlock_succeeded" });
    expect(clearSecurityLog()).toBe(true);
    expect(loadSecurityLog()).toEqual({ events: [], corrupted: false });
    expect(backend.map.get("nyx.keystore.v1")).toBe('{"version":1}');
    // Clearing an absent log is a successful no-op.
    expect(clearSecurityLog()).toBe(true);
  });

  it("new activity is recorded again after a clear", () => {
    recordSecurityEvent({ type: "unlock_succeeded" });
    clearSecurityLog();
    now += 1;
    recordSecurityEvent({ type: "wallet_locked", detail: "manual" });
    expect(loadSecurityLog().events).toEqual([
      { type: "wallet_locked", at: now, detail: "manual" },
    ]);
  });
});

describe("subscriptions", () => {
  it("notifies on record and clear; unsubscribe stops it", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeSecurityLog(listener);
    recordSecurityEvent({ type: "unlock_succeeded" });
    clearSecurityLog();
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    recordSecurityEvent({ type: "unlock_succeeded" });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("a throwing listener does not break recording", () => {
    const unsubscribe = subscribeSecurityLog(() => {
      throw new Error("boom");
    });
    expect(recordSecurityEvent({ type: "unlock_succeeded" })).toBe(true);
    unsubscribe();
  });
});
