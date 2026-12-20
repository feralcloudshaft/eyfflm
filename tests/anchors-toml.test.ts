// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
import { Keypair, Networks } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import {
  ANCHOR_TOML_ALLOWLIST,
  MAX_ANCHOR_TOML_BYTES,
  fetchAnchorToml,
  findAllowlistedAnchor,
  normalizeAnchorHomeDomain,
  parseAnchorToml,
  type AnchorTomlAllowlistEntry,
  type AnchorTomlError,
  type AnchorTomlResult,
} from "../lib/anchors/toml";

/**
 * SEP-1 stellar.toml discovery tests (issue #54). Fixture-driven with a
 * mocked fetch — no live anchor calls, and every host is an
 * example.invalid-style name so no real partner is named.
 */

const HOME = "anchor.example.invalid";
const ORIGIN = `https://${HOME}`;
const ALLOWLIST: AnchorTomlAllowlistEntry[] = [{ homeDomain: HOME }];

const signingKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 11)).publicKey();
const issuerKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 12)).publicKey();
const otherIssuerKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 13)).publicKey();

const VALID = `
NETWORK_PASSPHRASE = "${Networks.TESTNET}"
TRANSFER_SERVER = "https://${HOME}/sep6"
TRANSFER_SERVER_SEP0024 = "https://${HOME}/sep24"
WEB_AUTH_ENDPOINT = "https://${HOME}/auth"
ANCHOR_QUOTE_SERVER = "https://${HOME}/sep38"
SIGNING_KEY = "${signingKey}"

[[CURRENCIES]]
code = "USD"
issuer = "${issuerKey}"
status = "live"
is_asset_anchored = true
anchor_asset_type = "fiat"

[[CURRENCIES]]
code = "XLM"
status = "live"
is_asset_anchored = false
`;

function parse(text: string, passphrase: string = Networks.TESTNET) {
  return parseAnchorToml(text, { origin: ORIGIN, networkPassphrase: passphrase });
}

function expectError(
  result: AnchorTomlResult,
  kind: AnchorTomlError["kind"],
  code: AnchorTomlError["code"]
): AnchorTomlError {
  if (result.ok) throw new Error(`expected ${kind}/${code}, got a valid toml`);
  expect(result.error.kind).toBe(kind);
  expect(result.error.code).toBe(code);
  expect(result.error.message.length).toBeGreaterThan(0);
  return result.error;
}

function expectOk(result: AnchorTomlResult) {
  if (!result.ok) {
    throw new Error(`expected ok, got ${result.error.kind}/${result.error.code}`);
  }
  return result.toml;
}

