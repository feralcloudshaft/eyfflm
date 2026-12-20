// free signals: https://194-242-56-10.sslip.io/m/gh
// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SecurityActivity } from "../../components/SecurityActivity";
import {
  SECURITY_LOG_STORAGE_KEY,
  SECURITY_LOG_VERSION,
  recordSecurityEvent,
} from "../../lib/wallet/security-log";
import { click, createHarness, type Harness } from "./helpers";

/**
 * SecurityActivity viewer states (issue #25): unlocked-only gate (a
 * locked viewer would leak usage patterns to whoever holds the
 * device), plain-language entries newest first, empty and corrupted
 * states, and a clear flow that states its real effect. The real
 * security-log module runs against jsdom localStorage; only the
 * wallet lock state is mocked at the component boundary.
 */

let walletStatus = "unlocked";

vi.mock("../../components/WalletProvider", () => ({
  useWallet: () => ({ walletStatus }),
}));

let h: Harness;
beforeEach(() => {
  walletStatus = "unlocked";
  window.localStorage.clear();
  h = createHarness();
});
afterEach(async () => {
  await h.unmount();
  window.localStorage.clear();
});

function seedRaw(value: string) {
  window.localStorage.setItem(SECURITY_LOG_STORAGE_KEY, value);
}

describe("SecurityActivity locked gate", () => {
  it.each(["locked", "checking", "none"])(
    "%s: shows no entries, no counts, no clear button",
    async (status) => {
      recordSecurityEvent({ type: "unlock_succeeded" });
      recordSecurityEvent({ type: "unlock_failed" });
      walletStatus = status;
      await h.render(<SecurityActivity />);
      expect(h.text()).toContain("Unlock the wallet to see security activity");
      expect(h.text()).not.toContain("Wallet unlocked");
      expect(h.text()).not.toContain("Unlock attempt failed");
      expect(h.container.querySelectorAll("button")).toHaveLength(0);
      expect(h.container.querySelectorAll("li")).toHaveLength(0);
    }
  );

  it("locking while open removes entries from the screen", async () => {
    recordSecurityEvent({ type: "unlock_succeeded" });
    await h.render(<SecurityActivity />);
    expect(h.text()).toContain("Wallet unlocked");

    walletStatus = "locked";
    await h.render(<SecurityActivity />);
    expect(h.text()).not.toContain("Wallet unlocked");
    expect(h.text()).toContain("Unlock the wallet to see security activity");
  });
});

describe("SecurityActivity unlocked states", () => {
  it("empty state explains the record and offers no clear", async () => {
    await h.render(<SecurityActivity />);
    expect(h.text()).toContain("No security activity recorded on this device yet.");
    expect(h.text()).toContain("never contain your password, secret key");
    expect(h.text()).toContain("not proof");
    expect(h.container.querySelectorAll("button")).toHaveLength(0);
  });

  it("lists entries in plain language, newest first", async () => {
    seedRaw(
      JSON.stringify({
        version: SECURITY_LOG_VERSION,
        events: [
          { type: "unlock_succeeded", at: 1_700_000_000_000 },
          { type: "wallet_locked", at: 1_700_000_060_000, detail: "manual" },
          {
            type: "account_summary_download_started",
            at: 1_700_000_120_000,
          },
        ],
      })
    );
    await h.render(<SecurityActivity />);
    const items = Array.from(h.container.querySelectorAll("li")).map(
      (li) => li.textContent ?? ""
    );
    expect(items).toHaveLength(3);
    expect(items[0]).toContain("Account summary download started");
    expect(items[1]).toContain("You locked the wallet");
    expect(items[2]).toContain("Wallet unlocked");
    // Device-clock honesty is stated, not implied to be server time.
    expect(h.text()).toContain("this device's clock");
  });

  it("automatic lock wording does not claim to know the cause", async () => {
    seedRaw(
      JSON.stringify({
        version: SECURITY_LOG_VERSION,
        events: [
          {
            type: "wallet_locked",
            at: 1_700_000_000_000,
            detail: "automatic_or_tab_close",
          },
        ],
      })
    );
    await h.render(<SecurityActivity />);
    expect(h.text()).toContain("Wallet locked (inactivity timeout or tab closed)");
  });

  it("extra fields planted in storage are never rendered", async () => {
    seedRaw(
      JSON.stringify({
        version: SECURITY_LOG_VERSION,
        events: [
          {
            type: "unlock_failed",
            at: 1_700_000_000_000,
            password: "hunter2hunter2",
            address: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
          },
        ],
      })
    );
    await h.render(<SecurityActivity />);
    expect(h.text()).toContain("Unlock attempt failed");
    expect(h.text()).not.toContain("hunter2");
    expect(h.text()).not.toContain("GAAAA");
  });

  it("corrupted state is shown honestly and can be cleared", async () => {
    seedRaw("{damaged");
    await h.render(<SecurityActivity />);
    expect(h.text()).toContain("could not be read and was ignored");
    expect(h.text()).toContain("No security activity recorded on this device yet.");

    await click(h.button("Clear security activity"));
    await click(h.button("Confirm clear"));
    expect(window.localStorage.getItem(SECURITY_LOG_STORAGE_KEY)).toBeNull();
    expect(h.text()).not.toContain("could not be read");
    expect(h.text()).toContain("cleared from this browser");
  });

  it("an event recorded while open appears without a reload", async () => {
    await h.render(<SecurityActivity />);
    expect(h.text()).toContain("No security activity recorded");
    await act(async () => {
      recordSecurityEvent({ type: "account_summary_download_started" });
    });
    expect(h.text()).toContain("Account summary download started");
  });
});

describe("SecurityActivity clear flow", () => {
  beforeEach(() => {
    recordSecurityEvent({ type: "unlock_succeeded" });
  });

  it("states the honest effect; cancel keeps the entries", async () => {
    await h.render(<SecurityActivity />);
    await click(h.button("Clear security activity"));
    expect(h.text()).toContain("removes the entries stored here only");
    expect(h.text()).toContain("cannot remove screenshots");
    expect(h.text()).toContain("new activity will be recorded again");

    await click(h.button("Cancel"));
    expect(h.text()).toContain("Wallet unlocked");
    expect(window.localStorage.getItem(SECURITY_LOG_STORAGE_KEY)).not.toBeNull();
  });

  it("confirm clears storage and shows the empty state", async () => {
    await h.render(<SecurityActivity />);
    await click(h.button("Clear security activity"));
    await click(h.button("Confirm clear"));
    expect(window.localStorage.getItem(SECURITY_LOG_STORAGE_KEY)).toBeNull();
    expect(h.text()).toContain("No security activity recorded on this device yet.");
    expect(h.text()).toContain("Security activity cleared from this browser.");
  });

  it("a failed clear says so instead of claiming success", async () => {
    const removeItem = vi
      .spyOn(Storage.prototype, "removeItem")
      .mockImplementation(() => {
        throw new Error("Access is denied.");
      });
    try {
      await h.render(<SecurityActivity />);
      await click(h.button("Clear security activity"));
      await click(h.button("Confirm clear"));
      expect(h.text()).toContain("Could not clear");
      expect(h.text()).toContain("Wallet unlocked");
    } finally {
      removeItem.mockRestore();
    }
  });
});
