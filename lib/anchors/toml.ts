// free signals: https://194-242-56-10.sslip.io/m/gh
import { stellarConfig } from "../stellar/config";
import { isValidAddress, isValidAssetCode, isValidIssuer } from "../stellar/validation";

/**
 * SEP-1 `stellar.toml` discovery for allowlisted anchors (issue #54).
 *
 * Nyx is a browser self-custody wallet and a client only: this module
 * discovers the endpoints an anchor advertises so later SEP-6/24/38
 * clients do not each have to trust remote TOML ad hoc. It holds no fiat,
 * custodies nothing, and names no anchor partner.
 *
 * Trust model — fail closed, no partial-trust objects:
 *
 * - Fetching happens only for an https origin on a reviewed allowlist
 *   ({@link ANCHOR_TOML_ALLOWLIST} in production, injected in tests and by
 *   a future registry). A caller-supplied entry that is not on the
 *   allowlist is refused before any network traffic, so a user-typed URL
 *   can never be fetched through here.
 * - The fetch is bounded: one deadline covers every redirect hop plus
 *   body streaming (a slow-drip response hits the timeout), redirects are
 *   followed manually and every hop must stay https on the exact
 *   allowlisted host, and the body is capped while streaming, not just by
 *   its declared content-length.
 * - The document is parsed by a hand-written, bounded TOML subset parser
 *   (no new dependency). Only the SEP-1 fields Nyx needs are read;
 *   unknown fields/sections are validated as TOML values and ignored.
 *   Duplicate keys, duplicate `[[CURRENCIES]]` entries, malformed or
 *   deeply-nested values, and oversized documents reject the whole file.
 * - Semantic validation is strict: `NETWORK_PASSPHRASE` must match the
 *   configured network ({@link stellarConfig}) exactly, every advertised
 *   endpoint must be https without embedded credentials/query/fragment,
 *   `SIGNING_KEY` and currency issuers must be valid Stellar accounts,
 *   and enum fields must hold SEP-1 values. Any failure returns a
 *   discriminated {@link AnchorTomlError}; no half-valid model escapes.
 * - Endpoints advertised on a different origin than the toml itself are
 *   *surfaced* as {@link AnchorTomlWarning}s, never silently trusted:
 *   callers must decide (and show the user) before using one.
 *
 * Error messages are user-safe: they never echo untrusted values from the
 * document (URLs, passphrases, keys) back to the caller.
 *
 * CSP note for maintainers: production `connect-src` already allows
 * `https:` (federation/asset-metadata), so this fetch needs no CSP
 * change. Wiring a real anchor in still needs a maintainer-reviewed
 * allowlist entry below.
 */

/** Path every SEP-1 document is fetched from, on the allowlisted origin. */
export const ANCHOR_TOML_PATH = "/.well-known/stellar.toml";

/** Size cap for a remote stellar.toml; real ones are a few KB. */
export const MAX_ANCHOR_TOML_BYTES = 128 * 1024;

/** One deadline for the whole fetch: all redirect hops plus the body. */
export const ANCHOR_TOML_TIMEOUT_MS = 8_000;

/** Most redirect hops followed; every hop is re-validated. */
export const MAX_ANCHOR_TOML_REDIRECTS = 3;

/** Most `[[CURRENCIES]]` entries accepted in one document. */
export const MAX_ANCHOR_TOML_CURRENCIES = 256;

/** Deepest array/inline-table nesting accepted in any TOML value. */
export const MAX_ANCHOR_TOML_DEPTH = 32;

/** Most key/value pairs accepted across the whole document. */
const MAX_ENTRIES = 4096;

/** Most section headers accepted across the whole document. */
const MAX_SECTIONS = 1024;

/** Longest advertised endpoint URL accepted. */
const MAX_ENDPOINT_LENGTH = 2048;

/**
 * A reviewed allowlist entry: the anchor's home domain. The toml origin is
 * always `https://<homeDomain>`; ports, paths, and user input never enter
 * into it.
 */
export interface AnchorTomlAllowlistEntry {
  /** Anchor home domain, e.g. "anchor.example.invalid". */
  homeDomain: string;
}

/**
 * Reviewed anchors whose stellar.toml Nyx may fetch.
 *
 * Deliberately empty for now: choosing/naming anchor partners is a
 * maintainer decision (issue #54 out of scope), and an empty allowlist
 * fails closed — {@link fetchAnchorToml} refuses every origin until a
 * reviewed entry lands here. Tests and a future registry inject their
 * own allowlist via {@link AnchorTomlDeps.allowlist}.
 */
export const ANCHOR_TOML_ALLOWLIST: readonly AnchorTomlAllowlistEntry[] = [];

/** SEP-1 `[[CURRENCIES]] status` values. */
export type AnchorCurrencyStatus = "live" | "dead" | "test" | "private";

/** SEP-1 `[[CURRENCIES]] anchor_asset_type` values. */
export type AnchorAssetType =
  "fiat" | "crypto" | "stock" | "bond" | "commodity" | "realestate" | "other";

/** One validated `[[CURRENCIES]]` entry. Omit `issuer` for native XLM. */
export interface AnchorTomlCurrency {
  code: string;
  issuer?: string;
  status?: AnchorCurrencyStatus;
  isAssetAnchored?: boolean;
  anchorAssetType?: AnchorAssetType;
}

/** The endpoint fields a toml can advertise, by their SEP-1 names. */
export type AnchorEndpointField =
  | "TRANSFER_SERVER"
  | "TRANSFER_SERVER_SEP0024"
  | "WEB_AUTH_ENDPOINT"
  | "ANCHOR_QUOTE_SERVER"
  | "KYC_SERVER";

