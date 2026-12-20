// free signals: https://194-242-56-10.sslip.io/m/gh
import { beforeEach, describe, expect, it } from "vitest";
import { StrKey } from "@stellar/stellar-sdk";

import {
  assetMetadataKey,
  clearAssetMetadataCache,
  getAssetMetadata,
  loadAssetMetadata,
  MAX_STELLAR_TOML_BYTES,
  normalizeHomeDomain,
  parseStellarTomlMetadata,
  registrableDomain,
  validateMetadataImageUrl,
  type AssetMetadataOptions,
} from "../lib/stellar/asset-metadata";

// Real, checksum-valid strkeys.
const ISSUER = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(7));
const OTHER_ISSUER = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(9));
const DOMAIN = "issuer.example.com";
const TOML_URL = `https://${DOMAIN}/.well-known/stellar.toml`;

function tomlWith(currencyLines: string, extra = ""): string {
  return `
VERSION = "2.0.0"
ACCOUNTS = ["${ISSUER}"]

[DOCUMENTATION]
ORG_NAME = "Example Issuer Ltd"
ORG_DESCRIPTION = "Issues example assets."
ORG_URL = "https://issuer.example.com"

[[CURRENCIES]]
${currencyLines}
${extra}
`;
}

const GOOD_CURRENCY = `
code = "USDC"
issuer = "${ISSUER}"
name = "Example Dollar"
desc = "A dollar-denominated example asset."
image = "https://cdn.issuer.example.com/usdc.png"
display_decimals = 7
is_asset_anchored = true
collateral_addresses = ["${ISSUER}"]
`;

interface FakeInit {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
  type?: string;
  /** Stream the body in chunks of this many bytes instead of text(). */
  chunkBytes?: number;
}

function fakeResponse(url: string, init: FakeInit): Response {
  const status = init.status ?? 200;
  const headers = init.headers ?? {};
  const bodyText = init.body ?? "";
  let body: unknown = null;
  if (init.chunkBytes) {
    const bytes = new TextEncoder().encode(bodyText);
    let offset = 0;
    let cancelled = false;
    body = {
      getReader: () => ({
        read: async () => {
          if (cancelled || offset >= bytes.length) {
            return { done: true, value: undefined };
          }
          const chunk = bytes.slice(offset, offset + init.chunkBytes!);
          offset += chunk.length;
          return { done: false, value: chunk };
        },
        cancel: async () => {
          cancelled = true;
        },
      }),
      cancel: async () => {
        cancelled = true;
      },
    };
  }
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    type: init.type ?? "basic",
    headers: {
      get: (name: string) => headers[name.toLowerCase()] ?? null,
    },
    body,
    text: async () => bodyText,
  } as unknown as Response;
}

type Route = (url: string, init?: RequestInit) => FakeInit | Error;

/** Mock fetch recording every call (url + init). */
function mockFetch(route: Route) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const result = route(url, init);
    if (result instanceof Error) throw result;
    return fakeResponse(url, result);
  }) as typeof fetch;
  return { fetchFn, calls };
}

function optionsWith(
  route: Route,
  overrides: AssetMetadataOptions = {}
): { options: AssetMetadataOptions; calls: { url: string; init?: RequestInit }[] } {
  const { fetchFn, calls } = mockFetch(route);
  return {
    calls,
    options: {
      fetchFn,
      loadIssuerAccount: async () => ({ home_domain: DOMAIN }),
      ...overrides,
    },
  };
}

beforeEach(() => {
  clearAssetMetadataCache();
});

describe("normalizeHomeDomain", () => {
  it("canonicalises case and a trailing dot", () => {
    expect(normalizeHomeDomain("Issuer.Example.COM.")).toBe(DOMAIN);
    expect(normalizeHomeDomain("xn--nxasmq6b.example")).toBe("xn--nxasmq6b.example");
  });

  it("rejects spoiled, homograph, IP, localhost, port and path domains", () => {
    for (const bad of [
      "",
      "example",
      "exam\u202eple.com",
      "exam ple.com",
      "exämple.com",
      "127.0.0.1",
      "localhost",
      "foo.localhost",
      "example.com:8443",
      "example.com/path",
      "user@example.com",
      "-example.com",
      "example-.com",
      "example.c",
      "under_score.example.com",
      null,
      undefined,
      42,
    ]) {
      expect(normalizeHomeDomain(bad)).toBeNull();
    }
  });
});

