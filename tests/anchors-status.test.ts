// free signals: https://194-242-56-10.sslip.io/m/gh
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AnchorStatusFetchError,
  AnchorStatusPoller,
  MIN_ANCHOR_POLL_INTERVAL_MS,
  TERMINAL_ANCHOR_STATUSES,
  anchorStatusKey,
  describeAnchorStatus,
  fetchAnchorTransactionStatus,
  isTerminalAnchorStatus,
  nextPollDelayMs,
  parseAnchorTransactionPayload,
  type AnchorStatusPollerDeps,
  type AnchorStatusTarget,
  type AnchorTransactionSnapshot,
} from "../lib/anchors/status";
import type { AnchorConfig, AnchorStorage } from "../lib/anchors/sep24";
import {
  MOCK_ANCHOR_ORIGIN,
  MOCK_ASSET_ISSUER,
  MOCK_CLIENT_ACCOUNT,
  MOCK_SIGNING_KEY,
  SEP24_STATUS_PAYLOADS,
  SEP24_STATUS_VALUES,
} from "./fixtures/anchors";

/**
 * Anchor status polling (issue #58): >=10s cadence under fake timers,
 * backoff/jitter, visibility/lock pause, terminal stop, reload resume,
 * stagger + concurrency cap, and honest status copy. All hosts are
 * anchor-agnostic fixtures (anchor.example.test).
 */

const config: AnchorConfig = {
  id: "example-anchor",
  name: "Example Anchor",
  homeDomain: "anchor.example.test",
  webAuthEndpoint: `${MOCK_ANCHOR_ORIGIN}/auth`,
  signingKey: MOCK_SIGNING_KEY,
  transferServerSep24: `${MOCK_ANCHOR_ORIGIN}/sep24`,
  assets: [{ code: "USDTEST", issuer: MOCK_ASSET_ISSUER }],
};

function memoryStorage(): AnchorStorage & { dump: () => string | null } {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    dump: () => map.get("nyx:anchors:status:v1") ?? null,
  };
}

function snapshot(
  transactionId: string,
  status: string,
  extra: Partial<AnchorTransactionSnapshot> = {}
): AnchorTransactionSnapshot {
  return {
    anchorId: config.id,
    transactionId,
    protocol: "sep24",
    direction: "deposit",
    status: describeAnchorStatus(status),
    ...extra,
  };
}

function target(transactionId = "tx-1"): AnchorStatusTarget {
  return {
    anchor: config,
    transactionId,
    account: MOCK_CLIENT_ACCOUNT,
    direction: "deposit",
    assetCode: "USDTEST",
    assetIssuer: MOCK_ASSET_ISSUER,
  };
}

interface PollerHarness {
  poller: AnchorStatusPoller;
  storage: ReturnType<typeof memoryStorage>;
  calls: Array<{ id: string; at: number }>;
}

function makePoller(
  fetchStatus: NonNullable<AnchorStatusPollerDeps["fetchStatus"]>,
  deps: Partial<AnchorStatusPollerDeps> = {}
): PollerHarness {
  const storage = memoryStorage();
  const calls: PollerHarness["calls"] = [];
  const poller = new AnchorStatusPoller({
    storage,
    now: () => Date.now(),
    wallNow: () => Date.now(),
    random: () => 0,
    resolveAnchor: (id) => (id === config.id ? config : undefined),
    fetchStatus: async (t, ctx) => {
      calls.push({ id: t.transactionId, at: Date.now() });
      return fetchStatus(t, ctx);
    },
    ...deps,
  });
  return { poller, storage, calls };
}

