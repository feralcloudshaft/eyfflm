import { describe, expect, it } from "vitest";

import {
  AUTO_LOCK_WARNING_LEAD_MS,
  lockReasonCopy,
  resolveLockReason,
  secondsRemaining,
  warningDelayMs,
} from "../lib/auto-lock-ui";
import { INACTIVITY_TIMEOUT_MS } from "../lib/wallet/session";

describe("auto-lock UI helpers", () => {
  it("warns 30 seconds before the existing 5-minute timeout", () => {
    expect(AUTO_LOCK_WARNING_LEAD_MS).toBe(30_000);
    expect(INACTIVITY_TIMEOUT_MS).toBe(5 * 60_000);
  });

  it("derives the warning delay from the real session deadline", () => {
    expect(warningDelayMs(INACTIVITY_TIMEOUT_MS, AUTO_LOCK_WARNING_LEAD_MS, 0)).toBe(
      270_000
    );
    expect(warningDelayMs(100_000, AUTO_LOCK_WARNING_LEAD_MS, 80_000)).toBe(0);
    expect(warningDelayMs(INACTIVITY_TIMEOUT_MS, 10_000, 1_000)).toBe(289_000);
  });

  it("classifies manual locks first, then background-tab idle, then idle", () => {
    expect(resolveLockReason({ manual: true, tabHidden: true })).toBe("manual");
    expect(resolveLockReason({ manual: true, tabHidden: false })).toBe("manual");
    expect(resolveLockReason({ manual: false, tabHidden: true })).toBe("tab-hidden");
    expect(resolveLockReason({ manual: false, tabHidden: false })).toBe("idle");
  });

  it("computes remaining seconds monotonically and clamps at zero", () => {
    expect(secondsRemaining(30_000, 0)).toBe(30);
    expect(secondsRemaining(30_000, 1_000)).toBe(29);
    expect(secondsRemaining(30_000, 29_001)).toBe(1);
    expect(secondsRemaining(30_000, 30_000)).toBe(0);
    expect(secondsRemaining(30_000, 999_999)).toBe(0);
  });

  it("gives distinct copy for idle, manual, and background-tab locks", () => {
    const idle = lockReasonCopy("idle", 5);
    const manual = lockReasonCopy("manual", 5);
    const hidden = lockReasonCopy("tab-hidden", 5);
    expect(idle.title).toContain("5 minutes without activity");
    expect(manual.title).toBe("You locked this wallet");
    expect(hidden.title).toContain("background tab");
    expect(new Set([idle.title, manual.title, hidden.title]).size).toBe(3);
    for (const copy of [idle, manual, hidden]) {
      expect(copy.body).toMatch(/not saved|does not save/);
      expect(copy.body).toContain("unsent form");
      expect(copy.body).not.toMatch(/password stored|restored automatically/i);
    }
    expect(hidden.body).toContain("Background time counts");
    expect(manual.body).toContain("stored wallet is still in this browser");
  });
});
