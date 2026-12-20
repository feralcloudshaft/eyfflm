// free signals: https://194-242-56-10.sslip.io/m/gh
/**
 * SEP-7 URI parsing prototype (#67): `web+stellar:tx` and `web+stellar:pay`.
 *
 * Design: docs/adr/0006-signing-api.md. No SEP-7 code existed in the repo
 * before this module — `lib/qr/scan-payload.ts` only rejects `web+stellar:`
 * QR payloads, and it keeps doing so; this parser is for a future explicit
 * "open signing link" entry point, not for the send-destination scanner.
 *
 * Parsing is strict and purely structural: it never builds, signs, or
 * submits anything, and it never trusts the link. In particular:
 *
 * - `origin_domain` is an unverified claim. SEP-7 signature verification
 *   (`signature` parameter against the domain's stellar.toml signing key)
 *   is not implemented here, so a parsed origin domain must be shown as
 *   unverified in the review screen, never as an identity.
 * - `network_passphrase` defaults to the *public* network in SEP-7 when
 *   absent. Nyx is testnet-first, so the adapter below refuses to guess:
 *   a tx link without an explicit passphrase cannot become a signing
 *   request, and one naming another network fails the queue's binding
 *   check as `network_mismatch`.
 * - `callback` URLs are validated (https, no embedded credentials) but
 *   never called by this prototype; posting a signed XDR to a callback is
 *   part of the future live transport and needs its own maintainer review.
 */

import {
  isValidAddress,
  isValidAmount,
  isValidAssetCode,
  isValidIssuer,
  isValidMemo,
} from "../stellar/validation";
import { SIGNING_API_VERSION, type SigningRequest } from "./signing-api";

/** SEP-7 caps the human-readable `msg` at 300 characters. */
export const SEP7_MAX_MSG_LENGTH = 300;
/** Bound the whole URI so a pasted blob cannot pin unbounded memory. */
export const SEP7_MAX_URI_LENGTH = 16_384;

export interface Sep7TxRequest {
  kind: "tx";
  /** Unsigned transaction envelope XDR (base64), exactly as supplied. */
  xdr: string;
  /** Explicit passphrase from the link; absent means "SEP-7 default public". */
  networkPassphrase?: string;
  callbackUrl?: string;
  msg?: string;
  /** Unverified claim only — see module doc. Never an identity. */
  originDomain?: string;
  /** True when a `signature` parameter was present (and not verified). */
  hasUnverifiedSignature: boolean;
}

export interface Sep7PayRequest {
  kind: "pay";
  destination: string;
  amount?: string;
  assetCode?: string;
  assetIssuer?: string;
  memo?: string;
  memoType?: "MEMO_TEXT" | "MEMO_ID" | "MEMO_HASH" | "MEMO_RETURN";
  callbackUrl?: string;
  msg?: string;
  originDomain?: string;
  hasUnverifiedSignature: boolean;
}

export type Sep7Request = Sep7TxRequest | Sep7PayRequest;

export type Sep7ParseResult =
  { ok: true; request: Sep7Request; warnings: string[] } | { ok: false; reason: string };

const TX_PARAMS = new Set([
  "xdr",
  "network_passphrase",
  "callback",
  "msg",
  "origin_domain",
  "signature",
]);
const PAY_PARAMS = new Set([
  "destination",
  "amount",
  "asset_code",
  "asset_issuer",
  "memo",
  "memo_type",
  "callback",
  "msg",
  "origin_domain",
  "signature",
]);

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const DOMAIN_PATTERN =
  /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

function fail(reason: string): Sep7ParseResult {
  return { ok: false, reason };
}

/** Validate a SEP-7 `callback=url:<url>` value; returns the URL or null. */
function parseCallback(raw: string): string | null {
  if (!raw.startsWith("url:")) return null;
  let url: URL;
  try {
    url = new URL(raw.slice("url:".length));
  } catch {
    return null;
  }
  const isLoopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback)) {
    return null;
  }
  if (url.username !== "" || url.password !== "") return null;
  return url.toString();
}

interface CommonFields {
  callbackUrl?: string;
  msg?: string;
  originDomain?: string;
  hasUnverifiedSignature: boolean;
}

function parseCommon(
  params: URLSearchParams,
  warnings: string[]
): CommonFields | { error: string } {
  const common: CommonFields = { hasUnverifiedSignature: false };

  const callback = params.get("callback");
  if (callback !== null) {
    const parsed = parseCallback(callback);
    if (parsed === null) {
      return { error: "callback must be url: followed by an https URL." };
    }
    common.callbackUrl = parsed;
  }

  const msg = params.get("msg");
  if (msg !== null) {
    if (msg.length > SEP7_MAX_MSG_LENGTH) {
      return { error: `msg exceeds ${SEP7_MAX_MSG_LENGTH} characters.` };
    }
    common.msg = msg;
  }

  const originDomain = params.get("origin_domain");
  if (originDomain !== null) {
    if (!DOMAIN_PATTERN.test(originDomain)) {
      return { error: "origin_domain is not a valid domain name." };
    }
    common.originDomain = originDomain.toLowerCase();
    warnings.push(
      "origin_domain is unverified: SEP-7 signature checking is not implemented."
    );
  }

  if (params.has("signature")) {
    common.hasUnverifiedSignature = true;
    warnings.push("A SEP-7 signature was present but was not verified.");
  }
  return common;
}

