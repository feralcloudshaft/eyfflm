// free signals: https://194-242-56-10.sslip.io/m/gh
import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";

import {
  capabilityMatrix,
  loadAnchorDirectory,
  validateAllowlist,
} from "../lib/anchors/registry";
import type { AnchorConfig } from "../lib/anchors/sep24";
import { fetchAnchorToml, parseAnchorToml, type AnchorToml } from "../lib/anchors/toml";
import {
  STELLAR_TOML_DUPLICATE_CURRENCY,
  STELLAR_TOML_VALID,
} from "./fixtures/anchors/stellar-toml";

/**
 * Anchor registry tests (issue #55): allowlist validation, capability
 * derivation from allowlist + fixture tomls, and per-anchor degradation.
 * Fixture domains are reserved `.test` names; fetch is mocked.
 */

const serverKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 21));
const issuerKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 22));

function anchor(overrides: Partial<AnchorConfig> = {}): AnchorConfig {
  return {
    id: "example-anchor",
    name: "Example Anchor",
    homeDomain: "anchor.example.test",
    webAuthEndpoint: "https://anchor.example.test/auth",
    signingKey: serverKey.publicKey(),
    transferServerSep24: "https://anchor.example.test/sep24",
    sep6TransferServer: "https://anchor.example.test/sep6",
    quoteServer: "https://anchor.example.test/sep38",
    assets: [{ code: "USDTEST", issuer: issuerKey.publicKey() }],
    network: "testnet",
    ...overrides,
  };
}

const TOML = `
VERSION="2.0.0"
NETWORK_PASSPHRASE="Test SDF Network ; September 2015"
SIGNING_KEY="${serverKey.publicKey()}"
WEB_AUTH_ENDPOINT="https://anchor.example.test/auth"
TRANSFER_SERVER="https://anchor.example.test/sep6"
TRANSFER_SERVER_SEP0024="https://anchor.example.test/sep24"
ANCHOR_QUOTE_SERVER="https://anchor.example.test/sep38"
KYC_SERVER="https://anchor.example.test/kyc"

[DOCUMENTATION]
ORG_NAME="Example Anchor"

[[CURRENCIES]]
code="USDTEST"
issuer="${issuerKey.publicKey()}"
status="live"
is_asset_anchored=true
anchor_asset_type="fiat"
`;

/** Parse a fixture toml via the SEP-1 discovery parser (#54), failing loudly. */
function parseToml(text: string): AnchorToml {
  const result = parseAnchorToml(text, {
    origin: "https://anchor.example.test",
  });
  if (!result.ok) throw new Error(`fixture toml rejected: ${result.error.code}`);
  return result.toml;
}

describe("stellar.toml parser (#55, via #54 discovery)", () => {
  it("parses endpoints, documentation, and currencies from a fixture", () => {
    const toml = parseToml(STELLAR_TOML_VALID);
    expect(toml.webAuthEndpoint).toContain("/auth");
    expect(toml.transferServer).toContain("/sep6");
    expect(toml.transferServerSep24).toContain("/sep24");
    expect(toml.anchorQuoteServer).toContain("/sep38");
    expect(toml.currencies).toHaveLength(1);
    expect(toml.currencies[0]).toMatchObject({ code: "USDTEST", status: "test" });
  });

  it("rejects duplicate currency entries (fail closed, #54 parser)", () => {
    const result = parseAnchorToml(STELLAR_TOML_DUPLICATE_CURRENCY, {
      origin: "https://anchor.example.test",
    });
    expect(result.ok).toBe(false);
  });

  it("rejects malformed documents instead of partially trusting them", () => {
    const result = parseAnchorToml(
      `not toml at all\nTRANSFER_SERVER="https://anchor.example.test/sep6" # comment\n[PRINCIPALS]\nname="x"\n`,
      { origin: "https://anchor.example.test" }
    );
    expect(result.ok).toBe(false);
  });

  it("fetches from the canonical well-known URL for allowlisted anchors", async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://anchor.example.test/.well-known/stellar.toml");
      expect(init?.redirect).toBe("manual");
      return new Response(TOML, { status: 200 });
    });
    const result = await fetchAnchorToml(
      { homeDomain: "anchor.example.test" },
      {
        fetchFn: fetchFn as never,
        allowlist: [{ homeDomain: "anchor.example.test" }],
      }
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.toml.kycServer).toBe("https://anchor.example.test/kyc");
    }
  });
});

