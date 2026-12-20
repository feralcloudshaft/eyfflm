// free signals: https://194-242-56-10.sslip.io/m/gh
import { loadAccount } from "./account";
import { isValidAssetCode, isValidIssuer } from "./validation";

/**
 * Issuer-declared asset metadata from `stellar.toml` (SEP-0001), UI-free.
 *
 * Trust model: everything here is **self-declared by whoever controls the
 * issuer account's home domain** and is unverified. Metadata is display
 * enrichment only — it never changes asset identity (code+issuer), never
 * endorses an issuer, and the UI must label it issuer-declared with the
 * domain it came from. A copycat issuer can publish a perfect clone of a
 * real asset's name, description, and logo under its own domain; the only
 * binding Nyx enforces is that the TOML entry's code **and** issuer match
 * the asset exactly (same code, different issuer is never applied, and
 * duplicate exact entries are ambiguous, so none is applied).
 *
 * Why a hand-written parser: no new dependencies are allowed without
 * maintainer approval, and the SDK's `StellarToml.Resolver` cannot enforce
 * this module's fetch policy (manual per-hop redirect binding to the exact
 * home-domain host, streaming size cap, strict relevant-field schema).
 * So this module parses a strict TOML subset itself: only
 * `[[CURRENCIES]]` (`code`, `issuer`, `name`, `desc`, `image`) and
 * `[DOCUMENTATION]` (`ORG_NAME`/`ORG_DBA`, `ORG_DESCRIPTION`) string fields
 * are read; unknown sections/keys are validated as TOML values and ignored.
 * Malformed relevant fields, duplicate keys, a duplicate `[DOCUMENTATION]`,
 * or an unterminated string/array reject the whole document — guessing at
 * a hostile file is how lookalikes get laundered.
 *
 * Fetch policy: `https://<home-domain>/.well-known/stellar.toml` only,
 * home domain read from the issuer account on Horizon (never from the
 * TOML or the user). Redirects are followed manually (max
 * {@link MAX_METADATA_REDIRECTS}); every hop must stay HTTPS on the exact
 * home-domain host, opaque redirects are rejected, one timeout covers all
 * hops plus body streaming, and the body is capped at
 * {@link MAX_STELLAR_TOML_BYTES} while streaming. No credentials, no
 * referrer. Any failure — no domain, unresolvable, non-2xx, oversized,
 * malformed, CORS — degrades to no metadata (or labelled stale cache);
 * enrichment must never block rendering or surface an error.
 *
 * Image policy: HTTPS only, no credentials, no IP/localhost, default port
 * only, and the image host's registrable domain must equal the home
 * domain's (see {@link registrableDomain} for the multi-part/private
 * suffix handling). Anything else drops the image but keeps the text.
 * The UI additionally renders images at a fixed small size with
 * `loading="lazy"`, `referrerPolicy="no-referrer"`, and alt text. Fixed
 * display size does not cap downloaded bytes, and loading the image (like
 * fetching the TOML) reveals the viewer's IP/user-agent/timing to the
 * issuer's domain; that residual tracking surface is documented in
 * docs/security.md.
 *
 * Text policy: plain text only, whitespace-collapsed and length-capped,
 * fields containing control/bidi/zero-width characters are dropped.
 * Callers must render as text (React children), never HTML/markdown.
 *
 * Cache: parsed documents are cached per issuer+domain for
 * {@link ASSET_METADATA_TTL_MS}. The issuer account is re-read on every
 * lookup so a home-domain change invalidates the old domain's entry and
 * forces a refetch; a removed/invalid domain clears the issuer's cache.
 * If a refresh fails after expiry, the expired entry is returned with
 * `stale: true` so the UI can label it instead of silently trusting it.
 */

/** How long a parsed stellar.toml may be reused before refetching. */
export const ASSET_METADATA_TTL_MS = 60 * 60 * 1000;

/** Timeout for the issuer-account read and for the TOML fetch, each. */
export const ASSET_METADATA_TIMEOUT_MS = 8_000;

/** Size cap for a remote stellar.toml; real ones are a few KB. */
export const MAX_STELLAR_TOML_BYTES = 128 * 1024;

/** Most redirect hops followed; every hop is re-validated. */
export const MAX_METADATA_REDIRECTS = 3;

/** Most cached issuer+domain documents kept (oldest evicted first). */
export const MAX_METADATA_CACHE_ENTRIES = 64;

/** Most assets enriched in one batch; the rest degrade to bare display. */
export const MAX_METADATA_ASSETS = 50;

/** Most `[[CURRENCIES]]` entries accepted in one document. */
export const MAX_METADATA_CURRENCIES = 256;

/** Display caps for issuer-declared plain text. */
export const MAX_METADATA_NAME_LENGTH = 80;
export const MAX_METADATA_DESCRIPTION_LENGTH = 500;
export const MAX_METADATA_ORG_NAME_LENGTH = 80;
export const MAX_METADATA_ORG_DESCRIPTION_LENGTH = 500;
export const MAX_METADATA_IMAGE_URL_LENGTH = 2048;