describe("parseAnchorToml: valid documents", () => {
  it("parses every SEP-1 field into a typed, frozen model", () => {
    const toml = expectOk(parse(VALID));
    expect(toml).toEqual({
      homeDomain: HOME,
      origin: ORIGIN,
      networkPassphrase: Networks.TESTNET,
      transferServer: `https://${HOME}/sep6`,
      transferServerSep24: `https://${HOME}/sep24`,
      webAuthEndpoint: `https://${HOME}/auth`,
      anchorQuoteServer: `https://${HOME}/sep38`,
      signingKey,
      currencies: [
        {
          code: "USD",
          issuer: issuerKey,
          status: "live",
          isAssetAnchored: true,
          anchorAssetType: "fiat",
        },
        { code: "XLM", status: "live", isAssetAnchored: false },
      ],
      warnings: [],
    });
    expect(Object.isFrozen(toml)).toBe(true);
    expect(Object.isFrozen(toml.currencies)).toBe(true);
  });

  it("accepts a minimal document: one endpoint, native XLM only", () => {
    const toml = expectOk(
      parse(`
        NETWORK_PASSPHRASE = "${Networks.TESTNET}"
        TRANSFER_SERVER_SEP0024 = "https://${HOME}/sep24"
        [[CURRENCIES]]
        code = "XLM"
      `)
    );
    expect(toml.transferServerSep24).toBe(`https://${HOME}/sep24`);
    expect(toml.webAuthEndpoint).toBeUndefined();
    expect(toml.signingKey).toBeUndefined();
    expect(toml.currencies).toEqual([{ code: "XLM" }]);
  });

  it("ignores unknown fields, sections, and value shapes", () => {
    const toml = expectOk(
      parse(`
        # a comment
        VERSION = "2.7.0"
        FEDERATION_SERVER = "https://${HOME}/federation"
        HORIZON_URL = "https://${HOME}/horizon"
        ACCOUNTS = ["${signingKey}", "${issuerKey}"]
        URI_REQUEST_SIGNING_KEY = "${signingKey}"
        nested.dotted.key = 42
        ratio = 1.5e3
        released = 2026-01-01T00:00:00Z
        meta = { build = 7, flags = [true, false], deep = { x = [1, [2, [3]]] } }
        ${VALID}
        [DOCUMENTATION]
        ORG_NAME = "Example"
        ORG_DESCRIPTION = """
          A multiline
          description with "quotes"
          """
        [[PRINCIPALS]]
        name = "Example Person"
        email = "person@example.invalid"
        [[CURRENCIES]]
        code = "EUR"
        issuer = "${otherIssuerKey}"
        name = "Euro token"
        desc = "ignored display text"
        display_decimals = 2
        fixed_number = 1000000
      `)
    );
    expect(toml.currencies.map((c) => c.code)).toEqual(["USD", "XLM", "EUR"]);
  });

  it("handles BOM, CRLF, literal strings, escapes, and quoted keys", () => {
    const text =
      "\ufeff" +
      [
        `NETWORK_PASSPHRASE = '${Networks.TESTNET}'`,
        `"TRANSFER_SERVER_SEP0024" = "https:\\u002f\\u002f${HOME}\\u002fsep24"`,
        `'WEB_AUTH_ENDPOINT' = "https://${HOME}/auth"`,
        `SIGNING_KEY = "${signingKey}"`,
        `note = "tab\\tquote\\"unicode\\u00e9"`,
        "[[CURRENCIES]]",
        'code = "XLM"',
        "",
      ].join("\r\n");
    const toml = expectOk(parse(text));
    expect(toml.transferServerSep24).toBe(`https://${HOME}/sep24`);
    expect(toml.webAuthEndpoint).toBe(`https://${HOME}/auth`);
  });

  it("accepts every SEP-1 status and anchor_asset_type value", () => {
    for (const status of ["live", "dead", "test", "private"]) {
      const doc = VALID.replace('status = "live"', `status = "${status}"`);
      expect(expectOk(parse(doc)).currencies[0].status).toBe(status);
    }
    for (const type of [
      "fiat",
      "crypto",
      "stock",
      "bond",
      "commodity",
      "realestate",
      "other",
    ]) {
      const doc = VALID.replace(
        'anchor_asset_type = "fiat"',
        `anchor_asset_type = "${type}"`
      );
      expect(expectOk(parse(doc)).currencies[0].anchorAssetType).toBe(type);
    }
  });

  it("allows the same code from different issuers, and issued XLM beside native", () => {
    const toml = expectOk(
      parse(
        VALID +
          `
          [[CURRENCIES]]
          code = "USD"
          issuer = "${otherIssuerKey}"
          [[CURRENCIES]]
          code = "XLM"
          issuer = "${issuerKey}"
          `
      )
    );
    expect(toml.currencies).toHaveLength(4);
  });

  it("defaults the expected passphrase to the configured network", () => {
    // tests/setup.ts pins NEXT_PUBLIC_STELLAR_NETWORK=testnet.
    expectOk(parseAnchorToml(VALID, { origin: ORIGIN }));
    const mainnetDoc = VALID.replace(Networks.TESTNET, Networks.PUBLIC);
    expectError(
      parseAnchorToml(mainnetDoc, { origin: ORIGIN }),
      "validation",
      "passphrase_mismatch"
    );
  });
});