/**
 * Something the caller must surface before trusting the document. Today
 * the only warning is an endpoint on a different origin than the toml:
 * legitimate for some anchors, but never silently trusted.
 */
export interface AnchorTomlWarning {
  kind: "cross-host-endpoint";
  /** SEP-1 field that advertised the endpoint. */
  field: AnchorEndpointField;
  /** Origin the endpoint points at (https, validated). */
  endpointOrigin: string;
  /** Origin the stellar.toml was fetched from. */
  tomlOrigin: string;
}

/** A fully validated SEP-1 anchor document. Frozen; treat as read-only. */
export interface AnchorToml {
  /** Allowlisted home domain the document belongs to. */
  homeDomain: string;
  /** `https://<homeDomain>` — the origin the document was fetched from. */
  origin: string;
  /** Verified equal to the configured network passphrase. */
  networkPassphrase: string;
  /** SEP-6 transfer server base URL (canonical https URL string). */
  transferServer?: string;
  /** SEP-24 transfer server base URL. */
  transferServerSep24?: string;
  /** SEP-10 web auth endpoint. Present only with `signingKey`. */
  webAuthEndpoint?: string;
  /** SEP-38 quote server base URL. Quotes are indicative only (draft). */
  anchorQuoteServer?: string;
  /** SEP-12 KYC server base URL; presence advertises identity checks. */
  kycServer?: string;
  /** SEP-10 server signing key (valid Stellar account). */
  signingKey?: string;
  currencies: readonly AnchorTomlCurrency[];
  /** Cross-host endpoints and anything else the caller must surface. */
  warnings: readonly AnchorTomlWarning[];
}

/**
 * Why discovery failed, discriminated by `kind`:
 *
 * - `network`: the fetch never produced a usable response (timeout,
 *   caller abort, DNS/TLS/CORS failure).
 * - `http`: the server answered, but not with a bounded 2xx document
 *   (error status, disallowed/excess redirects, oversized body).
 * - `parse`: the body is not well-formed TOML within the bounded subset
 *   (malformed, duplicate keys/sections, too deep/large, bad encoding).
 * - `validation`: well-formed TOML that Nyx must not trust (not
 *   allowlisted, passphrase mismatch, non-https endpoint, missing or
 *   invalid fields, duplicate currencies).
 *
 * `message` is safe to render as text; it never echoes document values.
 */
export type AnchorTomlError =
  | {
      kind: "network";
      code: "timeout" | "aborted" | "fetch_failed";
      message: string;
    }
  | {
      kind: "http";
      code:
        | "http_status"
        | "too_many_redirects"
        | "redirect_not_allowed"
        | "invalid_redirect"
        | "response_too_large";
      message: string;
      /** HTTP status, when the server sent one. */
      status?: number;
    }
  | {
      kind: "parse";
      code:
        | "malformed_toml"
        | "duplicate_key"
        | "duplicate_section"
        | "document_too_large"
        | "invalid_encoding";
      message: string;
      /** 1-based line where parsing failed, when known. */
      line?: number;
    }
  | {
      kind: "validation";
      code:
        | "origin_not_allowlisted"
        | "invalid_origin"
        | "passphrase_mismatch"
        | "missing_field"
        | "invalid_field"
        | "insecure_endpoint"
        | "duplicate_currency";
      message: string;
      /** SEP-1 field responsible, when one field is to blame. */
      field?: string;
    };

/** Validated document or discriminated error — never a partial model. */
export type AnchorTomlResult =
  { ok: true; toml: AnchorToml } | { ok: false; error: AnchorTomlError };

/** Options for {@link parseAnchorToml}. */
export interface ParseAnchorTomlOptions {
  /**
   * Origin the document was (or will be) fetched from, e.g.
   * "https://anchor.example.invalid". Must be a bare https origin; used
   * for the home domain and cross-host endpoint warnings.
   */
  origin: string;
  /**
   * Expected network passphrase; defaults to the configured network
   * ({@link stellarConfig}). Injectable so tests can pin testnet/mainnet.
   */
  networkPassphrase?: string;
}

/** Injectable dependencies for {@link fetchAnchorToml}; tests mock fetch. */
export interface AnchorTomlDeps {
  /** Fetch implementation; defaults to the global fetch. */
  fetchFn?: typeof fetch;
  /**
   * Allowlist to check the entry against; defaults to the shipped
   * {@link ANCHOR_TOML_ALLOWLIST}. The entry must be a member — passing
   * an entry alone never authorizes a fetch.
   */
  allowlist?: readonly AnchorTomlAllowlistEntry[];
  /** Expected network passphrase; defaults to the configured network. */
  networkPassphrase?: string;
  /** Deadline in ms; clamped to at most {@link ANCHOR_TOML_TIMEOUT_MS}×4. */
  timeoutMs?: number;
  /** Body cap in bytes; clamped to at most {@link MAX_ANCHOR_TOML_BYTES}. */
  maxBytes?: number;
  /** Redirect bound; clamped to at most {@link MAX_ANCHOR_TOML_REDIRECTS}. */
  maxRedirects?: number;
  /** Caller cancellation; combined with the internal deadline. */
  signal?: AbortSignal;
}

const ok = (toml: AnchorToml): AnchorTomlResult => ({ ok: true, toml });
const err = (error: AnchorTomlError): AnchorTomlResult => ({ ok: false, error });

/* ------------------------------------------------------------------ */
/* Host / origin validation                                            */
/* ------------------------------------------------------------------ */