describe("registrableDomain / image policy", () => {
  it("handles plain, multi-part and private suffixes", () => {
    expect(registrableDomain("cdn.issuer.example.com")).toBe("example.com");
    expect(registrableDomain("cdn.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("co.uk")).toBeNull();
    expect(registrableDomain("alice.github.io")).toBe("alice.github.io");
    expect(registrableDomain("bob.github.io")).toBe("bob.github.io");
    expect(registrableDomain("github.io")).toBeNull();
  });

  it("accepts same-registrable-domain HTTPS images only", () => {
    expect(validateMetadataImageUrl("https://cdn.issuer.example.com/a.png", DOMAIN)).toBe(
      "https://cdn.issuer.example.com/a.png"
    );
    expect(validateMetadataImageUrl("https://example.com/a.png", DOMAIN)).toBe(
      "https://example.com/a.png"
    );
    expect(
      validateMetadataImageUrl("https://assets.example.co.uk/a.png", "example.co.uk")
    ).toBe("https://assets.example.co.uk/a.png");
  });

  it("drops http, cross-domain, lookalike, credentialed and IP images", () => {
    for (const bad of [
      "http://cdn.issuer.example.com/a.png",
      "https://evil.example.net/a.png",
      "https://issuer.example.com.evil.net/a.png",
      "https://evilexample.com/a.png",
      "https://user:pass@cdn.issuer.example.com/a.png",
      "https://127.0.0.1/a.png",
      "https://cdn.issuer.example.com:8443/a.png",
      "data:image/png;base64,AAAA",
      "//cdn.issuer.example.com/a.png",
      `https://cdn.issuer.example.com/${"a".repeat(2100)}.png`,
    ]) {
      expect(validateMetadataImageUrl(bad, DOMAIN)).toBeUndefined();
    }
    // A different tenant of a private suffix is a different registrant.
    expect(
      validateMetadataImageUrl("https://bob.github.io/a.png", "alice.github.io")
    ).toBeUndefined();
    expect(
      validateMetadataImageUrl("https://evil.co.uk/a.png", "example.co.uk")
    ).toBeUndefined();
  });
});

describe("parseStellarTomlMetadata", () => {
  it("reads currencies and documentation, ignoring unknown keys/sections", () => {
    const doc = parseStellarTomlMetadata(
      tomlWith(
        GOOD_CURRENCY,
        `
[[PRINCIPALS]]
name = "A Person"
email = "a@example.com"

[UNKNOWN_SECTION]
whatever = [1, 2.5, true, 2026-12-18T00:00:00Z]
nested = { a = "b", c = [1, 2] }
`
      ),
      DOMAIN
    );
    expect(doc.organizationName).toBe("Example Issuer Ltd");
    expect(doc.organizationDescription).toBe("Issues example assets.");
    expect(doc.currencies).toHaveLength(1);
    expect(doc.currencies[0]).toMatchObject({
      code: "USDC",
      issuer: ISSUER,
      name: "Example Dollar",
      description: "A dollar-denominated example asset.",
      imageUrl: "https://cdn.issuer.example.com/usdc.png",
    });
  });

  it("supports literal and multiline strings", () => {
    const doc = parseStellarTomlMetadata(
      tomlWith(`
code = 'USDC'
issuer = "${ISSUER}"
desc = """
First line.
Second line."""
`),
      DOMAIN
    );
    expect(doc.currencies[0].description).toBe("First line. Second line.");
  });

  it("keeps script strings as plain capped text, drops bidi fields", () => {
    const doc = parseStellarTomlMetadata(
      tomlWith(`
code = "USDC"
issuer = "${ISSUER}"
name = "<script>alert(1)</script>"
desc = "safe\u202eevil"
`),
      DOMAIN
    );
    expect(doc.currencies[0].name).toBe("<script>alert(1)</script>");
    expect(doc.currencies[0].description).toBeUndefined();
  });

  it("caps huge text fields", () => {
    const doc = parseStellarTomlMetadata(
      tomlWith(`
code = "USDC"
issuer = "${ISSUER}"
name = "${"N".repeat(5000)}"
desc = "${"D".repeat(5000)}"
`),
      DOMAIN
    );
    expect([...(doc.currencies[0].name ?? "")].length).toBeLessThanOrEqual(80);
    expect([...(doc.currencies[0].description ?? "")].length).toBeLessThanOrEqual(500);
    expect(doc.currencies[0].name?.endsWith("…")).toBe(true);
  });

  it("drops an http image but keeps the text", () => {
    const doc = parseStellarTomlMetadata(
      tomlWith(`
code = "USDC"
issuer = "${ISSUER}"
name = "Example Dollar"
image = "http://cdn.issuer.example.com/usdc.png"
`),
      DOMAIN
    );
    expect(doc.currencies[0].name).toBe("Example Dollar");
    expect(doc.currencies[0].imageUrl).toBeUndefined();
  });

  it("rejects malformed documents", () => {
    const malformed = [
      // Unterminated string
      tomlWith(`code = "USDC\nissuer = "${ISSUER}"`),
      // Wrong-typed relevant field
      tomlWith(`code = "USDC"\nissuer = "${ISSUER}"\nname = 42`),
      // Duplicate relevant key
      tomlWith(`code = "USDC"\ncode = "USDC"\nissuer = "${ISSUER}"`),
      // Garbage value
      tomlWith(`code = <script>\nissuer = "${ISSUER}"`),
      // Malformed section header
      `[DOCUMENTATION\nORG_NAME = "x"`,
      // Duplicate documentation
      `[DOCUMENTATION]\nORG_NAME = "a"\n[DOCUMENTATION]\nORG_NAME = "b"`,
      // Single-bracket currencies
      `[CURRENCIES]\ncode = "USDC"`,
      // Unterminated array in an unknown key
      `ACCOUNTS = ["${ISSUER}"\n`,
      // Trailing junk after a value
      tomlWith(`code = "USDC" junk\nissuer = "${ISSUER}"`),
      // Bare garbage line
      `this is not toml`,
    ];
    for (const text of malformed) {
      expect(() => parseStellarTomlMetadata(text, DOMAIN)).toThrowError();
    }
  });
});

describe("getAssetMetadata", () => {
  it("fetches the home domain TOML and returns exact-match metadata", async () => {
    const { options, calls } = optionsWith(() => ({ body: tomlWith(GOOD_CURRENCY) }));
    const metadata = await getAssetMetadata("USDC", ISSUER, options);
    expect(metadata).toMatchObject({
      code: "USDC",
      issuer: ISSUER,
      homeDomain: DOMAIN,
      name: "Example Dollar",
      organizationName: "Example Issuer Ltd",
      stale: false,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(TOML_URL);
    expect(calls[0].init?.redirect).toBe("manual");
    expect(calls[0].init?.credentials).toBe("omit");
    expect(calls[0].init?.referrerPolicy).toBe("no-referrer");
  });

  it("never applies same-code metadata from a different issuer", async () => {
    const body = tomlWith(`
code = "USDC"
issuer = "${OTHER_ISSUER}"
name = "Copycat Dollar"
`);
    const { options } = optionsWith(() => ({ body }));
    expect(await getAssetMetadata("USDC", ISSUER, options)).toBeNull();
  });

  it("applies nothing when exact code+issuer entries are duplicated", async () => {
    const body = tomlWith(
      GOOD_CURRENCY,
      `
[[CURRENCIES]]
code = "USDC"
issuer = "${ISSUER}"
name = "Second Entry"
`
    );
    const { options } = optionsWith(() => ({ body }));
    expect(await getAssetMetadata("USDC", ISSUER, options)).toBeNull();
  });

  it("degrades to null with no home domain and fetches nothing", async () => {
    const { options, calls } = optionsWith(() => ({ body: tomlWith(GOOD_CURRENCY) }), {
      loadIssuerAccount: async () => ({ home_domain: null }),
    });
    expect(await getAssetMetadata("USDC", ISSUER, options)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("degrades to null on invalid domain, HTTP error, malformed and network failure", async () => {
    const invalid = optionsWith(() => ({ body: tomlWith(GOOD_CURRENCY) }), {
      loadIssuerAccount: async () => ({ home_domain: "not a domain" }),
    });
    expect(await getAssetMetadata("USDC", ISSUER, invalid.options)).toBeNull();
    expect(invalid.calls).toHaveLength(0);

    for (const route of [
      () => ({ status: 404, body: "nope" }),
      () => ({ status: 500, body: "nope" }),
      () => ({ body: "[[CURRENCIES]]\ncode = <script>" }),
      () => new Error("network down"),
    ] as Route[]) {
      clearAssetMetadataCache();
      const { options } = optionsWith(route);
      expect(await getAssetMetadata("USDC", ISSUER, options)).toBeNull();
    }
  });

  it("rejects redirects to http or another host, follows same-host https", async () => {
    for (const location of [
      "http://issuer.example.com/.well-known/stellar.toml",
      "https://evil.example.net/.well-known/stellar.toml",
      "https://sub.issuer.example.com/.well-known/stellar.toml",
    ]) {
      clearAssetMetadataCache();
      const { options, calls } = optionsWith((url) =>
        url === TOML_URL
          ? { status: 302, headers: { location } }
          : { body: tomlWith(GOOD_CURRENCY) }
      );
      expect(await getAssetMetadata("USDC", ISSUER, options)).toBeNull();
      // The redirect target is never fetched.
      expect(calls.map((c) => c.url)).toEqual([TOML_URL]);
    }

    const { options, calls } = optionsWith((url) =>
      url === TOML_URL
        ? { status: 301, headers: { location: "/.well-known/stellar.toml?v=2" } }
        : { body: tomlWith(GOOD_CURRENCY) }
    );
    const metadata = await getAssetMetadata("USDC", ISSUER, options);
    expect(metadata?.name).toBe("Example Dollar");
    expect(calls.map((c) => c.url)).toEqual([TOML_URL, `${TOML_URL}?v=2`]);
  });

  it("rejects opaque redirects", async () => {
    const { options } = optionsWith(() => ({ status: 0, type: "opaqueredirect" }));
    expect(await getAssetMetadata("USDC", ISSUER, options)).toBeNull();
  });

  it("rejects oversized bodies by content-length and while streaming", async () => {
    const declared = optionsWith(() => ({
      body: tomlWith(GOOD_CURRENCY),
      headers: { "content-length": String(MAX_STELLAR_TOML_BYTES + 1) },
    }));
    expect(await getAssetMetadata("USDC", ISSUER, declared.options)).toBeNull();

    const huge = `#${"x".repeat(MAX_STELLAR_TOML_BYTES)}\n${tomlWith(GOOD_CURRENCY)}`;
    const streamed = optionsWith(() => ({ body: huge, chunkBytes: 8192 }));
    expect(await getAssetMetadata("USDC", ISSUER, streamed.options)).toBeNull();
  });

  it("times out a hanging fetch and degrades to null", async () => {
    const fetchFn = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as typeof fetch;
    const metadata = await getAssetMetadata("USDC", ISSUER, {
      fetchFn,
      timeoutMs: 10,
      loadIssuerAccount: async () => ({ home_domain: DOMAIN }),
    });
    expect(metadata).toBeNull();
  });

  it("rejects invalid code/issuer without any fetch", async () => {
    const { options, calls } = optionsWith(() => ({ body: tomlWith(GOOD_CURRENCY) }));
    expect(await getAssetMetadata("US DC", ISSUER, options)).toBeNull();
    expect(await getAssetMetadata("USDC", "not-an-issuer", options)).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe("cache, TTL, stale-on-error, domain change", () => {
  it("serves fresh cache within TTL, refetches after expiry", async () => {
    let nowMs = 1_000_000;
    const { options, calls } = optionsWith(() => ({ body: tomlWith(GOOD_CURRENCY) }), {
      now: () => nowMs,
      ttlMs: 60_000,
    });
    const first = await getAssetMetadata("USDC", ISSUER, options);
    nowMs += 30_000;
    const second = await getAssetMetadata("USDC", ISSUER, options);
    expect(calls).toHaveLength(1);
    expect(second?.fetchedAt).toBe(first?.fetchedAt);
    expect(second?.stale).toBe(false);

    nowMs += 31_000; // past expiry
    const third = await getAssetMetadata("USDC", ISSUER, options);
    expect(calls).toHaveLength(2);
    expect(third?.fetchedAt).toBe(nowMs);
    expect(third?.stale).toBe(false);
  });

  it("returns labelled stale metadata when a refresh fails", async () => {
    let nowMs = 1_000_000;
    let fail = false;
    const { options } = optionsWith(
      () => (fail ? new Error("down") : { body: tomlWith(GOOD_CURRENCY) }),
      { now: () => nowMs, ttlMs: 60_000 }
    );
    await getAssetMetadata("USDC", ISSUER, options);
    nowMs += 61_000;
    fail = true;
    const stale = await getAssetMetadata("USDC", ISSUER, options);
    expect(stale?.name).toBe("Example Dollar");
    expect(stale?.stale).toBe(true);
    expect(stale?.expiresAt).toBeLessThan(nowMs);
  });

  it("serves stale when the issuer account read fails, null with no cache", async () => {
    let accountDown = false;
    const { options } = optionsWith(() => ({ body: tomlWith(GOOD_CURRENCY) }), {
      loadIssuerAccount: async () => {
        if (accountDown) throw new Error("horizon down");
        return { home_domain: DOMAIN };
      },
    });
    accountDown = true;
    expect(await getAssetMetadata("USDC", ISSUER, options)).toBeNull();

    accountDown = false;
    await getAssetMetadata("USDC", ISSUER, options);
    accountDown = true;
    const stale = await getAssetMetadata("USDC", ISSUER, options);
    expect(stale?.stale).toBe(true);
    expect(stale?.name).toBe("Example Dollar");
  });

  it("domain change invalidates the old document and refetches", async () => {
    let domain = DOMAIN;
    const { options, calls } = optionsWith(
      (url) => ({
        body: tomlWith(
          GOOD_CURRENCY.replace(
            "Example Dollar",
            url.includes("new.example.org") ? "New Domain Dollar" : "Example Dollar"
          )
        ),
      }),
      { loadIssuerAccount: async () => ({ home_domain: domain }) }
    );
    const first = await getAssetMetadata("USDC", ISSUER, options);
    expect(first?.homeDomain).toBe(DOMAIN);

    domain = "new.example.org";
    const second = await getAssetMetadata("USDC", ISSUER, options);
    expect(second?.homeDomain).toBe("new.example.org");
    expect(second?.name).toBe("New Domain Dollar");
    expect(calls.map((c) => c.url)).toEqual([
      TOML_URL,
      "https://new.example.org/.well-known/stellar.toml",
    ]);
  });

  it("does not serve the old domain's cache when the new domain fails", async () => {
    let domain = DOMAIN;
    const { options } = optionsWith(
      (url) =>
        url.includes("new.example.org")
          ? new Error("down")
          : { body: tomlWith(GOOD_CURRENCY) },
      { loadIssuerAccount: async () => ({ home_domain: domain }) }
    );
    await getAssetMetadata("USDC", ISSUER, options);
    domain = "new.example.org";
    expect(await getAssetMetadata("USDC", ISSUER, options)).toBeNull();
  });

  it("removing the home domain clears cached metadata", async () => {
    let domain: string | null = DOMAIN;
    const { options } = optionsWith(() => ({ body: tomlWith(GOOD_CURRENCY) }), {
      loadIssuerAccount: async () => ({ home_domain: domain }),
    });
    await getAssetMetadata("USDC", ISSUER, options);
    domain = null;
    expect(await getAssetMetadata("USDC", ISSUER, options)).toBeNull();
  });
});

describe("loadAssetMetadata", () => {
  it("deduplicates issuers and keys results by code+issuer", async () => {
    const body = tomlWith(
      GOOD_CURRENCY,
      `
[[CURRENCIES]]
code = "EURC"
issuer = "${ISSUER}"
name = "Example Euro"
`
    );
    let accountReads = 0;
    const { options, calls } = optionsWith(() => ({ body }), {
      loadIssuerAccount: async () => {
        accountReads += 1;
        return { home_domain: DOMAIN };
      },
    });
    const result = await loadAssetMetadata(
      [
        { code: "USDC", issuer: ISSUER },
        { code: "EURC", issuer: ISSUER },
        { code: "USDC", issuer: ISSUER },
        { code: "native", issuer: ISSUER },
      ],
      options
    );
    expect(accountReads).toBe(1);
    expect(calls).toHaveLength(1);
    expect(result.get(assetMetadataKey("USDC", ISSUER))?.name).toBe("Example Dollar");
    expect(result.get(assetMetadataKey("EURC", ISSUER))?.name).toBe("Example Euro");
  });

  it("one issuer failing does not block another", async () => {
    const { options } = optionsWith(
      (url) =>
        url.includes("other.example.org")
          ? new Error("down")
          : { body: tomlWith(GOOD_CURRENCY) },
      {
        loadIssuerAccount: async (issuer) => ({
          home_domain: issuer === ISSUER ? DOMAIN : "other.example.org",
        }),
      }
    );
    const result = await loadAssetMetadata(
      [
        { code: "USDC", issuer: ISSUER },
        { code: "USDC", issuer: OTHER_ISSUER },
      ],
      options
    );
    expect(result.size).toBe(1);
    expect(result.get(assetMetadataKey("USDC", ISSUER))?.name).toBe("Example Dollar");
  });
});
