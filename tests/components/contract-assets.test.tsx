// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrKey } from "@stellar/stellar-sdk";

import { BalanceList } from "../../components/BalanceList";
import { CONTRACT_WATCHLIST_KEY } from "../../lib/soroban/assets";
import type { ContractBalanceResult } from "../../lib/soroban/balances";
import { click, createHarness, flush, typeInto, type Harness } from "./helpers";

/**
 * Contract-assets section of BalanceList (issue #68): labelling that keeps
 * Soroban balances distinct from trustlines, contract id always shown,
 * and per-row failure isolation. The simulation transport is mocked at
 * the lib/soroban/balances seam; the watchlist is the real local store.
 */

const SOURCE = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(1));
const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n));
const GOOD = contract(7);
const BAD = contract(8);

let wallet: Record<string, unknown>;
const fetchContractBalances = vi.fn();

vi.mock("../../components/WalletProvider", () => ({
  useWallet: () => wallet,
}));

vi.mock("../../lib/soroban/balances", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/soroban/balances")>();
  return {
    ...actual,
    fetchContractBalances: (...args: unknown[]) => fetchContractBalances(...args),
  };
});

function baseWallet() {
  return {
    publicKey: SOURCE,
    walletStatus: "unlocked",
    balances: [
      {
        assetCode: "native",
        total: "100",
        available: "98.5",
        sellingLiabilities: "0",
        buyingLiabilities: "0",
      },
    ],
    reserve: null,
    notFunded: false,
    status: "ready",
    error: null,
    refresh: vi.fn(async () => {}),
    watcherNotice: null,
  };
}

function seedWatchlist(ids: string[]) {
  localStorage.setItem(
    CONTRACT_WATCHLIST_KEY,
    JSON.stringify({
      version: 1,
      entries: ids.map((contractId, i) => ({
        contractId,
        network: "testnet",
        addedAt: i + 1,
      })),
    })
  );
}

/** Mock that resolves rows through onResult, like the real bounded pool. */
function mockResults(results: ContractBalanceResult[]) {
  fetchContractBalances.mockImplementation(
    async (
      _source: string,
      ids: string[],
      options?: { onResult?: (r: ContractBalanceResult, i: number) => void }
    ) => {
      const selected = results.filter((r) => ids.includes(r.contractId));
      selected.forEach((result, index) => options?.onResult?.(result, index));
      return selected;
    }
  );
}

const okRow: ContractBalanceResult = {
  status: "ok",
  contractId: GOOD,
  rawBalance: "1234567",
  formattedBalance: "0.1234567",
  decimals: 7,
  symbol: "USDC", // contract-reported; may be impersonating the real asset
  name: "Definitely Real USD",
  warnings: [],
};
const archivedRow: ContractBalanceResult = {
  status: "error",
  contractId: BAD,
  kind: "archived",
  message:
    "This contract's data is archived (expired) on the network, so its " +
    "balance cannot be read right now. Nyx does not restore archived entries automatically.",
};

let h: Harness;
beforeEach(() => {
  wallet = baseWallet();
  fetchContractBalances.mockReset();
  localStorage.clear();
  h = createHarness();
});
afterEach(async () => {
  await h.unmount();
});