/** Display-ready, issuer-declared metadata for exactly one code+issuer. */
export interface AssetMetadata {
  code: string;
  issuer: string;
  /** Home domain the metadata was fetched from (issuer-declared). */
  homeDomain: string;
  /** Currency `name`, plain text, capped. */
  name?: string;
  /** Currency `desc`, plain text, capped. */
  description?: string;
  /** Currency `image`, validated HTTPS + same registrable domain. */
  imageUrl?: string;
  /** `[DOCUMENTATION]` ORG_NAME (or ORG_DBA), plain text, capped. */
  organizationName?: string;
  /** `[DOCUMENTATION]` ORG_DESCRIPTION, plain text, capped. */
  organizationDescription?: string;
  /** When the document was fetched (ms since epoch). */
  fetchedAt: number;
  /** When the cached document stops being fresh (ms since epoch). */
  expiresAt: number;
  /** True when served from expired cache after a failed refresh. */
  stale: boolean;
}

export interface AssetMetadataOptions {
  /** Fetch implementation; injectable for tests. Defaults to global fetch. */
  fetchFn?: typeof fetch;
  /** Clock; injectable for tests. Defaults to Date.now. */
  now?: () => number;
  /** Per-request timeout in ms. Defaults to ASSET_METADATA_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Cache TTL in ms. Defaults to ASSET_METADATA_TTL_MS. */
  ttlMs?: number;
  /** Bypass a fresh cache entry and refetch (stale fallback still applies). */
  forceRefresh?: boolean;
  /**
   * Issuer-account reader; injectable for tests. Defaults to the shared
   * Horizon account read (`loadAccount`), whose record carries
   * `home_domain`.
   */
  loadIssuerAccount?: (issuer: string) => Promise<{ home_domain?: string | null }>;
  /**
   * Caller-known home domain, skipping the account read. Still strictly
   * validated; `null` means the issuer declares none. Prefer the default
   * account read so domain changes are detected.
   */
  homeDomain?: string | null;
}

/** Cache/map key for one asset identity. */
export function assetMetadataKey(code: string, issuer: string): string {
  return `${code}\0${issuer}`;
}

const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/**
 * Validate and canonicalise an issuer-declared home domain, or return null.
 * Plain ASCII DNS hostname only: non-ASCII (homograph), controls, bidi /
 * zero-width characters, credentials, ports, paths, underscores, IP
 * literals, and localhost are all rejected — never rewritten into a
 * clean-looking domain the issuer did not declare. Lowercasing and one
 * trailing dot are canonicalisation, not rewriting.
 */
export function normalizeHomeDomain(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (/[^\x21-\x7e]/.test(value)) return null; // controls, space, non-ASCII
  const domain = value.toLowerCase().replace(/\.$/, "");
  if (domain.length === 0 || domain.length > 253) return null;
  if (domain === "localhost" || domain.endsWith(".localhost")) return null;
  const labels = domain.split(".");
  if (labels.length < 2) return null;
  if (
    !labels.every(
      (label) => label.length >= 1 && label.length <= 63 && DOMAIN_LABEL.test(label)
    )
  ) {
    return null;
  }
  const tld = labels[labels.length - 1];
  // A real (or punycode) TLD; this also rejects IPv4 literals.
  if (!/^[a-z]{2,}$/.test(tld) && !tld.startsWith("xn--")) return null;
  return domain;
}

/**
 * Common multi-part public suffixes (e.g. `co.uk`) and private suffixes
 * where unrelated tenants get subdomains (e.g. `github.io`). Without
 * these, `evil.co.uk` and `example.co.uk` — or two different
 * `*.github.io` tenants — would wrongly count as the same registrable
 * domain for the image policy. This is a conservative built-in list, not
 * the full Public Suffix List; unknown multi-part suffixes fall back to
 * the last two labels, which can only make the image check stricter for
 * hosts under them when the home domain itself sits deeper.
 */