/**
 * Parse a `web+stellar:` URI. Unknown parameters are reported as warnings
 * (SEP-7 is extensible) rather than silently dropped or hard-rejected;
 * duplicate parameters are rejected, because two values for one field is
 * exactly how a review screen and a signer end up looking at different
 * requests.
 */
export function parseSep7Uri(uri: string): Sep7ParseResult {
  if (typeof uri !== "string" || uri.trim() === "") {
    return fail("SEP-7 URI is empty.");
  }
  if (uri.length > SEP7_MAX_URI_LENGTH) return fail("SEP-7 URI is too long.");

  const match = /^web\+stellar:(tx|pay)(?:\?(.*))?$/i.exec(uri.trim());
  if (!match) {
    return fail("Not a supported SEP-7 URI (expected web+stellar:tx or :pay).");
  }
  const operation = match[1].toLowerCase();
  const params = new URLSearchParams(match[2] ?? "");

  const seen = new Set<string>();
  for (const key of params.keys()) {
    if (seen.has(key)) return fail(`Duplicate SEP-7 parameter: ${key}.`);
    seen.add(key);
  }

  const known = operation === "tx" ? TX_PARAMS : PAY_PARAMS;
  const warnings: string[] = [];
  for (const key of seen) {
    if (!known.has(key)) warnings.push(`Unknown SEP-7 parameter ignored: ${key}.`);
  }

  const common = parseCommon(params, warnings);
  if ("error" in common) return fail(common.error);

  if (operation === "tx") {
    const xdr = params.get("xdr");
    if (!xdr || !BASE64_PATTERN.test(xdr)) {
      return fail("SEP-7 tx link needs a base64 xdr parameter.");
    }
    const networkPassphrase = params.get("network_passphrase") ?? undefined;
    if (
      networkPassphrase !== undefined &&
      (networkPassphrase.trim() === "" || networkPassphrase.length > 128)
    ) {
      return fail("network_passphrase is malformed.");
    }
    if (networkPassphrase === undefined) {
      warnings.push(
        "No network_passphrase: SEP-7 defaults to the public network, " +
          "so this link cannot be signed by a testnet wallet as-is."
      );
    }
    return {
      ok: true,
      warnings,
      request: { kind: "tx", xdr, networkPassphrase, ...common },
    };
  }

  const destination = params.get("destination");
  if (!destination || !isValidAddress(destination)) {
    return fail("SEP-7 pay link needs a valid destination account (G…).");
  }
  const amount = params.get("amount") ?? undefined;
  if (amount !== undefined && !isValidAmount(amount)) {
    return fail("amount must be a positive decimal with at most 7 places.");
  }
  const assetCode = params.get("asset_code") ?? undefined;
  const assetIssuer = params.get("asset_issuer") ?? undefined;
  if ((assetCode === undefined) !== (assetIssuer === undefined)) {
    return fail("asset_code and asset_issuer must be given together.");
  }
  if (assetCode !== undefined && !isValidAssetCode(assetCode)) {
    return fail("asset_code is malformed.");
  }
  if (assetIssuer !== undefined && !isValidIssuer(assetIssuer)) {
    return fail("asset_issuer must be a valid account (G…).");
  }
  const memo = params.get("memo") ?? undefined;
  const memoTypeRaw = params.get("memo_type") ?? undefined;
  const memoTypes = ["MEMO_TEXT", "MEMO_ID", "MEMO_HASH", "MEMO_RETURN"] as const;
  const memoType = memoTypes.find((candidate) => candidate === memoTypeRaw);
  if (memoTypeRaw !== undefined && memoType === undefined) {
    return fail("memo_type is not a SEP-7 memo type.");
  }
  if (memo !== undefined && (memoType === undefined || memoType === "MEMO_TEXT")) {
    if (!isValidMemo(memo)) return fail("memo text exceeds 28 bytes.");
  }
  if (memo !== undefined && memoType === "MEMO_ID" && !/^\d+$/.test(memo)) {
    return fail("MEMO_ID memo must be an unsigned integer.");
  }

  return {
    ok: true,
    warnings,
    request: {
      kind: "pay",
      destination,
      amount,
      assetCode,
      assetIssuer,
      memo,
      memoType,
      ...common,
    },
  };
}

/** True when the string claims the SEP-7 scheme (supported or not). */
export function isSep7Uri(value: string): boolean {
  return /^web\+stellar:/i.test(value.trim());
}

/**
 * Adapt a parsed SEP-7 tx link into a signing-API request for the queue.
 * Origin is null (links have none) and the caller supplies the id and
 * expiry, so the link itself cannot dictate how long the prompt lives.
 *
 * Returns null for pay links — turning a payment request into a transaction
 * is transaction building, which is maintainer-only — and for tx links
 * without an explicit network passphrase (see module doc).
 */
export function sep7TxToSigningRequest(
  request: Sep7Request,
  options: { id: string; expiresAt: number; account?: string }
): SigningRequest | null {
  if (request.kind !== "tx") return null;
  if (request.networkPassphrase === undefined) return null;
  return {
    version: SIGNING_API_VERSION,
    id: options.id,
    origin: null,
    expiresAt: options.expiresAt,
    method: "signTransaction",
    params: {
      xdr: request.xdr,
      networkPassphrase: request.networkPassphrase,
      account: options.account,
    },
  };
}
