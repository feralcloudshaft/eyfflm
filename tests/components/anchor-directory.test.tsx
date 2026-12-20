// @vitest-environment jsdom
import { Keypair } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AnchorDirectory } from "../../components/AnchorDirectory";
import { capabilityMatrix, type AnchorDirectoryRow } from "../../lib/anchors/registry";
import type { AnchorConfig } from "../../lib/anchors/sep24";
import { createHarness, type Harness } from "./helpers";

/** Anchor directory UI states (issue #55). */

const serverKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 41));
const issuerKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 42));

const anchor: AnchorConfig = {
  id: "example-anchor",
  name: "A Very Long Example Anchor Name That Must Wrap Without Breaking Layout",
  homeDomain: "anchor.example.test",
  webAuthEndpoint: "https://anchor.example.test/auth",
  signingKey: serverKey.publicKey(),
  transferServerSep24: "https://anchor.example.test/sep24",
  sep6TransferServer: "https://anchor.example.test/sep6",
  quoteServer: "https://anchor.example.test/sep38",
  assets: [{ code: "USDTEST", issuer: issuerKey.publicKey() }],
  network: "testnet",
};

let harness: Harness | null = null;
afterEach(async () => {
  await harness?.unmount();
  harness = null;
});

describe("AnchorDirectory (#55)", () => {
  it("renders loading, empty, and error states distinctly", async () => {
    harness = createHarness();
    const props = { anchors: [anchor], selectedId: anchor.id, onSelect: vi.fn() };
    await harness.render(<AnchorDirectory {...props} state="loading" />);
    expect(harness.byRole("status")[0]?.textContent).toMatch(/Loading anchors/);

    await harness.render(
      <AnchorDirectory anchors={[]} selectedId="" onSelect={vi.fn()} />
    );
    expect(harness.text()).toMatch(/No anchors are configured/);

    await harness.render(<AnchorDirectory {...props} state="error" />);
    expect(harness.byRole("alert")[0]?.textContent).toMatch(/could not be loaded/);
  });

  it("shows capabilities, SEP-38 draft/indicative label, and is keyboard accessible", async () => {
    harness = createHarness();
    const onSelect = vi.fn();
    await harness.render(
      <AnchorDirectory anchors={[anchor]} selectedId="" onSelect={onSelect} />
    );
    expect(harness.text()).toContain("SEP-24 interactive");
    expect(harness.text()).toContain("SEP-6 API");
    expect(harness.text()).toContain("SEP-38 quotes (draft — indicative only)");
    expect(harness.text()).toContain("USDTEST: deposit + withdraw");
    expect(harness.text()).toMatch(/without ranking or endorsement/);
    const choose = harness.button("Choose");
    expect(choose.getAttribute("aria-pressed")).toBe("false");
    choose.focus();
    expect(document.activeElement).toBe(choose);
    choose.click();
    expect(onSelect).toHaveBeenCalledWith(anchor.id);
  });

  it("shows per-anchor error/disabled reasons and disables choosing", async () => {
    harness = createHarness();
    const rows: AnchorDirectoryRow[] = [
      {
        anchor,
        enabled: false,
        reasons: ["Allowlisted for testnet only; this wallet is on mainnet."],
        matrix: capabilityMatrix(anchor),
        tomlState: "unavailable",
      },
    ];
    await harness.render(
      <AnchorDirectory anchors={[anchor]} rows={rows} selectedId="" onSelect={vi.fn()} />
    );
    expect(harness.text()).toContain("stellar.toml unavailable");
    expect(harness.text()).toMatch(/testnet only/);
    expect(harness.button("Choose").disabled).toBe(true);
  });
});