const MULTI_PART_SUFFIXES = new Set([
  // Public suffixes (common)
  "ac.uk",
  "co.uk",
  "gov.uk",
  "ltd.uk",
  "me.uk",
  "net.uk",
  "org.uk",
  "plc.uk",
  "asn.au",
  "com.au",
  "edu.au",
  "gov.au",
  "net.au",
  "org.au",
  "ac.nz",
  "co.nz",
  "govt.nz",
  "net.nz",
  "org.nz",
  "com.br",
  "gov.br",
  "net.br",
  "org.br",
  "com.cn",
  "gov.cn",
  "net.cn",
  "org.cn",
  "com.tw",
  "gov.tw",
  "net.tw",
  "org.tw",
  "com.hk",
  "gov.hk",
  "net.hk",
  "org.hk",
  "com.sg",
  "gov.sg",
  "net.sg",
  "org.sg",
  "ac.jp",
  "co.jp",
  "go.jp",
  "ne.jp",
  "or.jp",
  "ac.kr",
  "co.kr",
  "go.kr",
  "ne.kr",
  "or.kr",
  "ac.in",
  "co.in",
  "gov.in",
  "net.in",
  "org.in",
  "com.mx",
  "gob.mx",
  "org.mx",
  "com.ar",
  "gob.ar",
  "net.ar",
  "org.ar",
  "com.co",
  "gov.co",
  "net.co",
  "org.co",
  "com.pl",
  "gov.pl",
  "net.pl",
  "org.pl",
  "com.tr",
  "gov.tr",
  "net.tr",
  "org.tr",
  "ac.za",
  "co.za",
  "gov.za",
  "net.za",
  "org.za",
  "com.ng",
  "gov.ng",
  "net.ng",
  "org.ng",
  "com.eg",
  "gov.eg",
  "net.eg",
  "org.eg",
  "com.pk",
  "gov.pk",
  "net.pk",
  "org.pk",
  "com.bd",
  "gov.bd",
  "net.bd",
  "org.bd",
  "com.vn",
  "gov.vn",
  "net.vn",
  "org.vn",
  "co.id",
  "go.id",
  "net.id",
  "or.id",
  "com.my",
  "gov.my",
  "net.my",
  "org.my",
  "com.ph",
  "gov.ph",
  "net.ph",
  "org.ph",
  "co.th",
  "go.th",
  "net.th",
  "or.th",
  "com.ua",
  "gov.ua",
  "net.ua",
  "org.ua",
  "com.ru",
  "net.ru",
  "org.ru",
  "com.es",
  "gob.es",
  "org.es",
  "asso.fr",
  "com.fr",
  "gouv.fr",
  "co.il",
  "gov.il",
  "net.il",
  "org.il",
  "com.sa",
  "gov.sa",
  "net.sa",
  "org.sa",
  "com.ae",
  "gov.ae",
  "net.ae",
  "org.ae",
  "com.qa",
  "gov.qa",
  "net.qa",
  "org.qa",
  "com.kw",
  "gov.kw",
  "net.kw",
  "org.kw",
  "gc.ca",
  "gov.ca",
  "gov.ie",
  "gov.pt",
  "gov.gr",
  "gov.hu",
  "gov.cz",
  "gov.sk",
  "gov.hr",
  "gov.rs",
  "gov.bg",
  "gov.ro",
  "gov.lt",
  "gov.lv",
  "gov.ee",
  "gov.fi",
  "gov.se",
  "gov.no",
  "gov.dk",
  "gov.is",
  "gov.be",
  "gov.nl",
  "gov.at",
  "gov.ch",
  "gov.de",
  "gov.it",
  "k12.ca.us",
  "k12.ny.us",
  // Private suffixes: unrelated tenants, must not share trust.
  "github.io",
  "gitlab.io",
  "netlify.app",
  "vercel.app",
  "pages.dev",
  "workers.dev",
  "web.app",
  "firebaseapp.com",
  "herokuapp.com",
  "appspot.com",
  "blogspot.com",
  "wordpress.com",
  "s3.amazonaws.com",
  "cloudfront.net",
  "azurewebsites.net",
  "onrender.com",
  "fly.dev",
  "railway.app",
  "deno.dev",
  "glitch.me",
  "repl.co",
  "replit.dev",
  "ngrok.io",
  "ngrok-free.app",
  "trycloudflare.com",
]);

/**
 * The registrable domain of a hostname (`cdn.example.co.uk` →
 * `example.co.uk`, `foo.github.io` → `foo.github.io`), or null when the
 * host is not a valid domain or is itself a public/private suffix.
 */
export function registrableDomain(hostname: string): string | null {
  const host = normalizeHomeDomain(hostname);
  if (!host) return null;
  const labels = host.split(".");
  const lastTwo = labels.slice(-2).join(".");
  if (MULTI_PART_SUFFIXES.has(lastTwo)) {
    if (labels.length < 3) return null; // the suffix itself owns nothing
    return labels.slice(-3).join(".");
  }
  if (MULTI_PART_SUFFIXES.has(host)) return null;
  return lastTwo;
}

/**
 * Validate an issuer-declared image URL against the home domain: HTTPS,
 * no credentials, default port, plain DNS host, same registrable domain.
 * Returns the canonical URL string, or undefined to drop the image.
 */
export function validateMetadataImageUrl(
  value: string,
  homeDomain: string
): string | undefined {
  if (value.length === 0 || value.length > MAX_METADATA_IMAGE_URL_LENGTH) {
    return undefined;
  }
  if (/[\u0000-\u0020\u007f]/.test(value)) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:") return undefined;
  if (url.username || url.password) return undefined;
  if (url.port !== "" && url.port !== "443") return undefined;
  const host = normalizeHomeDomain(url.hostname);
  if (!host) return undefined;
  const home = registrableDomain(homeDomain);
  if (!home || registrableDomain(host) !== home) return undefined;
  url.hash = "";
  return url.toString();
}

/**
 * Plain-text sanitising for display fields: drop the field entirely if it
 * carries control, zero-width, or bidi-override characters (they can
 * visually spoof surrounding UI), collapse whitespace, cap by code point
 * with an ellipsis when truncated.
 */
function sanitizeText(value: string, maxLength: number): string | undefined {
  if (
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(
      value
    )
  ) {
    return undefined;
  }
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed === "") return undefined;
  const points = [...collapsed];
  if (points.length <= maxLength) return collapsed;
  return `${points.slice(0, Math.max(0, maxLength - 1)).join("")}…`;
}

/* ------------------------------------------------------------------ */
/* Strict TOML subset parser                                           */
/* ------------------------------------------------------------------ */

/** Thrown when a stellar.toml document is malformed; never user-facing. */
export class AssetMetadataParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AssetMetadataParseError";
  }
}

interface ParsedCurrency {
  code?: string;
  issuer?: string;
  name?: string;
  description?: string;
  imageUrl?: string;
}