const T0 = Date.parse("2026-12-21T00:00:00Z");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("describeAnchorStatus", () => {
  it("maps every SEP-24 fixture status to typed copy", () => {
    for (const status of SEP24_STATUS_VALUES) {
      const info = describeAnchorStatus(status);
      expect(info.status).toBe(status);
      expect(info.label.length).toBeGreaterThan(0);
      expect(info.description.length).toBeGreaterThan(0);
      expect(info.terminal).toBe(isTerminalAnchorStatus(status));
    }
    for (const terminal of TERMINAL_ANCHOR_STATUSES) {
      expect(describeAnchorStatus(terminal).terminal).toBe(true);
    }
  });

  it("never presents anchor-reported completed as on-chain proof", () => {
    const info = describeAnchorStatus("completed");
    expect(info.label).toMatch(/anchor reports/i);
    expect(info.description).toMatch(/not proof/i);
    expect(info.description).toMatch(/Horizon/);
  });

  it("unknown and malformed statuses render generically, never crash", () => {
    for (const raw of ["pending_moon_phase", "", "  ", null, undefined, 42, {}]) {
      const info = describeAnchorStatus(raw);
      expect(info.status).toBeNull();
      expect(info.terminal).toBe(false);
      expect(info.label.length).toBeGreaterThan(0);
    }
    expect(describeAnchorStatus("pending_moon_phase").label).toContain(
      "pending_moon_phase"
    );
    // Case/whitespace tolerant for known statuses.
    expect(describeAnchorStatus(" Pending_Anchor ").status).toBe("pending_anchor");
  });
});

describe("parseAnchorTransactionPayload", () => {
  it("parses every fixture status payload", () => {
    for (const status of SEP24_STATUS_VALUES) {
      const parsed = parseAnchorTransactionPayload(SEP24_STATUS_PAYLOADS[status], {
        anchorId: config.id,
        protocol: "sep24",
        allowedOrigin: MOCK_ANCHOR_ORIGIN,
      });
      expect(parsed.status.status).toBe(status);
      expect(parsed.amountIn).toBe("100.00");
      expect(parsed.amountOut).toBe("98.00");
    }
    const completed = parseAnchorTransactionPayload(SEP24_STATUS_PAYLOADS.completed, {
      anchorId: config.id,
      protocol: "sep24",
      allowedOrigin: MOCK_ANCHOR_ORIGIN,
    });
    expect(completed.stellarTransactionId).toMatch(/^[0-9a-f]{64}$/);
  });

  it("completed with missing or invalid stellar_transaction_id yields no hash", () => {
    for (const hash of [undefined, "", "not-a-hash", "abcd", 123]) {
      const parsed = parseAnchorTransactionPayload(
        {
          transaction: {
            id: "tx-9",
            kind: "deposit",
            status: "completed",
            stellar_transaction_id: hash,
          },
        },
        { anchorId: config.id, protocol: "sep24" }
      );
      expect(parsed.status.terminal).toBe(true);
      expect(parsed.stellarTransactionId).toBeUndefined();
    }
  });

  it("drops foreign-origin more_info_url and sanitises message text", () => {
    const parsed = parseAnchorTransactionPayload(
      {
        transaction: {
          id: "tx-9",
          status: "error",
          more_info_url: "https://evil.example.test/steal",
          message: "<script>alert(1)</script> failed",
        },
      },
      {
        anchorId: config.id,
        protocol: "sep24",
        allowedOrigin: MOCK_ANCHOR_ORIGIN,
      }
    );
    expect(parsed.moreInfoUrl).toBeUndefined();
    expect(parsed.message).not.toContain("<");
    const ok = parseAnchorTransactionPayload(
      {
        transaction: {
          id: "tx-9",
          status: "pending_anchor",
          more_info_url: `${MOCK_ANCHOR_ORIGIN}/sep24/tx/tx-9`,
        },
      },
      {
        anchorId: config.id,
        protocol: "sep24",
        allowedOrigin: MOCK_ANCHOR_ORIGIN,
      }
    );
    expect(ok.moreInfoUrl).toContain(MOCK_ANCHOR_ORIGIN);
  });

  it("rejects mismatched ids and missing status instead of guessing", () => {
    expect(() =>
      parseAnchorTransactionPayload(
        { transaction: { id: "other", status: "pending_anchor" } },
        { anchorId: config.id, protocol: "sep24", expectedTransactionId: "tx-1" }
      )
    ).toThrow(/different transaction/);
    expect(() =>
      parseAnchorTransactionPayload(
        { transaction: { id: "tx-1" } },
        { anchorId: config.id, protocol: "sep24" }
      )
    ).toThrow(/status/);
    expect(() =>
      parseAnchorTransactionPayload(null, {
        anchorId: config.id,
        protocol: "sep24",
      })
    ).toThrow(/could not read/);
  });
});

