// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConnectedApps } from "../../components/ConnectedApps";
import {
  createDappPermissionStore,
  type DappPermissionStorage,
} from "../../lib/dapp/permissions";
import { click, createHarness, type Harness } from "./helpers";

const ACCOUNT_A = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

vi.mock("../../components/WalletProvider", () => ({
  useWallet: () => ({
    publicKey: ACCOUNT_A,
    walletStatus: "unlocked",
  }),
}));

class MemoryStorage implements DappPermissionStorage {
  readonly map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.has(k) ? this.map.get(k)! : null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, String(v));
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

let h: Harness;

beforeEach(() => {
  h = createHarness();
});

afterEach(async () => {
  await h.unmount();
});

describe("ConnectedApps UI (#66)", () => {
  it("renders empty state when no grants exist and seeds fixtures only on explicit dev action", async () => {
    const now = 1_700_000_000_000;
    const store = createDappPermissionStore(new MemoryStorage(), { now: () => now });

    await h.render(
      <ConnectedApps
        store={store}
        account={ACCOUNT_A}
        network="testnet"
        allowDevFixtures
        now={() => now}
      />
    );

    expect(h.text()).toContain("No connected apps");
    expect(h.text()).toContain("Preview · no live provider");

    await click(h.button("Load dev fixtures"));
    expect(h.text()).toContain("https://dex.example.org");
    expect(h.text()).toContain("View public address");
    expect(h.text()).toContain("Request signatures");
    expect(h.text()).toContain("Expires in");
  });

  it("lists grants with punycode badge and revokes immediately on one tap", async () => {
    const now = 1_700_000_000_000;
    const store = createDappPermissionStore(new MemoryStorage(), { now: () => now });
    store.grant({
      origin: "https://münchen.example",
      account: ACCOUNT_A,
      network: "testnet",
      scopes: ["view_address"],
      ttlMs: 60 * 60 * 1000,
    });

    await h.render(
      <ConnectedApps
        store={store}
        account={ACCOUNT_A}
        network="testnet"
        now={() => now}
      />
    );

    expect(h.text()).toContain("https://xn--mnchen-3ya.example");
    expect(h.text()).toContain("Punycode (IDN) origin");

    await click(h.button("Revoke"));
    expect(h.text()).toContain("No connected apps");
    expect(
      store.check({
        origin: "https://xn--mnchen-3ya.example",
        account: ACCOUNT_A,
        network: "testnet",
        scope: "view_address",
      })
    ).toBe(false);
  });
});
