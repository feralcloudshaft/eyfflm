import { Networks, StrKey } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SUPPORTED_NETWORKS, type StellarNetwork } from "../lib/env";

/**
 * Network config and explorer link builders (#149).
 *
 * `lib/stellar/config.ts` picks its network row at import time from
 * NEXT_PUBLIC_STELLAR_NETWORK, so each case stubs the env and re-imports
 * the module. Nothing here touches the network: every assertion is on
 * strings, and the "keys" are generated locally or are fixed fixtures.
 */

type ConfigModule = typeof import("../lib/stellar/config");

async function loadConfig(network: string | undefined): Promise<ConfigModule> {
  vi.stubEnv("NEXT_PUBLIC_STELLAR_NETWORK", network as string);
  vi.resetModules();
  return import("../lib/stellar/config");
}

/** The expected row for each network, field by field. */
const EXPECTED: Record<StellarNetwork, Record<string, unknown>> = {
  testnet: {
    name: "testnet",
    horizonUrl: "https://horizon-testnet.stellar.org",
    rpcUrl: "https://soroban-testnet.stellar.org",
    networkPassphrase: "Test SDF Network ; September 2015",
    explorerBaseUrl: "https://stellar.expert/explorer/testnet",
    friendbotUrl: "https://friendbot.stellar.org",
  },
  mainnet: {
    name: "mainnet",
    horizonUrl: "https://horizon.stellar.org",
    rpcUrl: "https://soroban.stellar.org",
    networkPassphrase: "Public Global Stellar Network ; September 2015",
    explorerBaseUrl: "https://stellar.expert/explorer/public",
    friendbotUrl: null,
  },
};

/** stellar.expert names mainnet "public". */
const EXPLORER_SEGMENT: Record<StellarNetwork, string> = {
  testnet: "testnet",
  mainnet: "public",
};

// A real transaction hash shape (64 lowercase hex) and a valid G-address.
const TX_HASH = "3389e9f0f1a65f19736cacf544c2e825313e8447f569233bb8db39aa607c8889";
const ACCOUNT = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 7));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("stellarConfig network rows", () => {
  it.each(SUPPORTED_NETWORKS)("%s row matches field by field", async (network) => {
    const { stellarConfig } = await loadConfig(network);

    // toEqual, not toMatchObject: an extra or missing field fails too.
    expect(stellarConfig).toEqual(EXPECTED[network]);
  });

  it("uses the SDK passphrase constants", async () => {
    expect((await loadConfig("testnet")).stellarConfig.networkPassphrase).toBe(
      Networks.TESTNET
    );
    expect((await loadConfig("mainnet")).stellarConfig.networkPassphrase).toBe(
      Networks.PUBLIC
    );
  });

  it("has no Friendbot on mainnet", async () => {
    const config = await loadConfig("mainnet");

    expect(config.stellarConfig.friendbotUrl).toBeNull();
    expect(config.friendbotAccountUrl(ACCOUNT)).toBeNull();
  });

  it("builds the testnet Friendbot URL with an encoded addr query", async () => {
    const config = await loadConfig("testnet");

    expect(config.friendbotAccountUrl(ACCOUNT)).toBe(
      `https://friendbot.stellar.org/?addr=${ACCOUNT}`
    );
    expect(config.friendbotAccountUrl("a&b=c")).toBe(
      "https://friendbot.stellar.org/?addr=a%26b%3Dc"
    );
  });

  it("normalises the env value the same way validateEnv does", async () => {
    expect((await loadConfig("  MAINNET ")).stellarConfig.name).toBe("mainnet");
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["unknown", "futurenet"],
  ])("refuses to load with an %s network", async (_label, value) => {
    // Matched by name: resetModules loads a fresh copy of lib/env, so the
    // thrown class is not the one imported at the top of this file.
    await expect(loadConfig(value)).rejects.toMatchObject({
      name: "EnvValidationError",
      message: expect.stringMatching(/NEXT_PUBLIC_STELLAR_NETWORK/),
    });
  });
});