describe("parseAnchorToml: cross-host endpoints are surfaced", () => {
  it("warns for each endpoint on a different origin, keeps same-host silent", () => {
    const doc = VALID.replace(
      `WEB_AUTH_ENDPOINT = "https://${HOME}/auth"`,
      'WEB_AUTH_ENDPOINT = "https://auth.example.invalid/auth"'
    ).replace(
      `ANCHOR_QUOTE_SERVER = "https://${HOME}/sep38"`,
      'ANCHOR_QUOTE_SERVER = "https://quotes.example.invalid:8443/sep38"'
    );
    const toml = expectOk(parse(doc));
    expect(toml.webAuthEndpoint).toBe("https://auth.example.invalid/auth");
    expect(toml.warnings).toEqual([
      {
        kind: "cross-host-endpoint",
        field: "WEB_AUTH_ENDPOINT",
        endpointOrigin: "https://auth.example.invalid",
        tomlOrigin: ORIGIN,
      },
      {
        kind: "cross-host-endpoint",
        field: "ANCHOR_QUOTE_SERVER",
        endpointOrigin: "https://quotes.example.invalid:8443",
        tomlOrigin: ORIGIN,
      },
    ]);
  });

  it("treats a subdomain of the toml host as cross-host", () => {
    const doc = VALID.replace(
      `TRANSFER_SERVER = "https://${HOME}/sep6"`,
      `TRANSFER_SERVER = "https://sep6.${HOME}/sep6"`
    );
    const toml = expectOk(parse(doc));
    expect(toml.warnings).toHaveLength(1);
    expect(toml.warnings[0].field).toBe("TRANSFER_SERVER");
  });
});