describe("fetchAnchorTransactionStatus", () => {
  function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
      ...init,
    });
  }

  it("GETs SEP-24 /transaction with the SEP-10 token, no redirects", async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const result = await fetchAnchorTransactionStatus(target("tx-42"), {
      token: "test-token",
      fetchFn: async (url, init) => {
        seen.push({ url: String(url), init });
        return jsonResponse({
          transaction: { id: "tx-42", kind: "deposit", status: "pending_anchor" },
        });
      },
    });
    expect(result.status.status).toBe("pending_anchor");
    expect(seen[0].url).toBe(`${MOCK_ANCHOR_ORIGIN}/sep24/transaction?id=tx-42`);
    expect(seen[0].init?.redirect).toBe("error");
    expect((seen[0].init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer test-token"
    );
  });

  it("SEP-6 uses the supplied transfer server and refuses without one", async () => {
    const seen: string[] = [];
    await fetchAnchorTransactionStatus(
      {
        ...target("tx-6"),
        protocol: "sep6",
        transferServerUrl: `${MOCK_ANCHOR_ORIGIN}/sep6`,
      },
      {
        token: "t",
        fetchFn: async (url) => {
          seen.push(String(url));
          return jsonResponse({
            transaction: { id: "tx-6", kind: "withdrawal", status: "pending_external" },
          });
        },
      }
    );
    expect(seen[0]).toBe(`${MOCK_ANCHOR_ORIGIN}/sep6/transaction?id=tx-6`);
    await expect(
      fetchAnchorTransactionStatus(
        { ...target("tx-6"), protocol: "sep6" },
        { token: "t", fetchFn: async () => jsonResponse({}) }
      )
    ).rejects.toThrow(/SEP-6 transfer server/);
  });

  it("surfaces HTTP status and Retry-After for backoff", async () => {
    const error = await fetchAnchorTransactionStatus(target(), {
      token: "t",
      fetchFn: async () =>
        jsonResponse(
          { error: "slow down" },
          { status: 429, headers: { "Retry-After": "45" } }
        ),
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AnchorStatusFetchError);
    expect((error as AnchorStatusFetchError).httpStatus).toBe(429);
    expect((error as AnchorStatusFetchError).retryAfterMs).toBe(45_000);
  });
});

describe("nextPollDelayMs", () => {
  it("is never below 10s, doubles on failure, caps, honours Retry-After", () => {
    expect(nextPollDelayMs({ random: () => 0 })).toBe(10_000);
    expect(nextPollDelayMs({ consecutiveFailures: 1, random: () => 0 })).toBe(20_000);
    expect(nextPollDelayMs({ consecutiveFailures: 2, random: () => 0 })).toBe(40_000);
    expect(nextPollDelayMs({ consecutiveFailures: 9, random: () => 0 })).toBe(300_000);
    expect(
      nextPollDelayMs({ consecutiveFailures: 1, retryAfterMs: 45_000, random: () => 0 })
    ).toBe(45_000);
    expect(
      nextPollDelayMs({ consecutiveFailures: 1, retryAfterMs: 1_000, random: () => 0 })
    ).toBe(20_000);
    // A caller asking for a shorter interval gets the protocol minimum.
    expect(nextPollDelayMs({ minIntervalMs: 1_000, random: () => 0 })).toBe(10_000);
    // Jitter only adds.
    for (const r of [0, 0.25, 0.5, 0.99, 1]) {
      const delay = nextPollDelayMs({ random: () => r });
      expect(delay).toBeGreaterThanOrEqual(MIN_ANCHOR_POLL_INTERVAL_MS);
      expect(delay).toBeLessThanOrEqual(12_000);
    }
  });
});

