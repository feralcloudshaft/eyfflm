// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HistoryList } from "../../components/HistoryList";
import { click, createHarness, flush, typeInto, type Harness } from "./helpers";

let wallet: Record<string, unknown>;
const fetchAccountHistoryPage = vi.fn();

vi.mock("../../components/WalletProvider", () => ({
  useWallet: () => wallet,
}));

vi.mock("../../lib/stellar/history", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/stellar/history")>();
  return {
    ...actual,
    fetchAccountHistoryPage: (...args: unknown[]) => fetchAccountHistoryPage(...args),
  };
});

const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

function selectOption(select: HTMLSelectElement, value: string) {
  return act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

let h: Harness;

beforeEach(() => {
  wallet = {
    publicKey: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    walletStatus: "unlocked",
    balances: [{ assetCode: "native", total: "100", available: "99" }],
    reserve: null,
    notFunded: false,
    status: "ready",
    error: null,
    refresh: vi.fn(async () => {}),
    liveEvents: [],
    refreshSignal: 0,
    friendlyError: (e: unknown) => (e instanceof Error ? e.message : "error"),
  };
  fetchAccountHistoryPage.mockReset();
  h = createHarness();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await h.unmount();
});

describe("HistoryList search, filter, and export UI (#72)", () => {
  const samplePage = {
    entries: [
      {
        id: "1",
        operationType: "payment",
        direction: "received",
        amount: "10",
        assetCode: "native",
        counterparty: ISSUER,
        memo: "Coffee ☕",
        createdAt: "2026-12-18T12:00:00Z",
        successful: true,
        hash: "aaaa1111bbbb2222",
      },
      {
        id: "2",
        operationType: "payment",
        direction: "sent",
        amount: "25.5",
        assetCode: "USDC",
        assetIssuer: ISSUER,
        counterparty: "GDEXAMPLE22222222222222222222222222222222222222222222222",
        memo: "Rent",
        createdAt: "2026-12-17T12:00:00Z",
        successful: true,
        hash: "cccc3333dddd4444",
      },
      {
        id: "3",
        operationType: "change_trust",
        direction: "other",
        amount: "1000",
        trustlineLimit: "1000",
        assetCode: "USDC",
        assetIssuer: ISSUER,
        counterparty: ISSUER,
        createdAt: "2026-12-16T12:00:00Z",
        successful: true,
        hash: "eeee5555ffff6666",
      },
    ],
    nextCursor: "cursor-next",
  };

  it("filters by search and dropdowns, states coverage honestly, and shows distinct empty-result state", async () => {
    fetchAccountHistoryPage.mockResolvedValueOnce(samplePage);
    await h.render(<HistoryList />);
    await flush();

    expect(h.text()).toContain(
      "Searching 3 loaded entries — load more to search older activity."
    );

    const searchInput = h.byLabel("Search activity");
    await typeInto(searchInput, "Rent");
    expect(h.text()).toContain("Showing 1 of 3 loaded entries");
    expect(h.text()).toContain("−25.5 USDC");
    expect(h.text()).not.toContain("+10 XLM");

    // Combine with direction filter that yields zero results -> distinct empty-result state
    const directionSelect = h.byLabel("Direction") as unknown as HTMLSelectElement;
    await selectOption(directionSelect, "received");
    expect(h.text()).toContain("No loaded entries match your current search or filters.");
    expect(h.text()).not.toContain("No transactions yet on this account.");

    // Clear filters restores full loaded list
    await click(h.button("Clear filters"));
    expect(h.text()).toContain("+10 XLM");
    expect(h.text()).toContain("−25.5 USDC");
    expect(h.text()).toContain("Trustline USDC");
  });

  it("exports CSV and JSON locally without making network requests", async () => {
    fetchAccountHistoryPage.mockResolvedValueOnce(samplePage);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const createObjectURL = vi.fn(() => "blob:nyx-test");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      value: createObjectURL,
      configurable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeObjectURL,
      configurable: true,
    });
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    await h.render(<HistoryList />);
    await flush();

    await click(h.button("Export CSV"));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:nyx-test");
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(h.text()).toContain("Exported 3 entries as CSV.");

    await click(h.button("Export JSON"));
    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(h.text()).toContain("Exported 3 entries as JSON.");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