describe("BalanceList contract assets section", () => {
  it("starts empty with no endorsed tokens and honest labelling", async () => {
    await h.render(<BalanceList />);
    await flush();
    expect(h.text()).toContain("Contract assets");
    expect(h.text()).toContain("No contract assets watched yet");
    expect(h.text()).toContain("does not suggest or endorse any token");
    expect(h.text()).toContain("These are not trustlines");
    expect(h.text()).toContain("no XLM reserve is held or deducted");
    expect(h.text()).toContain("simulation only — nothing is signed or submitted");
    // Classic balances still render beside the section.
    expect(h.text()).toContain("98.5 XLM available");
    expect(fetchContractBalances).not.toHaveBeenCalled();
  });

  it("labels rows not-a-trustline, always shows the contract id, isolates failures", async () => {
    seedWatchlist([GOOD, BAD]);
    mockResults([okRow, archivedRow]);
    await h.render(<BalanceList />);
    await flush();

    // Good row renders exactly, beside (not merged into) classic balances.
    expect(h.text()).toContain("0.1234567 USDC");
    expect(h.text()).toContain("1234567 raw units · 7 decimals");
    expect(h.text()).toContain("Definitely Real USD (contract-reported, unverified)");
    // Both rows carry the not-a-trustline label and a truncated contract
    // id with a copy affordance — symbol impersonation cannot hide identity.
    expect(h.text().match(/via Soroban contract — not a trustline/g)).toHaveLength(2);
    expect(h.text()).toContain(`${GOOD.slice(0, 6)}…${GOOD.slice(-4)}`);
    expect(h.text()).toContain(`${BAD.slice(0, 6)}…${BAD.slice(-4)}`);
    const copyButtons = Array.from(h.container.querySelectorAll("button")).filter((b) =>
      b.getAttribute("aria-label")?.startsWith("Copy full contract id")
    );
    expect(copyButtons).toHaveLength(2);
    // Partial failure: archived row explains itself inline, good row stands.
    expect(h.text()).toContain("Couldn't load");
    expect(h.text()).toContain("archived (expired)");
    expect(h.text()).toContain("does not restore archived entries");
    expect(fetchContractBalances).toHaveBeenCalledWith(
      SOURCE,
      [GOOD, BAD],
      expect.objectContaining({ onResult: expect.any(Function) })
    );
  });

  it("shows a loading skeleton per row while simulations are in flight", async () => {
    seedWatchlist([GOOD]);
    let resolveLoad: (v: ContractBalanceResult[]) => void = () => {};
    fetchContractBalances.mockImplementation(
      () => new Promise((resolve) => (resolveLoad = resolve))
    );
    await h.render(<BalanceList />);
    await flush();
    expect(h.text()).toContain("Loading contract balance…");
    expect(
      h
        .byRole("status")
        .some((e) =>
          e.getAttribute("aria-label")?.startsWith("Loading balance for contract")
        )
    ).toBe(true);
    // Identity + labelling are visible even before the balance arrives.
    expect(h.text()).toContain("via Soroban contract — not a trustline");
    expect(h.text()).toContain(`${GOOD.slice(0, 6)}…${GOOD.slice(-4)}`);

    resolveLoad([okRow]);
    await flush();
  });

  it("adds a validated contract to the local watchlist and removes it again", async () => {
    mockResults([okRow]);
    await h.render(<BalanceList />);
    await flush();

    // G-address is rejected with a field error; nothing is stored/fetched.
    await typeInto(h.byLabel("Watch a contract (C-address)"), SOURCE);
    await click(h.button("Add contract"));
    await flush();
    expect(h.text()).toContain("Enter a valid Soroban contract id");
    expect(fetchContractBalances).not.toHaveBeenCalled();
    expect(localStorage.getItem(CONTRACT_WATCHLIST_KEY)).toBeNull();

    await typeInto(h.byLabel("Watch a contract (C-address)"), GOOD);
    await click(h.button("Add contract"));
    await flush();
    expect(h.text()).toContain("0.1234567 USDC");
    expect(fetchContractBalances).toHaveBeenCalledWith(
      SOURCE,
      [GOOD],
      expect.objectContaining({ onResult: expect.any(Function) })
    );
    expect(localStorage.getItem(CONTRACT_WATCHLIST_KEY)).toContain(GOOD);

    const remove = Array.from(h.container.querySelectorAll("button")).find((b) =>
      b.getAttribute("aria-label")?.startsWith("Remove contract")
    );
    if (!remove) throw new Error("remove button not found");
    await click(remove);
    await flush();
    expect(h.text()).toContain("No contract assets watched yet");
    expect(localStorage.getItem(CONTRACT_WATCHLIST_KEY)).not.toContain(GOOD);
  });

  it("refresh respects the minimum interval instead of spamming RPC", async () => {
    seedWatchlist([GOOD]);
    mockResults([okRow]);
    await h.render(<BalanceList />);
    await flush();
    expect(fetchContractBalances).toHaveBeenCalledTimes(1);

    await click(h.button("Refresh contract balances"));
    await flush();
    // Immediate refresh is refused with an explanation; no second fetch.
    expect(fetchContractBalances).toHaveBeenCalledTimes(1);
    expect(h.text()).toContain("wait a few seconds between contract-balance refreshes");
  });
});