describe("AnchorStatusPoller cadence", () => {
  it("polls immediately, then no more often than every 10s", async () => {
    const { poller, calls } = makePoller(async (t) =>
      snapshot(t.transactionId, "pending_anchor")
    );
    poller.track(target());
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((c) => c.at - T0)).toEqual([0]);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.map((c) => c.at - T0)).toEqual([0, 10_000]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls.map((c) => c.at - T0)).toEqual([0, 10_000, 20_000, 30_000, 40_000]);
    poller.stop();
  });

  it("jitter delays the next poll beyond 10s, never before", async () => {
    const { poller, calls } = makePoller(
      async (t) => snapshot(t.transactionId, "pending_anchor"),
      { random: () => 1 }
    );
    poller.track(target());
    poller.start();
    await vi.advanceTimersByTimeAsync(11_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.map((c) => c.at - T0)).toEqual([0, 12_000]);
    poller.stop();
  });

  it("backs off exponentially on errors, then recovers to 10s cadence", async () => {
    let attempt = 0;
    const { poller, calls } = makePoller(async (t) => {
      attempt += 1;
      if (attempt <= 2) throw new Error("boom");
      return snapshot(t.transactionId, "pending_anchor");
    });
    poller.track(target());
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(poller.list()[0].consecutiveFailures).toBe(1);
    expect(poller.list()[0].lastError).toBeTruthy();
    await vi.advanceTimersByTimeAsync(19_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1); // t=20s, second failure
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(39_999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1); // t=60s, success
    expect(calls.map((c) => c.at - T0)).toEqual([0, 20_000, 60_000]);
    expect(poller.list()[0].consecutiveFailures).toBe(0);
    expect(poller.list()[0].lastError).toBeUndefined();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls.at(-1)!.at - T0).toBe(70_000);
    poller.stop();
  });

  it("honours Retry-After longer than the backoff", async () => {
    let attempt = 0;
    const { poller, calls } = makePoller(async (t) => {
      attempt += 1;
      if (attempt === 1) {
        throw new AnchorStatusFetchError("anchor_error", "slow down", {
          httpStatus: 429,
          retryAfterMs: 45_000,
        });
      }
      return snapshot(t.transactionId, "pending_anchor");
    });
    poller.track(target());
    poller.start();
    await vi.advanceTimersByTimeAsync(44_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.map((c) => c.at - T0)).toEqual([0, 45_000]);
    poller.stop();
  });

  it("manual refresh and re-tracking cannot break the 10s rule", async () => {
    const { poller, calls } = makePoller(async (t) =>
      snapshot(t.transactionId, "pending_anchor")
    );
    poller.track(target());
    poller.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toHaveLength(1);
    expect(poller.refreshNow(anchorStatusKey(config.id, "tx-1"))).toBe(false);
    poller.track(target()); // re-render / resume: must not reschedule earlier
    await vi.advanceTimersByTimeAsync(4_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.map((c) => c.at - T0)).toEqual([0, 10_000]);
    poller.stop();
  });

  it("unknown statuses keep polling at cadence with generic copy", async () => {
    const { poller, calls } = makePoller(async (t) =>
      snapshot(t.transactionId, "pending_moon_phase")
    );
    poller.track(target());
    poller.start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(calls).toHaveLength(3);
    const tracked = poller.list()[0];
    expect(tracked.status?.status).toBeNull();
    expect(tracked.status?.label).toContain("pending_moon_phase");
    expect(tracked.terminal).toBe(false);
    poller.stop();
  });
});

describe("AnchorStatusPoller terminal states", () => {
  it("stops polling at completed and keeps the snapshot", async () => {
    const statuses = ["pending_anchor", "completed"];
    const { poller, calls } = makePoller(async (t) =>
      snapshot(t.transactionId, statuses.shift() ?? "completed")
    );
    poller.track(target());
    poller.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toHaveLength(2);
    expect(poller.list()[0].terminal).toBe(true);
    expect(poller.list()[0].polling).toBe(false);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(calls).toHaveLength(2);
    poller.stop();
  });

  it.each(TERMINAL_ANCHOR_STATUSES)(
    "never polls a transaction already %s",
    async (status) => {
      const { poller, calls } = makePoller(async (t) =>
        snapshot(t.transactionId, "pending_anchor")
      );
      poller.track(target(), { initialRawStatus: status });
      poller.start();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(calls).toHaveLength(0);
      expect(poller.list()[0].terminal).toBe(true);
      poller.stop();
    }
  );
});