describe("allowlist validation (#55)", () => {
  it("enables a well-formed entry on its network", () => {
    const [row] = validateAllowlist([anchor()], "testnet");
    expect(row.enabled).toBe(true);
    expect(row.reasons).toEqual([]);
  });

  it("disables duplicate ids with a reason, keeping the first", () => {
    const rows = validateAllowlist([anchor(), anchor({ name: "Copy" })], "testnet");
    expect(rows[0].enabled).toBe(true);
    expect(rows[1].enabled).toBe(false);
    expect(rows[1].reasons.join(" ")).toMatch(/Duplicate anchor id/);
  });

  it("disables non-https endpoints", () => {
    const [row] = validateAllowlist(
      [anchor({ sep6TransferServer: "http://anchor.example.test/sep6" })],
      "testnet"
    );
    expect(row.enabled).toBe(false);
    expect(row.reasons.join(" ")).toMatch(/https/);
    const [authRow] = validateAllowlist(
      [anchor({ webAuthEndpoint: "http://anchor.example.test/auth" })],
      "testnet"
    );
    expect(authRow.enabled).toBe(false);
  });

  it("disables wrong-network entries with a visible reason", () => {
    const [row] = validateAllowlist([anchor()], "mainnet");
    expect(row.enabled).toBe(false);
    expect(row.reasons.join(" ")).toMatch(/testnet only/);
  });

  it("never throws on a structurally broken entry", () => {
    const broken = anchor({ signingKey: "not-a-key", assets: [] });
    const [row] = validateAllowlist([broken], "testnet");
    expect(row.enabled).toBe(false);
    expect(row.reasons.length).toBeGreaterThan(0);
  });
});

describe("capability matrix (#55)", () => {
  it("reflects allowlist + toml endpoints per asset", () => {
    const matrix = capabilityMatrix(anchor(), parseToml(TOML));
    expect(matrix.sep6).toBe(true);
    expect(matrix.sep24).toBe(true);
    expect(matrix.sep38).toEqual({
      available: true,
      draft: true,
      indicativeOnly: true,
    });
    expect(matrix.kycAdvertised).toBe(true);
    expect(matrix.tomlVerified).toBe(true);
    expect(matrix.assets).toEqual([
      expect.objectContaining({
        code: "USDTEST",
        deposit: true,
        withdraw: true,
        kycRequired: true,
      }),
    ]);
  });

  it("drops an asset the toml no longer lists (stale capability)", () => {
    const toml = parseToml(TOML.replace('code="USDTEST"', 'code="OTHER"'));
    const matrix = capabilityMatrix(anchor(), toml);
    expect(matrix.assets[0].deposit).toBe(false);
    expect(matrix.assets[0].withdraw).toBe(false);
  });

  it("drops a dead-status asset and a moved endpoint", () => {
    const dead = capabilityMatrix(
      anchor(),
      parseToml(TOML.replace('status="live"', 'status="dead"'))
    );
    expect(dead.assets[0].deposit).toBe(false);
    const moved = capabilityMatrix(
      anchor(),
      parseToml(
        TOML.replace(
          'TRANSFER_SERVER="https://anchor.example.test/sep6"',
          'TRANSFER_SERVER="https://elsewhere.example.test/sep6"'
        )
      )
    );
    expect(moved.sep6).toBe(false);
    expect(moved.sep24).toBe(true);
  });

  it("never adds capabilities the allowlist does not permit", () => {
    const noSep6 = anchor({ sep6TransferServer: undefined, quoteServer: undefined });
    const matrix = capabilityMatrix(noSep6, parseToml(TOML));
    expect(matrix.sep6).toBe(false);
    expect(matrix.sep38.available).toBe(false);
  });

  it("reports KYC as unknown, not false, when not advertised", () => {
    const matrix = capabilityMatrix(anchor());
    expect(matrix.tomlVerified).toBe(false);
    expect(matrix.assets[0].kycRequired).toBe("unknown");
  });
});

describe("directory loading (#55)", () => {
  it("degrades per-anchor when one toml is unreachable", async () => {
    const good = anchor();
    const bad = anchor({
      id: "bad-anchor",
      name: "Bad Anchor",
      homeDomain: "bad.example.test",
      webAuthEndpoint: "https://bad.example.test/auth",
      transferServerSep24: "https://bad.example.test/sep24",
      sep6TransferServer: undefined,
      quoteServer: undefined,
    });
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("bad.example.test")) throw new Error("down");
      return new Response(TOML, { status: 200 });
    });
    const rows = await loadAnchorDirectory("testnet", [good, bad], {
      fetchFn: fetchFn as never,
    });
    // Neutral ordering by name.
    expect(rows.map((r) => r.anchor.id)).toEqual(["bad-anchor", "example-anchor"]);
    const badRow = rows[0];
    expect(badRow.tomlState).toBe("unavailable");
    expect(badRow.reasons.join(" ")).toMatch(/stellar\.toml/);
    expect(rows[1].tomlState).toBe("loaded");
    expect(rows[1].matrix.tomlVerified).toBe(true);
  });

  it("keeps disabled entries visible with reasons and skips their toml", async () => {
    const fetchFn = vi.fn(async () => new Response(TOML, { status: 200 }));
    const rows = await loadAnchorDirectory("mainnet", [anchor()], {
      fetchFn: fetchFn as never,
    });
    expect(rows[0].enabled).toBe(false);
    expect(rows[0].tomlState).toBe("not-fetched");
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