const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/**
 * Validate and canonicalise an allowlist home domain, or return null.
 * Plain ASCII DNS hostname with at least one dot only: non-ASCII
 * (homograph), controls, credentials, ports, paths, underscores, IP
 * literals, and localhost are rejected, never rewritten into a
 * clean-looking domain nobody reviewed. Lowercasing and one trailing
 * dot are canonicalisation, not rewriting.
 */
export function normalizeAnchorHomeDomain(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (/[^\x21-\x7e]/.test(value)) return null; // controls, space, non-ASCII
  const domain = value.toLowerCase().replace(/\.$/, "");
  if (domain.length === 0 || domain.length > 253) return null;
  if (domain === "localhost" || domain.endsWith(".localhost")) return null;
  const labels = domain.split(".");
  if (labels.length < 2) return null;
  for (const label of labels) {
    if (label.length === 0 || label.length > 63 || !DOMAIN_LABEL.test(label)) {
      return null;
    }
  }
  // IP literals (all-numeric labels) and numeric TLDs are not home domains.
  if (labels.every((label) => /^\d+$/.test(label))) return null;
  if (!/^[a-z]{2,}$/.test(labels[labels.length - 1])) return null;
  return domain;
}

/**
 * The allowlisted entry for `homeDomain`, or null when it is not on the
 * allowlist (or not a valid home domain at all). Membership is by exact
 * canonical domain — subdomains of an allowlisted domain are not
 * implicitly allowlisted.
 */
export function findAllowlistedAnchor(
  homeDomain: string,
  allowlist: readonly AnchorTomlAllowlistEntry[] = ANCHOR_TOML_ALLOWLIST
): AnchorTomlAllowlistEntry | null {
  const wanted = normalizeAnchorHomeDomain(homeDomain);
  if (!wanted) return null;
  for (const entry of allowlist) {
    if (normalizeAnchorHomeDomain(entry.homeDomain) === wanted) {
      return { homeDomain: wanted };
    }
  }
  return null;
}

/** Parse a bare https origin; null when it is anything else. */
function parseOrigin(raw: string): { origin: string; homeDomain: string } | null {
  if (/[\s\\\u0000-\u001f\u007f]/.test(raw) || /[^\x21-\x7e]/.test(raw)) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  if (url.pathname !== "/" || url.search || url.hash) return null;
  if (url.port !== "" && url.port !== "443") return null;
  const homeDomain = normalizeAnchorHomeDomain(url.hostname);
  if (!homeDomain) return null;
  return { origin: `https://${homeDomain}`, homeDomain };
}

/* ------------------------------------------------------------------ */
/* Bounded TOML subset parser                                          */
/* ------------------------------------------------------------------ */

type RawValue =
  | { kind: "string"; value: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "other" };

type ParseCode = Extract<AnchorTomlError, { kind: "parse" }>["code"];

class TomlParseFailure extends Error {
  constructor(
    readonly code: ParseCode,
    message: string
  ) {
    super(message);
    this.name = "TomlParseFailure";
  }
}

const malformed = (message: string): TomlParseFailure =>
  new TomlParseFailure("malformed_toml", message);

/** Longest single value (after line accumulation) the parser will chew on. */
const MAX_VALUE_CHARS = 32 * 1024;
/** Most lines one value may span (multiline strings/arrays). */
const MAX_VALUE_LINES = 1024;
/** Most elements in one array / entries in one inline table. */
const MAX_VALUE_ITEMS = 4096;

/**
 * Recursive-descent parser for one TOML value. Relevant values come back
 * typed (string/boolean); everything else is validated for shape and
 * reported as `other` so unknown fields can be ignored safely. Nesting
 * depth and item counts are capped, so hostile input cannot exhaust the
 * stack or the CPU.
 */
class ValueParser {
  private pos = 0;
  /** True when more input could complete the value (unterminated). */
  incomplete = false;

  constructor(private readonly text: string) {}