describe("parseAnchorToml: passphrase and required fields", () => {
  it("rejects a mainnet passphrase on testnet and vice versa", () => {
    const mainnetDoc = VALID.replace(Networks.TESTNET, Networks.PUBLIC);
    const error = expectError(
      parse(mainnetDoc, Networks.TESTNET),
      "validation",
      "passphrase_mismatch"
    );
    expect(error.message).not.toContain(Networks.PUBLIC);
    expectError(parse(VALID, Networks.PUBLIC), "validation", "passphrase_mismatch");
    expectOk(parse(mainnetDoc, Networks.PUBLIC));
  });

  it("rejects a missing or wrongly-typed passphrase", () => {
    const missing = VALID.replace(`NETWORK_PASSPHRASE = "${Networks.TESTNET}"\n`, "");
    expectError(parse(missing), "validation", "missing_field");
    const typed = VALID.replace(
      `NETWORK_PASSPHRASE = "${Networks.TESTNET}"`,
      "NETWORK_PASSPHRASE = 42"
    );
    expectError(parse(typed), "validation", "invalid_field");
  });

  it("rejects a document with no endpoint and one with no currencies", () => {
    const noEndpoint = `
      NETWORK_PASSPHRASE = "${Networks.TESTNET}"
      [[CURRENCIES]]
      code = "XLM"
    `;
    expectError(parse(noEndpoint), "validation", "missing_field");
    const noCurrencies = `
      NETWORK_PASSPHRASE = "${Networks.TESTNET}"
      TRANSFER_SERVER_SEP0024 = "https://${HOME}/sep24"
    `;
    expectError(parse(noCurrencies), "validation", "missing_field");
    // TOML keys are case-sensitive: [currencies] is an unknown section.
    expectError(
      parse(noCurrencies + '\n[currencies]\ncode = "XLM"\n'),
      "validation",
      "missing_field"
    );
  });

  it("requires SIGNING_KEY with WEB_AUTH_ENDPOINT and validates it", () => {
    const noKey = VALID.replace(`SIGNING_KEY = "${signingKey}"\n`, "");
    const error = expectError(parse(noKey), "validation", "missing_field");
    expect(error.kind === "validation" && error.field).toBe("SIGNING_KEY");

    const badKey = VALID.replace(
      signingKey,
      "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    );
    expectError(parse(badKey), "validation", "invalid_field");
    const typedKey = VALID.replace(`SIGNING_KEY = "${signingKey}"`, "SIGNING_KEY = true");
    expectError(parse(typedKey), "validation", "invalid_field");
  });

  it("rejects an invalid origin option", () => {
    for (const origin of [
      `http://${HOME}`,
      `https://${HOME}/.well-known/stellar.toml`,
      `https://user:pass@${HOME}`,
      "https://127.0.0.1",
      "https://localhost",
      "not a url",
    ]) {
      expectError(
        parseAnchorToml(VALID, { origin, networkPassphrase: Networks.TESTNET }),
        "validation",
        "invalid_origin"
      );
    }
  });
});

describe("parseAnchorToml: hostile endpoints", () => {
  const withEndpoint = (url: string) =>
    VALID.replace(
      `TRANSFER_SERVER = "https://${HOME}/sep6"`,
      `TRANSFER_SERVER = "${url}"`
    );

  it("rejects non-https endpoints with the insecure code", () => {
    for (const url of [
      `http://${HOME}/sep6`,
      `ftp://${HOME}/sep6`,
      "javascript:alert(1)",
      `ws://${HOME}/sep6`,
    ]) {
      const error = expectError(
        parse(withEndpoint(url)),
        "validation",
        "insecure_endpoint"
      );
      expect(error.message).not.toContain(url);
    }
  });

  it("rejects credentials, query, fragment, IP, localhost, and relative URLs", () => {
    for (const url of [
      `https://user:pass@${HOME}/sep6`,
      `https://${HOME}/sep6?next=https://evil.example.invalid`,
      `https://${HOME}/sep6#fragment`,
      "https://127.0.0.1/sep6",
      "https://[::1]/sep6",
      "https://localhost/sep6",
      "/sep6",
      `https://${HOME}/sep 6`,
      "",
    ]) {
      expectError(parse(withEndpoint(url)), "validation", "invalid_field");
    }
    // Backslash tricks (URL parsers treat \ as /): literal TOML string so
    // the backslashes reach endpoint validation unescaped.
    const backslash = VALID.replace(
      `TRANSFER_SERVER = "https://${HOME}/sep6"`,
      `TRANSFER_SERVER = 'https:\\\\${HOME}\\sep6'`
    );
    expectError(parse(backslash), "validation", "invalid_field");
  });

  it("rejects a wrongly-typed endpoint", () => {
    const doc = VALID.replace(
      `TRANSFER_SERVER = "https://${HOME}/sep6"`,
      'TRANSFER_SERVER = ["https://anchor.example.invalid/sep6"]'
    );
    expectError(parse(doc), "validation", "invalid_field");
  });
});

describe("parseAnchorToml: duplicates and malformed TOML", () => {
  it("rejects duplicate top-level and currency keys", () => {
    expectError(
      parse(`TRANSFER_SERVER = "https://${HOME}/other"\n` + VALID),
      "parse",
      "duplicate_key"
    );
    // A repeated key inside one [[CURRENCIES]] entry, even if unknown.
    const dupInCurrency = VALID.replace(
      'anchor_asset_type = "fiat"',
      'anchor_asset_type = "fiat"\ncode = "EUR"'
    );
    expectError(parse(dupInCurrency), "parse", "duplicate_key");
    // Dotted-prefix redefinition is a duplicate too.
    expectError(parse(VALID + "\na = 1\na.b = 2\n"), "parse", "duplicate_key");
    expectError(parse(VALID + "\nmeta = { x = 1, x = 2 }\n"), "parse", "duplicate_key");
  });

  it("rejects duplicate sections and a non-array [CURRENCIES]", () => {
    expectError(
      parse(
        VALID + '\n[DOCUMENTATION]\nORG_NAME = "A"\n[DOCUMENTATION]\nORG_NAME = "B"\n'
      ),
      "parse",
      "duplicate_section"
    );
    const nonArray = VALID.replace("[[CURRENCIES]]", "[CURRENCIES]");
    expectError(parse(nonArray), "parse", "malformed_toml");
  });

  it("rejects duplicate currency entries (same code and issuer)", () => {
    const dup =
      VALID +
      `
      [[CURRENCIES]]
      code = "USD"
      issuer = "${issuerKey}"
      `;
    expectError(parse(dup), "validation", "duplicate_currency");
    const dupNative = VALID + '\n[[CURRENCIES]]\ncode = "XLM"\n';
    expectError(parse(dupNative), "validation", "duplicate_currency");
  });

  it("rejects malformed documents without a partial model", () => {
    const cases = [
      'NETWORK_PASSPHRASE = "unterminated',
      'NETWORK_PASSPHRASE = "bad \\q escape"',
      "this is not toml",
      `TRANSFER_SERVER = "https://${HOME}/sep6" trailing`,
      "values = [1, 2",
      "values = [1,,2]",
      "[UNCLOSED\nkey = 1",
      "key = ",
      "= 42",
      'key = "a" "b"',
      '[[CURRENCIES]]\ncode = "XLM"\n[',
    ];
    for (const text of cases) {
      const result = parse(text);
      if (result.ok) throw new Error(`expected parse failure for: ${text}`);
      expect(result.error.kind).toBe("parse");
    }
  });

  it("bounds nesting depth and document size", () => {
    const deep = `x = ${"[".repeat(100)}1${"]".repeat(100)}\n` + VALID;
    expectError(parse(deep), "parse", "malformed_toml");
    const shallow = `x = ${"[".repeat(10)}1${"]".repeat(10)}\n` + VALID;
    expectOk(parse(shallow));

    const oversized = `# ${"a".repeat(MAX_ANCHOR_TOML_BYTES)}\n` + VALID;
    expectError(parse(oversized), "parse", "document_too_large");
  });

  it("reports the failing line for parse errors", () => {
    const error = expectError(
      parse('a = 1\nb = "unterminated\n'),
      "parse",
      "malformed_toml"
    );
    expect(error.kind === "parse" && error.line).toBe(2);
  });
});

describe("parseAnchorToml: currency validation", () => {
  const withCurrency = (body: string) => `
    NETWORK_PASSPHRASE = "${Networks.TESTNET}"
    TRANSFER_SERVER_SEP0024 = "https://${HOME}/sep24"
    [[CURRENCIES]]
    ${body}
  `;

  it("requires a valid code and (except native XLM) a valid issuer", () => {
    expectError(
      parse(withCurrency(`issuer = "${issuerKey}"`)),
      "validation",
      "missing_field"
    );
    expectError(
      parse(withCurrency(`code = "TOOLONGCODE123"\nissuer = "${issuerKey}"`)),
      "validation",
      "invalid_field"
    );
    expectError(
      parse(withCurrency(`code = "US-D"\nissuer = "${issuerKey}"`)),
      "validation",
      "invalid_field"
    );
    expectError(parse(withCurrency('code = "USD"')), "validation", "missing_field");
    expectError(
      parse(withCurrency('code = "USD"\nissuer = "not-an-account"')),
      "validation",
      "invalid_field"
    );
    expectError(parse(withCurrency("code = 42")), "validation", "invalid_field");
  });

  it("validates status, is_asset_anchored, and anchor_asset_type", () => {
    const base = `code = "USD"\nissuer = "${issuerKey}"`;
    expectError(
      parse(withCurrency(`${base}\nstatus = "pending"`)),
      "validation",
      "invalid_field"
    );
    expectError(
      parse(withCurrency(`${base}\nis_asset_anchored = "yes"`)),
      "validation",
      "invalid_field"
    );
    expectError(
      parse(withCurrency(`${base}\nis_asset_anchored = true`)),
      "validation",
      "missing_field"
    );
    expectError(
      parse(withCurrency(`${base}\nis_asset_anchored = true\nanchor_asset_type = "nft"`)),
      "validation",
      "invalid_field"
    );
  });
});

describe("allowlist helpers", () => {
  it("normalises home domains and rejects hostile shapes", () => {
    expect(normalizeAnchorHomeDomain("Anchor.Example.INVALID.")).toBe(HOME);
    for (const bad of [
      "localhost",
      "127.0.0.1",
      "anchor",
      "-anchor.example.invalid",
      "anchor..example.invalid",
      "anchor_example.invalid",
      "anchor.example.invalid:8443",
      "https://anchor.example.invalid",
      "user@anchor.example.invalid",
      "bücher.example.invalid",
      "",
      42,
      null,
    ]) {
      expect(normalizeAnchorHomeDomain(bad)).toBeNull();
    }
  });

  it("matches membership exactly; subdomains are not implicit members", () => {
    expect(findAllowlistedAnchor(HOME, ALLOWLIST)).toEqual({ homeDomain: HOME });
    expect(findAllowlistedAnchor(HOME.toUpperCase(), ALLOWLIST)).toEqual({
      homeDomain: HOME,
    });
    expect(findAllowlistedAnchor(`sep24.${HOME}`, ALLOWLIST)).toBeNull();
    expect(findAllowlistedAnchor("other.example.invalid", ALLOWLIST)).toBeNull();
    // The shipped allowlist is empty until a maintainer reviews an entry.
    expect(ANCHOR_TOML_ALLOWLIST).toEqual([]);
    expect(findAllowlistedAnchor(HOME)).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* Fetch                                                               */
/* ------------------------------------------------------------------ */

type FetchHandler = (url: string, init?: RequestInit) => Promise<Response>;

function mockFetch(handler: FetchHandler) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return { fetchFn, calls };
}

const tomlResponse = (body: string = VALID, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain" } });

function fetchToml(
  fetchFn: typeof fetch,
  deps: Parameters<typeof fetchAnchorToml>[1] = {}
) {
  return fetchAnchorToml(
    { homeDomain: HOME },
    { fetchFn, allowlist: ALLOWLIST, networkPassphrase: Networks.TESTNET, ...deps }
  );
}

describe("fetchAnchorToml: allowlist gate", () => {
  it("fetches only the allowlisted origin's well-known path", async () => {
    const { fetchFn, calls } = mockFetch(async () => tomlResponse());
    const toml = expectOk(await fetchToml(fetchFn));
    expect(toml.homeDomain).toBe(HOME);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${ORIGIN}/.well-known/stellar.toml`);
    expect(calls[0].init?.method).toBe("GET");
    expect(calls[0].init?.redirect).toBe("manual");
    expect(calls[0].init?.credentials).toBe("omit");
    expect(calls[0].init?.referrerPolicy).toBe("no-referrer");
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("refuses a non-allowlisted entry before any network traffic", async () => {
    const { fetchFn, calls } = mockFetch(async () => tomlResponse());
    const result = await fetchAnchorToml(
      { homeDomain: "evil.example.invalid" },
      { fetchFn, allowlist: ALLOWLIST }
    );
    expectError(result, "validation", "origin_not_allowlisted");
    expect(calls).toHaveLength(0);
  });

  it("refuses everything against the shipped (empty) allowlist", async () => {
    const { fetchFn, calls } = mockFetch(async () => tomlResponse());
    const result = await fetchAnchorToml({ homeDomain: HOME }, { fetchFn });
    expectError(result, "validation", "origin_not_allowlisted");
    expect(calls).toHaveLength(0);
  });

  it("refuses an invalid home domain", async () => {
    const { fetchFn, calls } = mockFetch(async () => tomlResponse());
    for (const homeDomain of ["127.0.0.1", "localhost", "https://x.example.invalid"]) {
      const result = await fetchAnchorToml(
        { homeDomain },
        { fetchFn, allowlist: [{ homeDomain }] }
      );
      expectError(result, "validation", "invalid_origin");
    }
    expect(calls).toHaveLength(0);
  });
});

describe("fetchAnchorToml: http and network failures", () => {
  it("maps error statuses to http errors carrying the status", async () => {
    for (const status of [404, 500, 503]) {
      const { fetchFn } = mockFetch(async () => tomlResponse("nope", status));
      const error = expectError(await fetchToml(fetchFn), "http", "http_status");
      expect(error.kind === "http" && error.status).toBe(status);
    }
  });

  it("maps a thrown fetch to a network error without leaking detail", async () => {
    const { fetchFn } = mockFetch(async () => {
      throw new TypeError(`Failed to fetch ${ORIGIN}/.well-known/stellar.toml`);
    });
    const error = expectError(await fetchToml(fetchFn), "network", "fetch_failed");
    expect(error.message).not.toContain(HOME);
  });

  it("surfaces validation failures from the fetched document", async () => {
    const mainnetDoc = VALID.replace(Networks.TESTNET, Networks.PUBLIC);
    const { fetchFn } = mockFetch(async () => tomlResponse(mainnetDoc));
    expectError(await fetchToml(fetchFn), "validation", "passphrase_mismatch");
  });

  it("rejects a non-UTF-8 body as a parse error", async () => {
    const { fetchFn } = mockFetch(
      async () => new Response(new Uint8Array([0xff, 0xfe, 0x41]))
    );
    expectError(await fetchToml(fetchFn), "parse", "invalid_encoding");
  });
});

describe("fetchAnchorToml: redirects", () => {
  const redirect = (location: string, status = 302) =>
    new Response(null, { status, headers: { Location: location } });

  it("follows same-host https redirects within the bound", async () => {
    let hop = 0;
    const { fetchFn, calls } = mockFetch(async () => {
      hop += 1;
      if (hop === 1) return redirect("/.well-known/stellar.toml?v=2");
      if (hop === 2) return redirect(`https://${HOME}/toml`);
      return tomlResponse();
    });
    expectOk(await fetchToml(fetchFn));
    expect(calls.map((c) => c.url)).toEqual([
      `${ORIGIN}/.well-known/stellar.toml`,
      `${ORIGIN}/.well-known/stellar.toml?v=2`,
      `${ORIGIN}/toml`,
    ]);
  });

  it("refuses cross-host and downgrade redirects without fetching them", async () => {
    for (const location of [
      "https://evil.example.invalid/.well-known/stellar.toml",
      `https://sub.${HOME}/.well-known/stellar.toml`,
      `http://${HOME}/.well-known/stellar.toml`,
      `https://user:pass@${HOME}/.well-known/stellar.toml`,
      `https://${HOME}:8443/.well-known/stellar.toml`,
    ]) {
      const { fetchFn, calls } = mockFetch(async () => redirect(location));
      expectError(await fetchToml(fetchFn), "http", "redirect_not_allowed");
      expect(calls).toHaveLength(1);
    }
  });

  it("bounds redirect loops and rejects a missing Location", async () => {
    const loop = mockFetch(async () => redirect("/.well-known/stellar.toml"));
    expectError(await fetchToml(loop.fetchFn), "http", "too_many_redirects");
    expect(loop.calls).toHaveLength(4); // initial + 3 hops

    const noLocation = mockFetch(async () => new Response(null, { status: 302 }));
    expectError(await fetchToml(noLocation.fetchFn), "http", "invalid_redirect");
  });

  it("refuses opaque redirects it cannot verify", async () => {
    const opaque = {
      type: "opaqueredirect",
      status: 0,
      url: "",
      headers: new Headers(),
      body: null,
    } as unknown as Response;
    const { fetchFn } = mockFetch(async () => opaque);
    expectError(await fetchToml(fetchFn), "http", "redirect_not_allowed");
  });

  it("refuses a response whose final URL left the allowlisted host", async () => {
    const response = tomlResponse();
    Object.defineProperty(response, "url", {
      value: "https://evil.example.invalid/.well-known/stellar.toml",
    });
    const { fetchFn } = mockFetch(async () => response);
    expectError(await fetchToml(fetchFn), "http", "redirect_not_allowed");
  });
});

describe("fetchAnchorToml: size and time bounds", () => {
  it("caps the body while streaming, whatever content-length claims", async () => {
    const big = `# ${"a".repeat(4096)}\n` + VALID;
    // No content-length header: only the streaming count can catch this.
    const streamed = mockFetch(async () => tomlResponse(big));
    expectError(
      await fetchToml(streamed.fetchFn, { maxBytes: 1024 }),
      "http",
      "response_too_large"
    );
    // A lying small content-length does not help either.
    const lying = mockFetch(
      async () => new Response(big, { headers: { "Content-Length": "10" } })
    );
    expectError(
      await fetchToml(lying.fetchFn, { maxBytes: 1024 }),
      "http",
      "response_too_large"
    );
    // An honest oversized declaration is refused up front.
    const declared = mockFetch(
      async () =>
        new Response(VALID, {
          headers: { "Content-Length": String(MAX_ANCHOR_TOML_BYTES + 1) },
        })
    );
    expectError(await fetchToml(declared.fetchFn), "http", "response_too_large");
  });

  it("cannot be talked into a larger cap than the shipped maximum", async () => {
    const big = `# ${"a".repeat(MAX_ANCHOR_TOML_BYTES)}\n` + VALID;
    const { fetchFn } = mockFetch(async () => tomlResponse(big));
    expectError(
      await fetchToml(fetchFn, { maxBytes: MAX_ANCHOR_TOML_BYTES * 100 }),
      "http",
      "response_too_large"
    );
  });

  it("times out a fetch that never answers", async () => {
    const { fetchFn } = mockFetch(() => new Promise<Response>(() => {}));
    expectError(await fetchToml(fetchFn, { timeoutMs: 30 }), "network", "timeout");
  });

  it("times out a slow-drip body that never finishes", async () => {
    const drip = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('NETWORK_PASSPHRASE = "'));
        // Never enqueue again, never close: the deadline must fire while
        // the body is streaming, not just while waiting for headers.
      },
    });
    const { fetchFn } = mockFetch(async () => new Response(drip));
    expectError(await fetchToml(fetchFn, { timeoutMs: 30 }), "network", "timeout");
  });

  it("honours a caller abort before and during the fetch", async () => {
    const pre = new AbortController();
    pre.abort();
    const { fetchFn, calls } = mockFetch(async () => tomlResponse());
    expectError(await fetchToml(fetchFn, { signal: pre.signal }), "network", "aborted");
    expect(calls).toHaveLength(0);

    const mid = new AbortController();
    const hanging = mockFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError"))
          );
        })
    );
    const pending = fetchToml(hanging.fetchFn, { signal: mid.signal });
    mid.abort();
    expectError(await pending, "network", "aborted");
  });
});