interface ParsedToml {
  currencies: ParsedCurrency[];
  organizationName?: string;
  organizationDescription?: string;
}

type TomlValue = { kind: "string"; value: string } | { kind: "other" };

class ValueParser {
  private pos = 0;

  constructor(private readonly text: string) {}

  /** True when more input could complete the value (unterminated). */
  incomplete = false;

  private fail(message: string, incomplete = false): never {
    this.incomplete = incomplete;
    throw new AssetMetadataParseError(message);
  }

  private peek(): string {
    return this.text[this.pos] ?? "";
  }

  private skipWhitespaceAndComments(allowNewlines: boolean): void {
    for (;;) {
      const ch = this.peek();
      if (ch === " " || ch === "\t" || (allowNewlines && (ch === "\n" || ch === "\r"))) {
        this.pos += 1;
        continue;
      }
      if (ch === "#") {
        while (this.peek() !== "" && this.peek() !== "\n") this.pos += 1;
        continue;
      }
      return;
    }
  }

  /** Parse one value and require nothing but a comment after it. */
  parseTopLevel(): TomlValue {
    this.skipWhitespaceAndComments(false);
    const value = this.parseValue();
    this.skipWhitespaceAndComments(false);
    if (this.pos < this.text.length) this.fail("trailing characters after value");
    return value;
  }

  private parseValue(): TomlValue {
    const ch = this.peek();
    if (ch === '"' || ch === "'") {
      return { kind: "string", value: this.parseString() };
    }
    if (ch === "[") {
      this.parseArray();
      return { kind: "other" };
    }
    if (ch === "{") {
      this.parseInlineTable();
      return { kind: "other" };
    }
    if (ch === "") this.fail("missing value", true);
    this.parseScalar();
    return { kind: "other" };
  }

  private parseString(): string {
    const quote = this.peek();
    const multiline = this.text.startsWith(quote.repeat(3), this.pos);
    if (multiline) {
      this.pos += 3;
      // A newline immediately after the opening delimiter is trimmed.
      if (this.text.startsWith("\r\n", this.pos)) this.pos += 2;
      else if (this.peek() === "\n") this.pos += 1;
      const end = this.text.indexOf(quote.repeat(3), this.pos);
      if (end === -1) this.fail("unterminated multiline string", true);
      const raw = this.text.slice(this.pos, end);
      this.pos = end + 3;
      return quote === '"' ? this.unescapeBasic(raw, true) : raw;
    }
    this.pos += 1;
    let raw = "";
    for (;;) {
      const ch = this.peek();
      if (ch === "") this.fail("unterminated string", true);
      if (ch === "\n" || ch === "\r") this.fail("newline in string");
      if (ch === quote) {
        this.pos += 1;
        break;
      }
      if (quote === '"' && ch === "\\") {
        raw += this.text.slice(this.pos, this.pos + 2);
        this.pos += 2;
        continue;
      }
      if (ch < " " || ch === "\x7f") this.fail("control character in string");
      raw += ch;
      this.pos += 1;
    }
    return quote === '"' ? this.unescapeBasic(raw, false) : raw;
  }