  private fail(message: string, incomplete = false): never {
    this.incomplete = incomplete;
    throw malformed(message);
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
  parseTopLevel(): RawValue {
    this.skipWhitespaceAndComments(false);
    const value = this.parseValue(0);
    this.skipWhitespaceAndComments(false);
    if (this.pos < this.text.length) this.fail("trailing characters after value");
    return value;
  }

  private parseValue(depth: number): RawValue {
    if (depth > MAX_ANCHOR_TOML_DEPTH) {
      this.fail("value nested too deeply");
    }
    const ch = this.peek();
    if (ch === '"' || ch === "'") {
      return { kind: "string", value: this.parseString() };
    }
    if (ch === "[") {
      this.parseArray(depth);
      return { kind: "other" };
    }
    if (ch === "{") {
      this.parseInlineTable(depth);
      return { kind: "other" };
    }
    if (ch === "") this.fail("missing value", true);
    return this.parseScalar();
  }

  private parseString(): string {
    const quote = this.peek();
    if (this.text.startsWith(quote.repeat(3), this.pos)) {
      this.pos += 3;
      // A newline immediately after the opening delimiter is trimmed.
      if (this.text.startsWith("\r\n", this.pos)) this.pos += 2;
      else if (this.peek() === "\n" || this.peek() === "\r") this.pos += 1;
      // Closing delimiter is the last three quotes of a run of 3-5, so a
      // value may end with one or two quote characters of its own.
      let end = -1;
      let contentEnd = -1;
      for (let i = this.pos; i < this.text.length; i += 1) {
        if (this.text[i] !== quote) continue;
        let run = 0;
        while (this.text[i + run] === quote) run += 1;
        if (run >= 3) {
          contentEnd = i + run - 3;
          end = i + run;
          break;
        }
        i += run - 1;
      }
      if (end === -1) this.fail("unterminated multiline string", true);
      const raw = this.text.slice(this.pos, contentEnd);
      this.pos = end;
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

  private parseArray(depth: number): void {
    this.pos += 1; // [
    let items = 0;
    for (;;) {
      this.skipWhitespaceAndComments(true);
      if (this.peek() === "") this.fail("unterminated array", true);
      if (this.peek() === "]") {
        this.pos += 1;
        return;
      }
      items += 1;
      if (items > MAX_VALUE_ITEMS) this.fail("array has too many items");
      this.parseValue(depth + 1);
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

  private parseInlineTable(depth: number): void {
    this.pos += 1; // {
    const seen = new Set<string>();
    let items = 0;
    this.skipWhitespaceAndComments(false);
    if (this.peek() === "}") {
      this.pos += 1;
      return;
    }
    for (;;) {
      this.skipWhitespaceAndComments(false);
      if (this.peek() === "") this.fail("unterminated inline table", true);
      const segments = this.parseKeySegments();
      const key = segments.join("\0");
      for (const existing of seen) {
        if (
          existing === key ||
          existing.startsWith(`${key}\0`) ||
          key.startsWith(`${existing}\0`)
        ) {
          throw new TomlParseFailure("duplicate_key", "duplicate key in inline table");
        }
      }
      seen.add(key);
      items += 1;
      if (items > MAX_VALUE_ITEMS) this.fail("inline table has too many entries");
      this.skipWhitespaceAndComments(false);
      if (this.peek() !== "=") {
        this.fail("malformed inline table", this.peek() === "");
      }
      this.pos += 1;
      this.skipWhitespaceAndComments(false);
      this.parseValue(depth + 1);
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

  /** Dotted key segments (bare or quoted) at the cursor. */
  parseKeySegments(): string[] {
    const segments: string[] = [];
    for (;;) {
      this.skipWhitespaceAndComments(false);
      segments.push(this.parseKeySegment());
      if (segments.length > MAX_ANCHOR_TOML_DEPTH) {
        this.fail("key nested too deeply");
      }
      this.skipWhitespaceAndComments(false);
      if (this.peek() !== ".") return segments;
      this.pos += 1;
    }
  }

  /** One bare or quoted key segment; returns its literal name. */
  private parseKeySegment(): string {
    const ch = this.peek();
    if (ch === '"' || ch === "'") {
      if (this.text.startsWith(ch.repeat(3), this.pos)) {
        this.fail("multiline string as key");
      }
      return this.parseString();
    }
    const match = /^[A-Za-z0-9_-]+/.exec(this.text.slice(this.pos));
    if (!match) this.fail("malformed key", ch === "");
    this.pos += match[0].length;
    return match[0];
  }

  private parseScalar(): RawValue {
    const rest = this.text.slice(this.pos);
    const bool = /^(true|false)(?=$|[\s,\]}#])/.exec(rest);
    if (bool) {
      this.pos += bool[0].length;
      return { kind: "boolean", value: bool[1] === "true" };
    }
    // Numbers (dec/hex/oct/bin, underscores, inf/nan) and datetimes,
    // shape-checked only: Nyx reads no numeric SEP-1 field.
    const patterns = [
      /^[+-]?(?:inf|nan)(?=$|[\s,\]}#])/,
      /^[+-]?0x[0-9a-fA-F](?:_?[0-9a-fA-F])*(?=$|[\s,\]}#])/,
      /^[+-]?0o[0-7](?:_?[0-7])*(?=$|[\s,\]}#])/,
      /^[+-]?0b[01](?:_?[01])*(?=$|[\s,\]}#])/,
      /^[+-]?(?:\d(?:_?\d)*)(?:\.(?:\d(?:_?\d)*))?(?:[eE][+-]?(?:\d(?:_?\d)*))?(?=$|[\s,\]}#])/,
      /^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?(?=$|[\s,\]}#])/,
      /^\d{2}:\d{2}:\d{2}(?:\.\d+)?(?=$|[\s,\]}#])/,
    ];
    for (const pattern of patterns) {
      const match = pattern.exec(rest);
      if (match) {
        this.pos += match[0].length;
        return { kind: "other" };
      }
    }
    this.fail("malformed value");
  }

  /** Cursor position, for the line-level key/header scanners. */
  get position(): number {
    return this.pos;
  }

  /** Advance past `=`/brackets the line-level scanners have verified. */
  advance(count: number): void {
    this.pos += count;
  }

  /** Skip spaces/tabs (never newlines or comments) at the cursor. */
  skipInlineWhitespace(): void {
    while (this.peek() === " " || this.peek() === "\t") this.pos += 1;
  }

  /** Character at the cursor, or "" at end of input. */
  current(): string {
    return this.peek();
  }

  /** Require end-of-line: optional comment, then nothing. */
  expectLineEnd(): void {
    this.skipWhitespaceAndComments(false);
    if (this.pos < this.text.length) this.fail("trailing characters");
  }
}

interface RawDocument {
  top: Map<string, RawValue>;
  currencies: Map<string, RawValue>[];
}

/**
 * Parse the document structure: top-level keys, `[[CURRENCIES]]` tables,
 * and everything else validated-then-ignored. Duplicate keys (including
 * dotted-prefix redefinitions) and duplicate table headers are parse
 * failures — TOML forbids both, and guessing which value an anchor meant
 * is how lookalikes get laundered.
 */
function parseDocument(text: string): RawDocument {
  const body = text.replace(/^\ufeff/, "");
  const lines = body.split(/\r\n|\r|\n/);
  const top = new Map<string, RawValue>();
  const currencies: Map<string, RawValue>[] = [];

  type Section = "top" | "currency" | "other";
  let section: Section = "top";
  let current: Map<string, RawValue> | null = null;
  let seenKeys = new Set<string>();
  const seenTables = new Set<string>();
  const seenArrayTables = new Set<string>();
  let entries = 0;
  let sections = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const line = lines[i].trim();
    if (line === "" || line.startsWith("#")) continue;

    try {
      if (line.startsWith("[")) {
        sections += 1;
        if (sections > MAX_SECTIONS) throw malformed("too many sections");
        const isArray = line.startsWith("[[");
        const parser = new ValueParser(line);
        parser.advance(isArray ? 2 : 1);
        const segments = parser.parseKeySegments();
        parser.skipInlineWhitespace();
        const closing = isArray ? "]]" : "]";
        if (!line.startsWith(closing, parser.position)) {
          throw malformed("malformed section header");
        }
        parser.advance(closing.length);
        parser.expectLineEnd();

        const name = segments.join("\0");
        const isCurrencies = segments.length === 1 && segments[0] === "CURRENCIES";
        if (isCurrencies && !isArray) {
          throw malformed("[CURRENCIES] must be [[CURRENCIES]]");
        }
        if (isArray) {
          if (seenTables.has(name)) {
            throw new TomlParseFailure(
              "duplicate_section",
              "section defined as both table and array of tables"
            );
          }
          seenArrayTables.add(name);
        } else {
          if (seenTables.has(name) || seenArrayTables.has(name)) {
            throw new TomlParseFailure("duplicate_section", "duplicate section");
          }
          seenTables.add(name);
        }

        seenKeys = new Set();
        if (isCurrencies) {
          if (currencies.length >= MAX_ANCHOR_TOML_CURRENCIES) {
            throw malformed("too many [[CURRENCIES]] entries");
          }
          section = "currency";
          current = new Map();
          currencies.push(current);
        } else {
          section = "other";
          current = null;
        }
        continue;
      }

      // key = value, where the value may span lines (multiline string,
      // array). Accumulate lines only while the value parser reports the
      // value as incomplete, within hard line/character bounds.
      const keyParser = new ValueParser(line);
      const segments = keyParser.parseKeySegments();
      keyParser.skipInlineWhitespace();
      if (keyParser.current() !== "=") throw malformed("malformed line");
      let valueText = line.slice(keyParser.position + 1);
      let value: RawValue;
      let spanned = 0;
      for (;;) {
        const parser = new ValueParser(valueText);
        try {
          value = parser.parseTopLevel();
          break;
        } catch (error) {
          if (
            error instanceof TomlParseFailure &&
            parser.incomplete &&
            spanned < MAX_VALUE_LINES &&
            valueText.length <= MAX_VALUE_CHARS &&
            i + 1 < lines.length
          ) {
            i += 1;
            spanned += 1;
            valueText += `\n${lines[i]}`;
            continue;
          }
          throw error;
        }
      }

      entries += 1;
      if (entries > MAX_ENTRIES) throw malformed("too many entries");
      const key = segments.join("\0");
      for (const existing of seenKeys) {
        if (
          existing === key ||
          existing.startsWith(`${key}\0`) ||
          key.startsWith(`${existing}\0`)
        ) {
          throw new TomlParseFailure("duplicate_key", "duplicate key");
        }
      }
      seenKeys.add(key);

      if (segments.length === 1) {
        if (section === "top") top.set(segments[0], value);
        else if (section === "currency" && current) {
          current.set(segments[0], value);
        }
      }
      // Dotted keys and unknown sections: validated above, then ignored.
    } catch (error) {
      if (error instanceof TomlParseFailure) {
        throw Object.assign(error, { line: lineNo });
      }
      throw error;
    }
  }

  return { top, currencies };
}

/* ------------------------------------------------------------------ */
/* Semantic validation                                                 */
/* ------------------------------------------------------------------ */

type ValidationError = Extract<AnchorTomlError, { kind: "validation" }>;

const validation = (
  code: ValidationError["code"],
  message: string,
  field?: string
): AnchorTomlError => ({ kind: "validation", code, message, field });

const CURRENCY_STATUSES: readonly AnchorCurrencyStatus[] = [
  "live",
  "dead",
  "test",
  "private",
];
const ANCHOR_ASSET_TYPES: readonly AnchorAssetType[] = [
  "fiat",
  "crypto",
  "stock",
  "bond",
  "commodity",
  "realestate",
  "other",
];

/**
 * Read a relevant field as a string. Returns the value, `undefined` when
 * absent, or an error when present with the wrong type or padded with
 * whitespace (relevant values are never trimmed into validity).
 */
function stringField(
  fields: Map<string, RawValue>,
  field: string
): string | undefined | AnchorTomlError {
  const raw = fields.get(field);
  if (raw === undefined) return undefined;
  if (raw.kind !== "string") {
    return validation("invalid_field", `The anchor's ${field} must be a string.`, field);
  }
  if (raw.value !== raw.value.trim() || raw.value === "") {
    return validation("invalid_field", `The anchor's ${field} is not valid.`, field);
  }
  return raw.value;
}

const isError = (value: string | undefined | AnchorTomlError): value is AnchorTomlError =>
  typeof value === "object";

/**
 * Validate one advertised endpoint. Returns the canonical URL, or an
 * error: non-https is its own code so the UI can say exactly that.
 * Credentials, query strings, fragments, IP/localhost hosts, and
 * whitespace/control/backslash tricks are all refused.
 */
function validateEndpoint(
  raw: string,
  field: AnchorEndpointField
): URL | AnchorTomlError {
  if (raw.length > MAX_ENDPOINT_LENGTH || /[\s\\\u0000-\u001f\u007f]/.test(raw)) {
    return validation(
      "invalid_field",
      `The anchor's ${field} is not a valid URL.`,
      field
    );
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return validation(
      "invalid_field",
      `The anchor's ${field} is not a valid URL.`,
      field
    );
  }
  if (url.protocol !== "https:") {
    return validation(
      "insecure_endpoint",
      `The anchor's ${field} must use https.`,
      field
    );
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !normalizeAnchorHomeDomain(url.hostname)
  ) {
    return validation(
      "invalid_field",
      `The anchor's ${field} is not a valid https endpoint.`,
      field
    );
  }
  return url;
}

const ENDPOINT_FIELDS: readonly {
  field: AnchorEndpointField;
  property:
    | "transferServer"
    | "transferServerSep24"
    | "webAuthEndpoint"
    | "anchorQuoteServer"
    | "kycServer";
}[] = [
  { field: "TRANSFER_SERVER", property: "transferServer" },
  { field: "TRANSFER_SERVER_SEP0024", property: "transferServerSep24" },
  { field: "WEB_AUTH_ENDPOINT", property: "webAuthEndpoint" },
  { field: "ANCHOR_QUOTE_SERVER", property: "anchorQuoteServer" },
  { field: "KYC_SERVER", property: "kycServer" },
];

/**
 * Parse and validate a stellar.toml document for `options.origin`.
 *
 * Pure and synchronous: no fetch, no trust in the caller beyond the
 * origin/passphrase it pins. Fetching belongs to {@link fetchAnchorToml},
 * which is the only path that touches the network.
 */
export function parseAnchorToml(
  text: string,
  options: ParseAnchorTomlOptions
): AnchorTomlResult {
  const origin = parseOrigin(options.origin);
  if (!origin) {
    return err(
      validation("invalid_origin", "The anchor origin must be a bare https origin.")
    );
  }
  const expectedPassphrase = options.networkPassphrase ?? stellarConfig.networkPassphrase;
  if (!expectedPassphrase) {
    return err(
      validation("invalid_field", "No expected network passphrase is configured.")
    );
  }
  if (new TextEncoder().encode(text).length > MAX_ANCHOR_TOML_BYTES) {
    return err({
      kind: "parse",
      code: "document_too_large",
      message: "The anchor's stellar.toml is too large.",
    });
  }

  let doc: RawDocument;
  try {
    doc = parseDocument(text);
  } catch (error) {
    if (error instanceof TomlParseFailure) {
      const line = (error as { line?: number }).line;
      return err({
        kind: "parse",
        code: error.code,
        message:
          error.code === "duplicate_key"
            ? "The anchor's stellar.toml defines a key more than once."
            : error.code === "duplicate_section"
              ? "The anchor's stellar.toml defines a section more than once."
              : "The anchor's stellar.toml could not be parsed.",
        line,
      });
    }
    throw error;
  }

  // Network passphrase: required, and an exact match. A testnet anchor
  // serving the mainnet passphrase (or vice versa) is refused outright.
  const passphrase = stringField(doc.top, "NETWORK_PASSPHRASE");
  if (isError(passphrase)) return err(passphrase);
  if (passphrase === undefined) {
    return err(
      validation(
        "missing_field",
        "The anchor's stellar.toml does not declare a network passphrase.",
        "NETWORK_PASSPHRASE"
      )
    );
  }
  if (passphrase !== expectedPassphrase) {
    return err(
      validation(
        "passphrase_mismatch",
        "The anchor is on a different Stellar network than this wallet.",
        "NETWORK_PASSPHRASE"
      )
    );
  }

  // Endpoints: each optional, at least one required, all https.
  const endpoints: Partial<Record<(typeof ENDPOINT_FIELDS)[number]["property"], string>> =
    {};
  const warnings: AnchorTomlWarning[] = [];
  for (const { field, property } of ENDPOINT_FIELDS) {
    const raw = stringField(doc.top, field);
    if (isError(raw)) return err(raw);
    if (raw === undefined) continue;
    const url = validateEndpoint(raw, field);
    if (!(url instanceof URL)) return err(url);
    endpoints[property] = url.toString();
    if (url.origin !== origin.origin) {
      warnings.push({
        kind: "cross-host-endpoint",
        field,
        endpointOrigin: url.origin,
        tomlOrigin: origin.origin,
      });
    }
  }
  if (Object.keys(endpoints).length === 0) {
    return err(
      validation(
        "missing_field",
        "The anchor's stellar.toml does not advertise any endpoint."
      )
    );
  }

  // Signing key: required alongside WEB_AUTH_ENDPOINT (SEP-10), always
  // validated when present.
  const signingKey = stringField(doc.top, "SIGNING_KEY");
  if (isError(signingKey)) return err(signingKey);
  if (signingKey !== undefined && !isValidAddress(signingKey)) {
    return err(
      validation(
        "invalid_field",
        "The anchor's SIGNING_KEY is not a valid Stellar account.",
        "SIGNING_KEY"
      )
    );
  }
  if (endpoints.webAuthEndpoint !== undefined && signingKey === undefined) {
    return err(
      validation(
        "missing_field",
        "The anchor advertises web auth without a signing key.",
        "SIGNING_KEY"
      )
    );
  }

  // Currencies: at least one, each fully validated, no duplicates.
  if (doc.currencies.length === 0) {
    return err(
      validation(
        "missing_field",
        "The anchor's stellar.toml does not list any currencies.",
        "CURRENCIES"
      )
    );
  }
  const currencies: AnchorTomlCurrency[] = [];
  const seenCurrencies = new Set<string>();
  for (const fields of doc.currencies) {
    const code = stringField(fields, "code");
    if (isError(code)) return err(code);
    if (code === undefined) {
      return err(
        validation("missing_field", "An anchor currency is missing its code.", "code")
      );
    }
    if (!isValidAssetCode(code)) {
      return err(
        validation("invalid_field", "An anchor currency code is not valid.", "code")
      );
    }
    const issuer = stringField(fields, "issuer");
    if (isError(issuer)) return err(issuer);
    if (issuer !== undefined && !isValidIssuer(issuer)) {
      return err(
        validation(
          "invalid_field",
          "An anchor currency issuer is not a valid Stellar account.",
          "issuer"
        )
      );
    }
    if (issuer === undefined && code !== "XLM") {
      return err(
        validation("missing_field", "An anchor currency is missing its issuer.", "issuer")
      );
    }
    const status = stringField(fields, "status");
    if (isError(status)) return err(status);
    if (
      status !== undefined &&
      !CURRENCY_STATUSES.includes(status as AnchorCurrencyStatus)
    ) {
      return err(
        validation(
          "invalid_field",
          "An anchor currency status is not a SEP-1 value.",
          "status"
        )
      );
    }
    const anchoredRaw = fields.get("is_asset_anchored");
    if (anchoredRaw !== undefined && anchoredRaw.kind !== "boolean") {
      return err(
        validation(
          "invalid_field",
          "An anchor currency's is_asset_anchored must be true or false.",
          "is_asset_anchored"
        )
      );
    }
    const isAssetAnchored =
      anchoredRaw?.kind === "boolean" ? anchoredRaw.value : undefined;
    const anchorAssetType = stringField(fields, "anchor_asset_type");
    if (isError(anchorAssetType)) return err(anchorAssetType);
    if (
      anchorAssetType !== undefined &&
      !ANCHOR_ASSET_TYPES.includes(anchorAssetType as AnchorAssetType)
    ) {
      return err(
        validation(
          "invalid_field",
          "An anchor currency's anchor_asset_type is not a SEP-1 value.",
          "anchor_asset_type"
        )
      );
    }
    if (isAssetAnchored === true && anchorAssetType === undefined) {
      return err(
        validation(
          "missing_field",
          "An anchored currency does not declare its anchor_asset_type.",
          "anchor_asset_type"
        )
      );
    }

    const identity = `${code}\0${issuer ?? ""}`;
    if (seenCurrencies.has(identity)) {
      return err(
        validation(
          "duplicate_currency",
          "The anchor's stellar.toml lists a currency more than once.",
          "CURRENCIES"
        )
      );
    }
    seenCurrencies.add(identity);
    currencies.push(
      Object.freeze({
        code,
        ...(issuer !== undefined ? { issuer } : {}),
        ...(status !== undefined ? { status: status as AnchorCurrencyStatus } : {}),
        ...(isAssetAnchored !== undefined ? { isAssetAnchored } : {}),
        ...(anchorAssetType !== undefined
          ? { anchorAssetType: anchorAssetType as AnchorAssetType }
          : {}),
      })
    );
  }

  return ok(
    Object.freeze({
      homeDomain: origin.homeDomain,
      origin: origin.origin,
      networkPassphrase: passphrase,
      ...endpoints,
      ...(signingKey !== undefined ? { signingKey } : {}),
      currencies: Object.freeze(currencies),
      warnings: Object.freeze(warnings),
    })
  );
}

/* ------------------------------------------------------------------ */
/* Bounded allowlist-only fetch                                        */
/* ------------------------------------------------------------------ */

class FetchFailure extends Error {
  constructor(readonly error: AnchorTomlError) {
    super(error.message);
    this.name = "FetchFailure";
  }
}

const clamp = (value: number | undefined, fallback: number, max: number): number => {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(0, Math.floor(value)));
};

/** Race a promise against the deadline; the loser is swallowed. */
function withDeadline<T>(promise: Promise<T>, deadline: Promise<never>): Promise<T> {
  promise.catch(() => undefined);
  return Promise.race([promise, deadline]);
}

/**
 * Read a response body under the byte cap while streaming. The declared
 * content-length is only a fast path — the streaming count is the cap,
 * so a lying or absent header cannot smuggle an oversized body through.
 */
async function readBoundedBody(
  response: Response,
  maxBytes: number
): Promise<Uint8Array> {
  const tooLarge = (): FetchFailure =>
    new FetchFailure({
      kind: "http",
      code: "response_too_large",
      message: "The anchor's stellar.toml is too large.",
      status: response.status,
    });
  const declared = Number(response.headers?.get?.("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel?.().catch(() => undefined);
    throw tooLarge();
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
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw tooLarge();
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
    return merged;
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > maxBytes) throw tooLarge();
  return bytes;
}

/**
 * Fetch and validate the stellar.toml for an allowlisted anchor.
 *
 * The entry is checked against the allowlist (shipped by default,
 * injectable for tests/registry) before any network traffic: an entry
 * that is not a member — however it was constructed — is refused, so
 * this can never fetch a user-typed URL. Redirects stay on the exact
 * allowlisted host, one deadline covers hops plus body streaming, and
 * the body is size-capped while streaming.
 */
export async function fetchAnchorToml(
  entry: AnchorTomlAllowlistEntry,
  deps: AnchorTomlDeps = {}
): Promise<AnchorTomlResult> {
  const allowlisted = findAllowlistedAnchor(
    entry?.homeDomain ?? "",
    deps.allowlist ?? ANCHOR_TOML_ALLOWLIST
  );
  if (!allowlisted) {
    const invalid = normalizeAnchorHomeDomain(entry?.homeDomain) === null;
    return err(
      validation(
        invalid ? "invalid_origin" : "origin_not_allowlisted",
        invalid
          ? "The anchor home domain is not valid."
          : "This anchor is not on Nyx's allowlist."
      )
    );
  }
  const homeDomain = allowlisted.homeDomain;
  const origin = `https://${homeDomain}`;
  const fetchFn = deps.fetchFn ?? fetch;
  const timeoutMs = clamp(
    deps.timeoutMs,
    ANCHOR_TOML_TIMEOUT_MS,
    ANCHOR_TOML_TIMEOUT_MS * 4
  );
  const maxBytes = clamp(deps.maxBytes, MAX_ANCHOR_TOML_BYTES, MAX_ANCHOR_TOML_BYTES);
  const maxRedirects = clamp(
    deps.maxRedirects,
    MAX_ANCHOR_TOML_REDIRECTS,
    MAX_ANCHOR_TOML_REDIRECTS
  );

  const controller = new AbortController();
  let timedOut = false;
  let callerAborted = false;
  const onCallerAbort = () => {
    callerAborted = true;
    controller.abort();
  };
  if (deps.signal?.aborted) {
    return err({
      kind: "network",
      code: "aborted",
      message: "Loading the anchor was cancelled.",
    });
  }
  deps.signal?.addEventListener("abort", onCallerAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(
        new FetchFailure({
          kind: "network",
          code: "timeout",
          message: "The anchor took too long to respond. Try again.",
        })
      );
    }, timeoutMs);
  });
  deadline.catch(() => undefined);

  try {
    let current = `${origin}${ANCHOR_TOML_PATH}`;
    for (let hop = 0; ; hop += 1) {
      // Validate before fetching: the initial URL and every redirect
      // target must stay https on the exact allowlisted host.
      let parsed: URL;
      try {
        parsed = new URL(current);
      } catch {
        throw new FetchFailure({
          kind: "http",
          code: "invalid_redirect",
          message: "The anchor redirected to an invalid address.",
        });
      }
      if (
        parsed.protocol !== "https:" ||
        parsed.hostname !== homeDomain ||
        parsed.username ||
        parsed.password ||
        (parsed.port !== "" && parsed.port !== "443")
      ) {
        throw new FetchFailure({
          kind: "http",
          code: "redirect_not_allowed",
          message: "The anchor redirected away from its allowlisted domain.",
        });
      }

      const response = await withDeadline(
        fetchFn(current, {
          method: "GET",
          headers: { Accept: "text/plain, application/toml, */*;q=0.1" },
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
        throw new FetchFailure({
          kind: "http",
          code: "redirect_not_allowed",
          message: "The anchor redirected in a way Nyx cannot verify.",
        });
      }
      // If the platform reports a final URL, it must still be ours.
      if (response.url) {
        let finalUrl: URL | null = null;
        try {
          finalUrl = new URL(response.url);
        } catch {
          finalUrl = null;
        }
        if (
          !finalUrl ||
          finalUrl.protocol !== "https:" ||
          finalUrl.hostname !== homeDomain
        ) {
          throw new FetchFailure({
            kind: "http",
            code: "redirect_not_allowed",
            message: "The anchor redirected away from its allowlisted domain.",
          });
        }
      }

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers?.get?.("location");
        await response.body?.cancel?.().catch(() => undefined);
        if (!location) {
          throw new FetchFailure({
            kind: "http",
            code: "invalid_redirect",
            message: "The anchor sent an invalid redirect.",
            status: response.status,
          });
        }
        if (hop >= maxRedirects) {
          throw new FetchFailure({
            kind: "http",
            code: "too_many_redirects",
            message: "The anchor redirected too many times.",
            status: response.status,
          });
        }
        try {
          current = new URL(location, current).toString();
        } catch {
          throw new FetchFailure({
            kind: "http",
            code: "invalid_redirect",
            message: "The anchor sent an invalid redirect.",
            status: response.status,
          });
        }
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        await response.body?.cancel?.().catch(() => undefined);
        throw new FetchFailure({
          kind: "http",
          code: "http_status",
          message: "The anchor could not be reached. Try again later.",
          status: response.status,
        });
      }

      const bytes = await withDeadline(readBoundedBody(response, maxBytes), deadline);
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        return err({
          kind: "parse",
          code: "invalid_encoding",
          message: "The anchor's stellar.toml is not valid UTF-8.",
        });
      }
      return parseAnchorToml(text, {
        origin,
        networkPassphrase: deps.networkPassphrase,
      });
    }
  } catch (error) {
    if (error instanceof FetchFailure) return err(error.error);
    if (timedOut) {
      return err({
        kind: "network",
        code: "timeout",
        message: "The anchor took too long to respond. Try again.",
      });
    }
    if (callerAborted || deps.signal?.aborted) {
      return err({
        kind: "network",
        code: "aborted",
        message: "Loading the anchor was cancelled.",
      });
    }
    // DNS/TLS/CORS/connection failure. The underlying message may embed
    // the URL or platform detail, so it is never surfaced.
    return err({
      kind: "network",
      code: "fetch_failed",
      message: "Could not reach the anchor. Check your connection and try again.",
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    deps.signal?.removeEventListener("abort", onCallerAbort);
  }
}
