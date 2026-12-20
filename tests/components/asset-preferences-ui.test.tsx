// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BalanceList } from "../../components/BalanceList";
import { TrustlineManager } from "../../components/TrustlineManager";
import { click, createHarness, type Harness } from "./helpers";

/** Pin and hide-zero behaviour in the balance and trustline lists (issue #121). */

const ISSUER_A = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

/** Pin control accessible name: includes the issuer (copycat-safe). */
const pinLabel = (code: string, state: "Pin" | "Unpin" = "Pin") =>
  `${state} ${code} issued by ${ISSUER_A}`;

// The preference store is an app-wide singleton, so every test uses its own
// account to start from clean defaults (also proving account scoping).
let accountCounter = 0;
const nextAccount = () => `GTESTACCOUNT${++accountCounter}`;

vi.mock("../../components/AssetSearch", () => ({ AssetSearch: () => null }));
vi.mock("../../components/TrustlineLimitsDashboard", () => ({
  TrustlineLimitsDashboard: () => null,
}));

let wallet: Record<string, unknown>;
vi.mock("../../components/WalletProvider", () => ({ useWallet: () => wallet }));

function makeWallet(publicKey = nextAccount()) {
  return {
    publicKey,
    walletStatus: "unlocked",
    account: { sequence: "1" },
    balances: [
      { assetCode: "ZED", assetIssuer: ISSUER_A, total: "0" },
      { assetCode: "native", total: "100", available: "98" },
      { assetCode: "USDC", assetIssuer: ISSUER_A, total: "5", available: "5" },
      { assetCode: "EURC", assetIssuer: ISSUER_A, total: "0", available: "0" },
    ],
    reserve: null,
    notFunded: false,
    status: "ready",
    error: null,
    fetchedAt: null,
    refresh: vi.fn(async () => {}),
    signAndSubmit: vi.fn(),
    friendlyError: () => "error",
  };
}

function codes(h: Harness): string[] {
  return Array.from(
    h.container.querySelectorAll("li span.text-sm.font-medium, li p.flex")
  )
    .map((el) => el.textContent?.replace(/Pinned|Pin/g, "").trim() ?? "")
    .filter(Boolean);
}

let h: Harness;
beforeEach(() => {
  localStorage.clear();
  wallet = makeWallet();
  h = createHarness();
});
afterEach(async () => {
  await h.unmount();
});

describe("BalanceList preferences", () => {
  it("orders XLM first, then alphabetically, by default", async () => {
    await h.render(<BalanceList />);
    expect(codes(h)).toEqual(["XLM", "EURC", "USDC", "ZED"]);
  });

  it("pins an asset to the top, persists it, and survives a remount", async () => {
    await h.render(<BalanceList />);
    const usdcPin = h.container.querySelector(
      `button[aria-label="${pinLabel("USDC")}"]`
    ) as HTMLElement;
    await click(usdcPin);
    expect(codes(h)[0]).toBe("USDC");
    expect(
      h.container
        .querySelector(`button[aria-label="${pinLabel("USDC", "Unpin")}"]`)
        ?.getAttribute("aria-pressed")
    ).toBe("true");

    await h.unmount();
    h = createHarness();
    await h.render(<BalanceList />);
    expect(codes(h)[0]).toBe("USDC");
  });

  it("hides zero balances, shows the count, and unhides in one tap", async () => {
    await h.render(<BalanceList />);
    const toggle = h.container.querySelector(
      'input[type="checkbox"]'
    ) as HTMLInputElement;
    await click(toggle);
    expect(codes(h)).toEqual(["XLM", "USDC"]);
    expect(h.text()).toContain("2 hidden");
    await click(h.button("Show all"));
    expect(codes(h)).toEqual(["XLM", "EURC", "USDC", "ZED"]);
  });

  it("never hides a pinned zero-balance asset", async () => {
    await h.render(<BalanceList />);
    await click(
      h.container.querySelector(`button[aria-label="${pinLabel("ZED")}"]`) as HTMLElement
    );
    await click(h.container.querySelector('input[type="checkbox"]') as HTMLInputElement);
    expect(codes(h)).toEqual(["ZED", "XLM", "USDC"]);
    expect(h.text()).toContain("1 hidden");
  });

  it("does not share pins with another account", async () => {
    await h.render(<BalanceList />);
    await click(
      h.container.querySelector(`button[aria-label="${pinLabel("USDC")}"]`) as HTMLElement
    );
    await h.unmount();
    wallet = makeWallet(); // a different account
    h = createHarness();
    await h.render(<BalanceList />);
    expect(codes(h)[0]).toBe("XLM");
  });
});

describe("TrustlineManager preferences", () => {
  it("applies the same pin and hide-zero preferences", async () => {
    await h.render(<TrustlineManager />);
    await click(
      h.container.querySelector(`button[aria-label="${pinLabel("USDC")}"]`) as HTMLElement
    );
    const rows = () =>
      Array.from(h.container.querySelectorAll("ul li p.flex")).map((p) =>
        p.textContent?.replace(/Pinned|Pin/g, "").trim()
      );
    expect(rows()).toEqual(["USDC", "EURC", "ZED"]);
    await click(h.container.querySelector('input[type="checkbox"]') as HTMLInputElement);
    expect(rows()).toEqual(["USDC"]);
    expect(h.text()).toContain("2 hidden");
  });
});

describe("pin control accessibility", () => {
  it("gives same-code assets from different issuers distinct accessible names", async () => {
    const ISSUER_B = "GDUKMGUGDZQK6YHYA5Z6AY2G4XDSZPSZ3SW5UN3ARVMO6QSRDWP5YLEX";
    wallet = {
      ...makeWallet(),
      balances: [
        { assetCode: "native", total: "100", available: "98" },
        { assetCode: "USDC", assetIssuer: ISSUER_A, total: "5", available: "5" },
        { assetCode: "USDC", assetIssuer: ISSUER_B, total: "5", available: "5" },
      ],
    };
    await h.render(<BalanceList />);
    const names = Array.from(h.container.querySelectorAll("button[aria-pressed]")).map(
      (b) => b.getAttribute("aria-label")
    );
    expect(names).toContain(`Pin USDC issued by ${ISSUER_A}`);
    expect(names).toContain(`Pin USDC issued by ${ISSUER_B}`);
    expect(new Set(names).size).toBe(names.length);
  });

  it("shows the hide-zero control even with a single asset", async () => {
    wallet = {
      ...makeWallet(),
      balances: [{ assetCode: "native", total: "100", available: "98" }],
    };
    await h.render(<BalanceList />);
    expect(h.container.querySelector('input[type="checkbox"]')).not.toBeNull();
  });
});