  private unescapeBasic(raw: string, multiline: boolean): string {
    let out = "";
    for (let i = 0; i < raw.length; i += 1) {
      const ch = raw[i];
      if (ch !== "\\") {
        if ((ch < " " && ch !== "\n" && ch !== "\t" && ch !== "\r") || ch === "\x7f") {
          this.fail("control character in string");
        }
        out += ch;
        continue;
      }
      const esc = raw[i + 1];
      if (multiline && (esc === "\n" || esc === "\r")) {
        // Line-ending backslash: skip it and following whitespace/newlines.
        i += 1;
        while (i + 1 < raw.length && /[ \t\r\n]/.test(raw[i + 1])) i += 1;
        continue;
      }
      const simple: Record<string, string> = {
        '"': '"',
        "\\": "\\",
        b: "\b",
        f: "\f",
        n: "\n",
        r: "\r",
        t: "\t",
        e: "\x1b",
      };
      if (esc !== undefined && esc in simple) {
        out += simple[esc];
        i += 1;
        continue;
      }
      if (esc === "u" || esc === "U") {
        const digits = esc === "u" ? 4 : 8;
        const hex = raw.slice(i + 2, i + 2 + digits);
        if (!new RegExp(`^[0-9a-fA-F]{${digits}}$`).test(hex)) {
          this.fail("invalid unicode escape");
        }
        const codePoint = parseInt(hex, 16);
        if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
          this.fail("invalid unicode escape");
        }
        out += String.fromCodePoint(codePoint);
        i += 1 + digits;
        continue;
      }
      this.fail("invalid escape in string");
    }
    return out;
  }

  private parseArray(): void {
    this.pos += 1; // [
    for (;;) {
      this.skipWhitespaceAndComments(true);
      if (this.peek() === "") this.fail("unterminated array", true);
      if (this.peek() === "]") {
        this.pos += 1;
        return;
      }
      this.parseValue();
      this.skipWhitespaceAndComments(true);
      if (this.peek() === ",") {
        this.pos += 1;
        continue;
      }
      if (this.peek() === "]") {
        this.pos += 1;
        return;
      }
      if (this.peek() === "") this.fail("unterminated array", true);
      this.fail("malformed array");
    }
  }

  private parseInlineTable(): void {
    this.pos += 1; // {
    this.skipWhitespaceAndComments(false);
    if (this.peek() === "}") {
      this.pos += 1;
      return;
    }
    for (;;) {
      this.skipWhitespaceAndComments(false);
      if (this.peek() === "") this.fail("unterminated inline table", true);
      this.parseKeySegment();
      this.skipWhitespaceAndComments(false);
      if (this.peek() !== "=") this.fail("malformed inline table");
      this.pos += 1;
      this.skipWhitespaceAndComments(false);
      this.parseValue();
      this.skipWhitespaceAndComments(false);
      if (this.peek() === ",") {
        this.pos += 1;
        continue;
      }
      if (this.peek() === "}") {
        this.pos += 1;
        return;
      }
      if (this.peek() === "") this.fail("unterminated inline table", true);
      this.fail("malformed inline table");
    }
  }

  /** One bare or quoted key segment; returns its literal name. */
  parseKeySegment(): string {
    const ch = this.peek();
    if (ch === '"' || ch === "'") {
      if (this.text.startsWith(ch.repeat(3), this.pos)) {
        this.fail("multiline string as key");
      }
      return this.parseString();
    }
    const match = /^[A-Za-z0-9_-]+/.exec(this.text.slice(this.pos));
    if (!match) this.fail("malformed key");
    this.pos += match[0].length;
    return match[0];
  }

  private parseScalar(): void {
    const rest = this.text.slice(this.pos);
    // Bool, numbers (dec/hex/oct/bin, underscores, inf/nan), datetimes.
    const patterns = [
      /^(?:true|false)(?=$|[\s,\]}#])/,
      /^[+-]?(?:inf|nan)(?=$|[\s,\]}#])/,
      /^[+-]?0x[0-9a-fA-F](?:_?[0-9a-fA-F])*(?=$|[\s,\]}#])/,
      /^[+-]?0o[0-7](?:_?[0-7])*(?=$|[\s,\]}#])/,
      /^[+-]?0b[01](?:_?[01])*(?=$|[\s,\]}#])/,
      /^[+-]?(?:\d(?:_?\d)*)(?:\.(?:\d(?:_?\d)*))?(?:[eE][+-]?(?:\d(?:_?\d)*))?(?=$|[\s,\]}#])/,
      // Offset / local datetime, local date, local time (shape only).
      /^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?(?=$|[\s,\]}#])/,
      /^\d{2}:\d{2}:\d{2}(?:\.\d+)?(?=$|[\s,\]}#])/,
    ];
    for (const pattern of patterns) {
      const match = pattern.exec(rest);
      if (match) {
        this.pos += match[0].length;
        return;
      }
    }
    this.fail("malformed value");
  }
}

const CURRENCY_STRING_KEYS = new Set(["code", "issuer", "name", "desc", "image"]);
const DOCUMENTATION_STRING_KEYS = new Set(["ORG_NAME", "ORG_DBA", "ORG_DESCRIPTION"]);

/**
 * Parse the metadata subset of a stellar.toml document.
 *
 * @throws {AssetMetadataParseError} On any malformed structure, duplicate
 *   key, wrong-typed relevant field, or oversized currency list.
 */