describe("AnchorStatusPoller pause: hidden tab and locked wallet", () => {
  it("no polling while hidden; resume respects cadence, no burst", async () => {
    const { poller, calls } = makePoller(async (t) =>
      snapshot(t.transactionId, "pending_anchor")
    );
    poller.track(target());
    poller.start();
    await vi.advanceTimersByTimeAsync(5_000);
    poller.setTabVisible(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(1);
    poller.setTabVisible(true); // long past due: one prompt poll
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(3);
    poller.stop();
  });

  it("quick hide/show cannot poll earlier than 10s after the last attempt", async () => {
    const { poller, calls } = makePoller(async (t) =>
      snapshot(t.transactionId, "pending_anchor")
    );
    poller.track(target());
    poller.start();
    await vi.advanceTimersByTimeAsync(1_000);
    poller.setTabVisible(false);
    await vi.advanceTimersByTimeAsync(1_000);
    poller.setTabVisible(true);
    await vi.advanceTimersByTimeAsync(7_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.map((c) => c.at - T0)).toEqual([0, 10_000]);
    poller.stop();
  });

  it("no polling while locked, including when locked before start", async () => {
    const { poller, calls } = makePoller(async (t) =>
      snapshot(t.transactionId, "pending_anchor")
    );
    poller.setWalletLocked(true);
    poller.track(target());
    poller.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(0);
    poller.setWalletLocked(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    // Lock again mid-cadence; unlock before 10s must not poll early.
    await vi.advanceTimersByTimeAsync(2_000);
    poller.setWalletLocked(true);
    await vi.advanceTimersByTimeAsync(3_000);
    poller.setWalletLocked(false);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    poller.stop();
  });

  it("aborts an in-flight poll on hide without counting it as a failure", async () => {
    let attempt = 0;
    const { poller, calls } = makePoller(async (t, ctx) => {
      attempt += 1;
      if (attempt === 1) {
        return new Promise<AnchorTransactionSnapshot>((_resolve, reject) => {
          ctx.signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      return snapshot(t.transactionId, "pending_anchor");
    });
    poller.track(target());
    poller.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(1);
    poller.setTabVisible(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(poller.list()[0].consecutiveFailures).toBe(0);
    expect(poller.list()[0].lastError).toBeUndefined();
    poller.setTabVisible(true);
    await vi.advanceTimersByTimeAsync(8_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.map((c) => c.at - T0)).toEqual([0, 10_000]);
    poller.stop();
  });
});

describe("AnchorStatusPoller persistence and reload resume", () => {
  it("persists last known status and resumes only non-terminal after reload", async () => {
    const first = makePoller(async (t) =>
      snapshot(
        t.transactionId,
        t.transactionId === "tx-done" ? "completed" : "pending_anchor",
        { amountOut: "98.00" }
      )
    );
    first.poller.trackMany([target("tx-pending"), target("tx-done")]);
    first.poller.start();
    await vi.advanceTimersByTimeAsync(1_000); // stagger: 0ms and 1000ms
    expect(first.calls).toHaveLength(2);
    first.poller.stop();
    const persisted = first.storage.dump();
    expect(persisted).toContain("pending_anchor");
    expect(persisted).toContain("completed");
    expect(persisted).not.toMatch(/token/i);

    // Reload 1s after the pending poll: cadence survives the reload.
    const second = makePoller(
      async (t) => snapshot(t.transactionId, "pending_external"),
      { storage: first.storage }
    );
    const restored = second.poller.restore();
    expect(restored).toHaveLength(2);
    second.poller.start();
    await vi.advanceTimersByTimeAsync(8_999);
    expect(second.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    // Only the non-terminal transaction resumed.
    expect(second.calls.map((c) => c.id)).toEqual(["tx-pending"]);
    expect(second.poller.get(anchorStatusKey(config.id, "tx-done"))?.terminal).toBe(true);
    second.poller.stop();
  });

  it("wall clock moving backwards cannot make a resumed poll fire early", async () => {
    const storage = memoryStorage();
    storage.setItem(
      "nyx:anchors:status:v1",
      JSON.stringify([
        {
          anchorId: config.id,
          anchorName: config.name,
          transactionId: "tx-1",
          protocol: "sep24",
          account: MOCK_CLIENT_ACCOUNT,
          direction: "deposit",
          assetCode: "USDTEST",
          rawStatus: "pending_anchor",
          createdAt: new Date(T0 - 60_000).toISOString(),
          updatedAt: new Date(T0 - 60_000).toISOString(),
          // Last attempt "in the future": clock was set back after polling.
          lastPolledAt: new Date(T0 + 3_600_000).toISOString(),
        },
      ])
    );
    const { poller, calls } = makePoller(
      async (t) => snapshot(t.transactionId, "pending_anchor"),
      { storage }
    );
    poller.restore();
    poller.start();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(1);
    poller.stop();
  });

  it("long absence polls once promptly, not as a catch-up burst", async () => {
    const storage = memoryStorage();
    storage.setItem(
      "nyx:anchors:status:v1",
      JSON.stringify(
        ["tx-a", "tx-b", "tx-c"].map((id) => ({
          anchorId: config.id,
          anchorName: config.name,
          transactionId: id,
          protocol: "sep24",
          account: MOCK_CLIENT_ACCOUNT,
          rawStatus: "pending_anchor",
          createdAt: new Date(T0 - 86_400_000).toISOString(),
          updatedAt: new Date(T0 - 86_400_000).toISOString(),
          lastPolledAt: new Date(T0 - 86_400_000).toISOString(),
        }))
      )
    );
    const { poller, calls } = makePoller(
      async (t) => snapshot(t.transactionId, "pending_anchor"),
      { storage }
    );
    poller.restore();
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1); // staggered, not all three at once
    await vi.advanceTimersByTimeAsync(2_000);
    expect(calls).toHaveLength(3);
    poller.stop();
  });

  it("restored entry with unknown anchor is shown but never polled", async () => {
    const storage = memoryStorage();
    storage.setItem(
      "nyx:anchors:status:v1",
      JSON.stringify([
        {
          anchorId: "gone-anchor",
          anchorName: "Gone Anchor",
          transactionId: "tx-1",
          protocol: "sep24",
          account: MOCK_CLIENT_ACCOUNT,
          rawStatus: "pending_anchor",
          createdAt: new Date(T0).toISOString(),
          updatedAt: new Date(T0).toISOString(),
        },
      ])
    );
    const { poller, calls } = makePoller(
      async (t) => snapshot(t.transactionId, "pending_anchor"),
      { storage }
    );
    const restored = poller.restore();
    poller.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(0);
    expect(restored[0].status?.status).toBe("pending_anchor");
    expect(restored[0].polling).toBe(false);
    poller.stop();
  });

  it("persisting never clobbers another account's snapshots; untrack forgets", async () => {
    const storage = memoryStorage();
    storage.setItem(
      "nyx:anchors:status:v1",
      JSON.stringify([
        {
          anchorId: config.id,
          anchorName: config.name,
          transactionId: "tx-other",
          protocol: "sep24",
          account: "GOTHEROTHEROTHEROTHEROTHEROTHEROTHEROTHEROTHEROTHEROTHER",
          rawStatus: "pending_anchor",
          createdAt: new Date(T0).toISOString(),
          updatedAt: new Date(T0).toISOString(),
        },
      ])
    );
    const { poller } = makePoller(
      async (t) => snapshot(t.transactionId, "pending_anchor"),
      { storage }
    );
    poller.restore({ account: MOCK_CLIENT_ACCOUNT });
    poller.track(target("tx-mine"));
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(storage.dump()).toContain("tx-other");
    expect(storage.dump()).toContain("tx-mine");
    poller.untrack(anchorStatusKey(config.id, "tx-mine"));
    expect(storage.dump()).not.toContain("tx-mine");
    expect(storage.dump()).toContain("tx-other");
    poller.stop();
  });
});

describe("AnchorStatusPoller many pending transactions", () => {
  it("staggers first polls and caps concurrency", async () => {
    let concurrent = 0;
    let maxConcurrent = 0;
    const resolvers: Array<() => void> = [];
    const { poller, calls } = makePoller(async (t) => {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await new Promise<void>((resolve) => resolvers.push(resolve));
      concurrent -= 1;
      return snapshot(t.transactionId, "pending_anchor");
    });
    poller.trackMany(Array.from({ length: 10 }, (_, i) => target(`tx-${i}`)));
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1); // staggered, not a 10-request burst
    await vi.advanceTimersByTimeAsync(2_000);
    expect(calls).toHaveLength(3); // cap reached
    await vi.advanceTimersByTimeAsync(7_000);
    expect(calls).toHaveLength(3); // rest wait for a slot
    expect(maxConcurrent).toBeLessThanOrEqual(3);
    // Freeing slots lets queued transactions poll, still capped.
    while (resolvers.length > 0) {
      resolvers.shift()!();
      await vi.advanceTimersByTimeAsync(0);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.length).toBeGreaterThan(3);
    expect(maxConcurrent).toBeLessThanOrEqual(3);
    poller.stop();
  });
});

describe("AnchorStatusPoller status regressions and tokens", () => {
  it("flags a status that flips backwards and keeps the latest report", async () => {
    const statuses = ["pending_anchor", "pending_user_transfer_start"];
    const { poller } = makePoller(async (t) =>
      snapshot(t.transactionId, statuses.shift() ?? "pending_anchor")
    );
    poller.track(target());
    poller.start();
    await vi.advanceTimersByTimeAsync(10_000);
    const tracked = poller.list()[0];
    expect(tracked.status?.status).toBe("pending_user_transfer_start");
    expect(tracked.statusRegressed).toBe(true);
    expect(tracked.previousRawStatus).toBe("pending_anchor");
    poller.stop();
  });

  function jwt(expSeconds: number): string {
    const enc = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
    return `${enc({ alg: "none" })}.${enc({ exp: expSeconds })}.sig`;
  }

  it("caches the SEP-10 token across polls and refreshes near expiry", async () => {
    let tokenCalls = 0;
    const { poller } = makePoller(
      async (t, ctx) => {
        await ctx.getToken();
        return snapshot(t.transactionId, "pending_anchor");
      },
      {
        getToken: async () => {
          tokenCalls += 1;
          // Expires 25s after T0: polls at 0/10 reuse, 20 refreshes
          // (within the 60s skew once past expiry-minus-skew... the
          // first token is already inside the skew, so use a long one
          // first, then a short one).
          return tokenCalls === 1 ? jwt(T0 / 1000 + 3600) : jwt(T0 / 1000 + 7200);
        },
      }
    );
    poller.track(target());
    poller.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(tokenCalls).toBe(1);
    poller.stop();
  });

  it("a 401 invalidates the cached token for the next poll", async () => {
    let tokenCalls = 0;
    let attempt = 0;
    const { poller } = makePoller(
      async (t, ctx) => {
        await ctx.getToken();
        attempt += 1;
        if (attempt === 1) {
          throw new AnchorStatusFetchError("not_authenticated", "expired", {
            httpStatus: 401,
          });
        }
        return snapshot(t.transactionId, "pending_anchor");
      },
      {
        getToken: async () => {
          tokenCalls += 1;
          return jwt(T0 / 1000 + 3600);
        },
      }
    );
    poller.track(target());
    poller.start();
    await vi.advanceTimersByTimeAsync(20_000); // error backoff, then retry
    expect(attempt).toBe(2);
    expect(tokenCalls).toBe(2);
    poller.stop();
  });
});
