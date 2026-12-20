// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
import { describe, expect, it } from "vitest";

import {
  createDappPermissionStore,
  createDevFixtureGrants,
  DAPP_PERMISSIONS_STORAGE_KEY,
  isPunycodeOrigin,
  MAX_GRANT_TTL_MS,
  MIN_GRANT_TTL_MS,
  normalizeOrigin,
  SCOPE_DESCRIPTIONS,
  type DappPermissionStorage,
} from "../lib/dapp/permissions";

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

const ACCOUNT_A = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const ACCOUNT_B = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const SECRET_LIKE = "SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

describe("lib/dapp/permissions — origin canonicalization", () => {
  it("normalizes default ports, preserves non-default ports, and strips paths/queries", () => {
    expect(normalizeOrigin("https://Example.COM:443/path?x=1#hash")).toBe(
      "https://example.com"
    );
    expect(normalizeOrigin("https://example.com:8443/app")).toBe(
      "https://example.com:8443"
    );
    expect(normalizeOrigin("http://localhost:3000/")).toBe("http://localhost:3000");
    expect(normalizeOrigin("http://localhost:80/")).toBe("http://localhost");
    expect(normalizeOrigin("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
  });

  it("rejects trailing-dot hostnames, non-localhost HTTP, credentials, and opaque schemes", () => {
    expect(normalizeOrigin("https://example.com.")).toBeNull();
    expect(normalizeOrigin("https://sub.example.com.:443")).toBeNull();
    expect(normalizeOrigin("http://example.com")).toBeNull();
    expect(normalizeOrigin("https://user:pass@example.com")).toBeNull();
    expect(normalizeOrigin("javascript:alert(1)")).toBeNull();
    expect(normalizeOrigin("data:text/html,hi")).toBeNull();
    expect(normalizeOrigin("file:///etc/passwd")).toBeNull();
    expect(normalizeOrigin("")).toBeNull();
  });

  it("canonicalizes Unicode IDNs to punycode and flags punycode origins", () => {
    const normalized = normalizeOrigin("https://münchen.example");
    expect(normalized).toBe("https://xn--mnchen-3ya.example");
    expect(isPunycodeOrigin(normalized!)).toBe(true);
    expect(isPunycodeOrigin("https://example.com")).toBe(false);
  });
});

describe("lib/dapp/permissions — grant store lifecycle & binding", () => {
  it("grants, checks, lists, and immediately revokes permissions", () => {
    let clock = 1_700_000_000_000;
    const storage = new MemoryStorage();
    const store = createDappPermissionStore(storage, { now: () => clock });

    const grant = store.grant({
      origin: "https://dex.example.org:443/swap",
      account: ACCOUNT_A,
      network: "testnet",
      scopes: ["view_address", "request_signature"],
      ttlMs: 60 * 60 * 1000,
    });

    expect(grant.origin).toBe("https://dex.example.org");
    expect(
      store.check({
        origin: "https://dex.example.org",
        account: ACCOUNT_A,
        network: "testnet",
        scope: "view_address",
      })
    ).toBe(true);
    expect(
      store.check({
        origin: "https://dex.example.org",
        account: ACCOUNT_A,
        network: "testnet",
        scope: "request_sep7",
      })
    ).toBe(false);

    // Revoke takes effect immediately
    expect(
      store.revoke({
        origin: "https://dex.example.org",
        account: ACCOUNT_A,
        network: "testnet",
      })
    ).toBe(true);
    expect(
      store.check({
        origin: "https://dex.example.org",
        account: ACCOUNT_A,
        network: "testnet",
        scope: "view_address",
      })
    ).toBe(false);
    expect(store.list({ account: ACCOUNT_A, network: "testnet" })).toEqual([]);
    void clock;
  });

  it("enforces exact origin (no subdomain inheritance, no port confusion), account, and network binding", () => {
    const storage = new MemoryStorage();
    const store = createDappPermissionStore(storage, {
      now: () => 1_700_000_000_000,
    });

    store.grant({
      origin: "https://example.org",
      account: ACCOUNT_A,
      network: "testnet",
      scopes: ["view_address"],
    });

    // Subdomain must NEVER inherit parent origin grant
    expect(
      store.check({
        origin: "https://app.example.org",
        account: ACCOUNT_A,
        network: "testnet",
        scope: "view_address",
      })
    ).toBe(false);

    // Non-default port must NEVER match default port
    expect(
      store.check({
        origin: "https://example.org:8443",
        account: ACCOUNT_A,
        network: "testnet",
        scope: "view_address",
      })
    ).toBe(false);

    // Wrong account must NEVER authorize
    expect(
      store.check({
        origin: "https://example.org",
        account: ACCOUNT_B,
        network: "testnet",
        scope: "view_address",
      })
    ).toBe(false);

    // Wrong network must NEVER authorize
    expect(
      store.check({
        origin: "https://example.org",
        account: ACCOUNT_A,
        network: "mainnet",
        scope: "view_address",
      })
    ).toBe(false);
  });

  it("expires grants on schedule and prevents clock rollback from resurrecting expired grants", () => {
    let clock = 1_700_000_000_000;
    const storage = new MemoryStorage();
    const store = createDappPermissionStore(storage, { now: () => clock });

    store.grant({
      origin: "https://dex.example.org",
      account: ACCOUNT_A,
      network: "testnet",
      scopes: ["view_address"],
      ttlMs: MIN_GRANT_TTL_MS,
    });

    // Advance past expiry
    clock += MIN_GRANT_TTL_MS + 1;
    expect(
      store.check({
        origin: "https://dex.example.org",
        account: ACCOUNT_A,
        network: "testnet",
        scope: "view_address",
      })
    ).toBe(false);

    // Roll clock backwards before expiry -> grant must stay dead
    clock = 1_700_000_000_000 + 1_000;
    expect(
      store.check({
        origin: "https://dex.example.org",
        account: ACCOUNT_A,
        network: "testnet",
        scope: "view_address",
      })
    ).toBe(false);
    expect(store.list()).toEqual([]);
  });

  it("clamps TTL to [MIN_GRANT_TTL_MS, MAX_GRANT_TTL_MS] and rejects secret-key accounts", () => {
    const now = 1_700_000_000_000;
    const storage = new MemoryStorage();
    const store = createDappPermissionStore(storage, { now: () => now });

    const tooLong = store.grant({
      origin: "https://dex.example.org",
      account: ACCOUNT_A,
      network: "testnet",
      scopes: ["view_address"],
      ttlMs: MAX_GRANT_TTL_MS * 10,
    });
    expect(tooLong.expiresAt - tooLong.grantedAt).toBe(MAX_GRANT_TTL_MS);

    expect(() =>
      store.grant({
        origin: "https://dex.example.org",
        account: SECRET_LIKE,
        network: "testnet",
        scopes: ["view_address"],
      })
    ).toThrow(/Invalid public account/);

    const raw = storage.getItem(DAPP_PERMISSIONS_STORAGE_KEY) ?? "";
    expect(raw).not.toContain(SECRET_LIKE);
  });

  it("fails closed to zero grants on storage corruption or tampered shapes", () => {
    const storage = new MemoryStorage();
    const store = createDappPermissionStore(storage, {
      now: () => 1_700_000_000_000,
    });

    const corruptPayloads = [
      "{not-json",
      "[]",
      JSON.stringify({ version: 999, highWaterNow: 0, grants: [] }),
      JSON.stringify({
        version: 1,
        highWaterNow: 1_700_000_000_000,
        grants: [
          {
            origin: "https://example.org",
            account: ACCOUNT_A,
            network: "testnet",
            scopes: ["view_address"],
            grantedAt: 1_700_000_000_000,
            // Exceeds MAX_GRANT_TTL_MS (tampered permanent grant)
            expiresAt: 1_700_000_000_000 + MAX_GRANT_TTL_MS * 100,
          },
        ],
      }),
    ];

    for (const payload of corruptPayloads) {
      storage.setItem(DAPP_PERMISSIONS_STORAGE_KEY, payload);
      expect(store.list()).toEqual([]);
      expect(
        store.check({
          origin: "https://example.org",
          account: ACCOUNT_A,
          network: "testnet",
          scope: "view_address",
        })
      ).toBe(false);
    }
  });

  it("provides non-overpromising plain-language copy for every scope and dev fixtures", () => {
    expect(SCOPE_DESCRIPTIONS.view_address.summary.toLowerCase()).toContain("cannot");
    expect(SCOPE_DESCRIPTIONS.request_signature.summary.toLowerCase()).toContain(
      "explicit approval"
    );
    expect(SCOPE_DESCRIPTIONS.request_sep7.summary.toLowerCase()).toContain(
      "never submits automatically"
    );

    const fixtures = createDevFixtureGrants(ACCOUNT_A, "testnet");
    expect(fixtures.length).toBeGreaterThan(0);
    expect(
      fixtures.every((f) => f.account === ACCOUNT_A && f.network === "testnet")
    ).toBe(true);
  });
});