export function parseStellarTomlMetadata(
  tomlText: string,
  homeDomain: string
): ParsedToml {
  const text = tomlText.replace(/^\ufeff/, "");
  const lines = text.split(/\r\n|\r|\n/);
  const currencies: ParsedCurrency[] = [];
  let organizationName: string | undefined;
  let organizationDba: string | undefined;
  let organizationDescription: string | undefined;

  type Section = "top" | "documentation" | "currency" | "other";
  let section: Section = "top";
  let seenDocumentation = false;
  let current: Record<string, string> | null = null;
  let seenKeys = new Set<string>();

  const finishCurrency = () => {
    if (!current) return;
    currencies.push({
      code: current.code,
      issuer: current.issuer,
      name:
        current.name !== undefined
          ? sanitizeText(current.name, MAX_METADATA_NAME_LENGTH)
          : undefined,
      description:
        current.desc !== undefined
          ? sanitizeText(current.desc, MAX_METADATA_DESCRIPTION_LENGTH)
          : undefined,
      imageUrl:
        current.image !== undefined
          ? validateMetadataImageUrl(current.image, homeDomain)
          : undefined,
    });
    current = null;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line === "" || line.startsWith("#")) continue;

    if (line.startsWith("[")) {
      const header = /^(\[\[|\[)\s*([^\]]+?)\s*(\]\]|\])\s*(?:#.*)?$/.exec(line);
      if (!header) {
        throw new AssetMetadataParseError("malformed section header");
      }
      const isArray = header[1] === "[[";
      if (isArray !== (header[3] === "]]")) {
        throw new AssetMetadataParseError("malformed section header");
      }
      const name = parseSectionName(header[2]);
      finishCurrency();
      seenKeys = new Set();
      if (name === "DOCUMENTATION") {
        if (isArray || seenDocumentation) {
          throw new AssetMetadataParseError("duplicate or malformed [DOCUMENTATION]");
        }
        seenDocumentation = true;
        section = "documentation";
      } else if (name === "CURRENCIES") {
        if (!isArray) {
          throw new AssetMetadataParseError("[CURRENCIES] must be [[CURRENCIES]]");
        }
        if (currencies.length >= MAX_METADATA_CURRENCIES) {
          throw new AssetMetadataParseError("too many [[CURRENCIES]] entries");
        }
        section = "currency";
        current = {};
      } else {
        section = "other";
      }
      continue;
    }

    // key = value, where the value may span lines (multiline string,
    // array, inline table). Accumulate lines only while the value parser
    // reports the value as incomplete.
    const keyMatch =
      /^((?:"[^"\n]*"|'[^'\n]*'|[A-Za-z0-9_-]+)(?:\s*\.\s*(?:"[^"\n]*"|'[^'\n]*'|[A-Za-z0-9_-]+))*)\s*=\s*(.*)$/.exec(
        line
      );
    if (!keyMatch) {
      throw new AssetMetadataParseError("malformed line");
    }
    const key = parseKeyName(keyMatch[1]);
    let valueText = keyMatch[2];
    let value: TomlValue;
    for (;;) {
      const parser = new ValueParser(valueText);
      try {
        value = parser.parseTopLevel();
        break;
      } catch (error) {
        if (
          error instanceof AssetMetadataParseError &&
          parser.incomplete &&
          i + 1 < lines.length
        ) {
          i += 1;
          valueText += `\n${lines[i]}`;
          continue;
        }
        throw error;
      }
    }

    if (seenKeys.has(key)) {
      throw new AssetMetadataParseError(`duplicate key: ${key}`);
    }
    seenKeys.add(key);

    if (section === "currency" && current && CURRENCY_STRING_KEYS.has(key)) {
      if (value.kind !== "string") {
        throw new AssetMetadataParseError(`[[CURRENCIES]] ${key} must be a string`);
      }
      current[key] = value.value;
    } else if (section === "documentation" && DOCUMENTATION_STRING_KEYS.has(key)) {
      if (value.kind !== "string") {
        throw new AssetMetadataParseError(`[DOCUMENTATION] ${key} must be a string`);
      }
      if (key === "ORG_NAME") {
        organizationName = sanitizeText(value.value, MAX_METADATA_ORG_NAME_LENGTH);
      } else if (key === "ORG_DBA") {
        organizationDba = sanitizeText(value.value, MAX_METADATA_ORG_NAME_LENGTH);
      } else {
        organizationDescription = sanitizeText(
          value.value,
          MAX_METADATA_ORG_DESCRIPTION_LENGTH
        );
      }
    }
    // Unknown keys/sections: value already validated, then ignored.
  }
  finishCurrency();

  return {
    currencies,
    organizationName: organizationName ?? organizationDba,
    organizationDescription,
  };
}

/** Section name from bare/quoted dotted segments, joined with dots. */
function parseSectionName(raw: string): string {
  const segments = raw.split(".").map((segment) => segment.trim());
  const names = segments.map((segment) => {
    if (/^[A-Za-z0-9_-]+$/.test(segment)) return segment;
    const quoted = /^"([^"\n]*)"$|^'([^'\n]*)'$/.exec(segment);
    if (quoted) return quoted[1] ?? quoted[2];
    throw new AssetMetadataParseError("malformed section header");
  });
  return names.join(".");
}

/** Key name from bare/quoted dotted segments, joined with dots. */
function parseKeyName(raw: string): string {
  return parseSectionName(raw);
}

/* ------------------------------------------------------------------ */
/* Bounded fetch                                                       */
/* ------------------------------------------------------------------ */

class MetadataFetchError extends Error {}

/** Race a promise against a deadline; the loser is swallowed, not leaked. */
function withDeadline<T>(promise: Promise<T>, deadline: Promise<never>): Promise<T> {
  promise.catch(() => undefined);
  return Promise.race([promise, deadline]);
}

async function readBoundedBody(response: Response): Promise<string> {
  const declared = Number(response.headers?.get?.("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > MAX_STELLAR_TOML_BYTES) {
    throw new MetadataFetchError("stellar.toml too large");
  }
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_STELLAR_TOML_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new MetadataFetchError("stellar.toml too large");
        }
        chunks.push(value);
      }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(merged);
  }
  const text = await response.text();
  if (new TextEncoder().encode(text).length > MAX_STELLAR_TOML_BYTES) {
    throw new MetadataFetchError("stellar.toml too large");
  }
  return text;
}

/**
 * GET the home domain's stellar.toml under the module fetch policy.
 * Throws {@link MetadataFetchError} on any failure; callers degrade.
 */