describe("network rows cannot mix networks", () => {
  it.each(SUPPORTED_NETWORKS)(
    "every %s field points at the same network",
    async (network) => {
      const { stellarConfig } = await loadConfig(network);
      const isTestnet = network === "testnet";

      expect(stellarConfig.name).toBe(network);
      expect(stellarConfig.networkPassphrase).toBe(
        isTestnet ? Networks.TESTNET : Networks.PUBLIC
      );
      expect(new URL(stellarConfig.explorerBaseUrl).pathname).toBe(
        `/explorer/${EXPLORER_SEGMENT[network]}`
      );
      for (const url of [stellarConfig.horizonUrl, stellarConfig.rpcUrl]) {
        expect(new URL(url).hostname.includes("testnet")).toBe(isTestnet);
      }
      expect(stellarConfig.friendbotUrl !== null).toBe(isTestnet);
    }
  );

  it("the two rows share no endpoint, passphrase, or explorer", async () => {
    const testnet = (await loadConfig("testnet")).stellarConfig;
    const mainnet = (await loadConfig("mainnet")).stellarConfig;

    for (const field of [
      "horizonUrl",
      "rpcUrl",
      "networkPassphrase",
      "explorerBaseUrl",
    ] as const) {
      expect(testnet[field]).not.toBe(mainnet[field]);
    }
  });

  it.each(SUPPORTED_NETWORKS)(
    "explorer links follow the active %s row",
    async (network) => {
      const config = await loadConfig(network);
      const base = EXPECTED[network].explorerBaseUrl;

      expect(config.explorerTxUrl(TX_HASH)).toBe(`${base}/tx/${TX_HASH}`);
      expect(config.explorerAccountUrl(ACCOUNT)).toBe(`${base}/account/${ACCOUNT}`);
      // The named-network builder agrees with the active row.
      expect(config.explorerTxUrlForNetwork(network, TX_HASH)).toBe(
        config.explorerTxUrl(TX_HASH)
      );
    }
  );
});

describe("explorer URL builders", () => {
  it.each(SUPPORTED_NETWORKS)(
    "%s links parse as URLs with no doubled or trailing slash",
    async (network) => {
      const config = await loadConfig(network);

      for (const link of [
        config.explorerTxUrl(TX_HASH),
        config.explorerAccountUrl(ACCOUNT),
      ]) {
        const url = new URL(link);
        expect(url.origin).toBe("https://stellar.expert");
        expect(url.pathname).not.toMatch(/\/\/|\/$/);
        expect(url.search).toBe("");
        expect(url.hash).toBe("");
      }
      expect(config.stellarConfig.explorerBaseUrl.endsWith("/")).toBe(false);
    }
  );

  it("valid hashes and addresses contain no URL-reserved characters", async () => {
    // Hex hashes and base32 StrKeys are URL-safe, so passing them through
    // unencoded keeps them in the path segment they were given.
    const config = await loadConfig("testnet");

    expect(encodeURIComponent(TX_HASH)).toBe(TX_HASH);
    expect(encodeURIComponent(ACCOUNT)).toBe(ACCOUNT);
    expect(new URL(config.explorerTxUrl(TX_HASH)).pathname.split("/").at(-1)).toBe(
      TX_HASH
    );
    expect(new URL(config.explorerAccountUrl(ACCOUNT)).pathname.split("/").at(-1)).toBe(
      ACCOUNT
    );
  });

  it("explorerTxUrlForNetwork maps both networks by name", async () => {
    const config = await loadConfig("testnet");

    expect(config.explorerTxUrlForNetwork("testnet", TX_HASH)).toBe(
      `https://stellar.expert/explorer/testnet/tx/${TX_HASH}`
    );
    expect(config.explorerTxUrlForNetwork("mainnet", TX_HASH)).toBe(
      `https://stellar.expert/explorer/public/tx/${TX_HASH}`
    );
  });

  it.each(["public", "futurenet", "TESTNET", "Mainnet", ""])(
    "explorerTxUrlForNetwork returns null for unknown network %j",
    async (network) => {
      const config = await loadConfig("testnet");

      expect(config.explorerTxUrlForNetwork(network, TX_HASH)).toBeNull();
    }
  );

  // Found while writing these tests, reported in the PR, not fixed here
  // (config.ts changes need maintainer agreement per #149):
  // - explorerTxUrlForNetwork("constructor" | "toString" | "__proto__", h)
  //   returns "undefined/tx/<h>" instead of null, because NETWORKS is a
  //   plain object and the lookup reaches Object.prototype.
  // - explorerTxUrl / explorerAccountUrl do not encode their input, so a
  //   value with "/", "?" or "#" would leave its path segment.
  it.todo("explorerTxUrlForNetwork returns null for Object.prototype keys");
  it.todo("explorer builders percent-encode URL-reserved characters");
});

describe("no secrets in config", () => {
  it.each(SUPPORTED_NETWORKS)("%s row holds no secret-shaped value", async (network) => {
    const { stellarConfig } = await loadConfig(network);

    for (const [field, value] of Object.entries(stellarConfig)) {
      expect(field).not.toMatch(/secret|seed|private|token|api_?key/i);
      if (typeof value !== "string") continue;
      expect(StrKey.isValidEd25519SecretSeed(value)).toBe(false);
      expect(value).not.toMatch(/S[A-Z2-7]{55}/);
      // No credentials embedded in any URL.
      if (value.startsWith("http")) {
        const url = new URL(value);
        expect(url.username).toBe("");
        expect(url.password).toBe("");
        expect(url.search).toBe("");
      }
    }
  });
});