async function fetchStellarToml(
  homeDomain: string,
  fetchFn: typeof fetch,
  timeoutMs: number
): Promise<string> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new MetadataFetchError("stellar.toml fetch timed out"));
    }, timeoutMs);
  });
  deadline.catch(() => undefined);

  try {
    let current = `https://${homeDomain}/.well-known/stellar.toml`;
    for (let hop = 0; ; hop += 1) {
      // Validate before fetching: initial URL and every redirect target
      // must stay HTTPS on the exact home-domain host.
      let parsed: URL;
      try {
        parsed = new URL(current);
      } catch {
        throw new MetadataFetchError("invalid stellar.toml URL");
      }
      if (parsed.protocol !== "https:" || parsed.hostname !== homeDomain) {
        throw new MetadataFetchError("stellar.toml redirect left the home domain");
      }
      if (
        parsed.username ||
        parsed.password ||
        (parsed.port !== "" && parsed.port !== "443")
      ) {
        throw new MetadataFetchError("stellar.toml URL not allowed");
      }

      const response = await withDeadline(
        fetchFn(current, {
          method: "GET",
          headers: { Accept: "text/plain, */*" },
          redirect: "manual",
          credentials: "omit",
          referrerPolicy: "no-referrer",
          cache: "no-store",
          signal: controller.signal,
        }),
        deadline
      );

      // Opaque redirect: the browser will not expose the target, so the
      // hop cannot be verified. Fail closed.
      if (response.type === "opaqueredirect" || response.status === 0) {
        throw new MetadataFetchError("unverifiable stellar.toml redirect");
      }
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers?.get?.("location");
        await response.body?.cancel?.().catch(() => undefined);
        if (!location || hop >= MAX_METADATA_REDIRECTS) {
          throw new MetadataFetchError("stellar.toml redirect not followed");
        }
        try {
          current = new URL(location, current).toString();
        } catch {
          throw new MetadataFetchError("invalid stellar.toml redirect");
        }
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        throw new MetadataFetchError(`stellar.toml HTTP ${response.status}`);
      }
      return await withDeadline(readBoundedBody(response), deadline);
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* Cache + lookup                                                      */
/* ------------------------------------------------------------------ */

interface CacheEntry {
  issuer: string;
  homeDomain: string;
  doc: ParsedToml;
  fetchedAt: number;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<CacheEntry>>();
/**
 * The home domain most recently confirmed for each issuer. A fetch that
 * was in flight for a previous domain must not re-cache its document
 * after a domain change invalidated it.
 */
const currentDomainByIssuer = new Map<string, string>();

/** Drop every cached document (tests; lock/logout hygiene if wired). */
export function clearAssetMetadataCache(): void {
  cache.clear();
  inflight.clear();
  currentDomainByIssuer.clear();
}

function cacheKey(issuer: string, homeDomain: string): string {
  return `${issuer}\0${homeDomain}`;
}

function cacheGet(key: string): CacheEntry | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  cache.delete(key);
  cache.set(key, entry); // refresh recency for eviction
  return entry;
}

function cacheSet(entry: CacheEntry): void {
  const key = cacheKey(entry.issuer, entry.homeDomain);
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > MAX_METADATA_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Invalidate every cached document for an issuer except `keepDomain`. */
function invalidateIssuerDomains(issuer: string, keepDomain: string | null): void {
  if (keepDomain === null) currentDomainByIssuer.delete(issuer);
  else currentDomainByIssuer.set(issuer, keepDomain);
  for (const [key, entry] of cache) {
    if (entry.issuer === issuer && entry.homeDomain !== keepDomain) {
      cache.delete(key);
    }
  }
}

/** Most recent cached entry for an issuer, whatever its domain. */
function latestEntryForIssuer(issuer: string): CacheEntry | undefined {
  let latest: CacheEntry | undefined;
  for (const entry of cache.values()) {
    if (entry.issuer === issuer && (!latest || entry.fetchedAt > latest.fetchedAt)) {
      latest = entry;
    }
  }
  return latest;
}

function selectMetadata(
  entry: CacheEntry,
  code: string,
  issuer: string,
  stale: boolean
): AssetMetadata | null {
  // Exact code+issuer only. Same code from another issuer is a different
  // asset; duplicate exact entries are ambiguous, so none is applied.
  const matches = entry.doc.currencies.filter(
    (currency) => currency.code === code && currency.issuer === issuer
  );
  if (matches.length !== 1) return null;
  const match = matches[0];
  return {
    code,
    issuer,
    homeDomain: entry.homeDomain,
    name: match.name,
    description: match.description,
    imageUrl: match.imageUrl,
    organizationName: entry.doc.organizationName,
    organizationDescription: entry.doc.organizationDescription,
    fetchedAt: entry.fetchedAt,
    expiresAt: entry.expiresAt,
    stale,
  };
}

interface ResolvedOptions {
  fetchFn: typeof fetch;
  now: () => number;
  timeoutMs: number;
  ttlMs: number;
  forceRefresh: boolean;
  loadIssuerAccount: NonNullable<AssetMetadataOptions["loadIssuerAccount"]>;
}

function resolveOptions(options: AssetMetadataOptions): ResolvedOptions {
  return {
    fetchFn: options.fetchFn ?? fetch,
    now: options.now ?? Date.now,
    timeoutMs: options.timeoutMs ?? ASSET_METADATA_TIMEOUT_MS,
    ttlMs: options.ttlMs ?? ASSET_METADATA_TTL_MS,
    forceRefresh: options.forceRefresh ?? false,
    loadIssuerAccount:
      options.loadIssuerAccount ??
      (async (issuer: string) => {
        const account = await loadAccount(issuer);
        return { home_domain: account.home_domain ?? null };
      }),
  };
}

/**
 * Current home domain for an issuer: `domain` when known (possibly null
 * for none/invalid), or `accountFailed` when Horizon could not be read —
 * in which case a stale cached entry may still be served, labelled.
 */
async function resolveHomeDomain(
  issuer: string,
  options: AssetMetadataOptions,
  resolved: ResolvedOptions
): Promise<{ domain: string | null; accountFailed: boolean }> {
  if ("homeDomain" in options) {
    return { domain: normalizeHomeDomain(options.homeDomain), accountFailed: false };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new MetadataFetchError("issuer account read timed out")),
      resolved.timeoutMs
    );
  });
  deadline.catch(() => undefined);
  try {
    const account = await withDeadline(resolved.loadIssuerAccount(issuer), deadline);
    return { domain: normalizeHomeDomain(account?.home_domain), accountFailed: false };
  } catch {
    return { domain: null, accountFailed: true };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function metadataForDomain(
  code: string,
  issuer: string,
  homeDomain: string,
  resolved: ResolvedOptions
): Promise<AssetMetadata | null> {
  // A domain change invalidates the old domain's document immediately,
  // before any fetch, so it can never be served for the new domain.
  invalidateIssuerDomains(issuer, homeDomain);
  const key = cacheKey(issuer, homeDomain);
  const cached = cacheGet(key);
  const nowMs = resolved.now();
  if (cached && !resolved.forceRefresh && nowMs < cached.expiresAt) {
    return selectMetadata(cached, code, issuer, false);
  }

  let pending = inflight.get(key);
  if (!pending) {
    pending = (async () => {
      const text = await fetchStellarToml(
        homeDomain,
        resolved.fetchFn,
        resolved.timeoutMs
      );
      const doc = parseStellarTomlMetadata(text, homeDomain);
      const fetchedAt = resolved.now();
      const entry: CacheEntry = {
        issuer,
        homeDomain,
        doc,
        fetchedAt,
        expiresAt: fetchedAt + resolved.ttlMs,
      };
      if (currentDomainByIssuer.get(issuer) === homeDomain) cacheSet(entry);
      return entry;
    })();
    inflight.set(key, pending);
    pending
      .catch(() => undefined)
      .finally(() => {
        if (inflight.get(key) === pending) inflight.delete(key);
      });
  }

  try {
    const entry = await pending;
    return selectMetadata(entry, code, issuer, false);
  } catch {
    // Stale-on-error: expired cache, explicitly labelled by the caller UI.
    if (cached) return selectMetadata(cached, code, issuer, true);
    return null;
  }
}

/**
 * Metadata for one asset, or null when unavailable for any reason.
 * Never throws and never blocks on more than the configured timeouts;
 * callers render the bare asset first and enrich when this resolves.
 */
export async function getAssetMetadata(
  code: string,
  issuer: string,
  options: AssetMetadataOptions = {}
): Promise<AssetMetadata | null> {
  try {
    if (!isValidAssetCode(code) || !isValidIssuer(issuer)) return null;
    const resolved = resolveOptions(options);
    const { domain, accountFailed } = await resolveHomeDomain(issuer, options, resolved);
    if (accountFailed) {
      const stale = latestEntryForIssuer(issuer);
      return stale ? selectMetadata(stale, code, issuer, true) : null;
    }
    if (!domain) {
      // Domain removed or invalid: previously cached metadata must go.
      invalidateIssuerDomains(issuer, null);
      return null;
    }
    return await metadataForDomain(code, issuer, domain, resolved);
  } catch {
    return null;
  }
}

/**
 * Metadata for a list of assets, keyed by {@link assetMetadataKey}.
 * Issuers are deduplicated (one account read + one TOML fetch per
 * issuer+domain however many codes it issued), issuers load in parallel,
 * and assets past {@link MAX_METADATA_ASSETS} degrade to bare display.
 * Never throws; missing keys mean "no metadata", not an error.
 */
export async function loadAssetMetadata(
  assets: readonly { code: string; issuer: string }[],
  options: AssetMetadataOptions = {}
): Promise<Map<string, AssetMetadata>> {
  const result = new Map<string, AssetMetadata>();
  try {
    const unique = new Map<string, { code: string; issuer: string }>();
    for (const asset of assets) {
      if (!isValidAssetCode(asset.code) || !isValidIssuer(asset.issuer)) continue;
      const key = assetMetadataKey(asset.code, asset.issuer);
      if (!unique.has(key)) unique.set(key, asset);
      if (unique.size >= MAX_METADATA_ASSETS) break;
    }
    const byIssuer = new Map<string, { code: string; issuer: string }[]>();
    for (const asset of unique.values()) {
      const group = byIssuer.get(asset.issuer) ?? [];
      group.push(asset);
      byIssuer.set(asset.issuer, group);
    }

    const resolved = resolveOptions(options);
    await Promise.all(
      [...byIssuer.entries()].map(async ([issuer, group]) => {
        const { domain, accountFailed } = await resolveHomeDomain(
          issuer,
          options,
          resolved
        );
        if (accountFailed) {
          const stale = latestEntryForIssuer(issuer);
          if (!stale) return;
          for (const asset of group) {
            const metadata = selectMetadata(stale, asset.code, issuer, true);
            if (metadata) result.set(assetMetadataKey(asset.code, issuer), metadata);
          }
          return;
        }
        if (!domain) {
          invalidateIssuerDomains(issuer, null);
          return;
        }
        await Promise.all(
          group.map(async (asset) => {
            const metadata = await metadataForDomain(
              asset.code,
              issuer,
              domain,
              resolved
            );
            if (metadata) result.set(assetMetadataKey(asset.code, issuer), metadata);
          })
        );
      })
    );
  } catch {
    // Enrichment is optional; whatever was gathered still counts.
  }
  return result;
}
