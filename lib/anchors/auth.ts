// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
import { Keypair, Transaction } from "@stellar/stellar-sdk";

import { redactSensitive } from "../errors";
import { stellarConfig } from "../stellar/config";
import { isValidAddress } from "../stellar/validation";
import {
  isUnlocked,
  signTransactionXdr,
  subscribeSession,
  WalletLockedError,
} from "../wallet/wallet";

/**
 * SEP-10 web authentication for anchors (issues #56, #57).
 *
 * Nyx is a client only: the anchor's WEB_AUTH_ENDPOINT issues a challenge
 * transaction, Nyx validates it field-by-field, signs it through the
 * existing unlocked-session path (`signTransactionXdr` — secret keys stay
 * confined to `lib/wallet/`), and exchanges the signed challenge for a JWT.
 * Tokens live in memory only ({@link Sep10TokenCache}), keyed by anchor
 * origin + account, honour `exp`, and are dropped when the wallet locks.
 * Nothing here persists or logs a token or a challenge XDR.
 *
 * Nothing here trusts the anchor: the endpoint, home domain, and server
 * signing key all come from a reviewed allowlist entry (see
 * `AnchorConfig` in `./sep24`), never from user input or from a
 * stellar.toml fetched at runtime. A challenge that does not match the
 * allowlisted values exactly is refused *before* signing — signing an
 * attacker-supplied transaction is the whole attack this module prevents.
 */

/** The SEP-10 slice of an allowlisted anchor configuration. */
export interface Sep10AnchorConfig {
  /** Anchor home domain, e.g. "anchor.example". Matched against the challenge. */
  homeDomain: string;
  /** WEB_AUTH_ENDPOINT from the anchor's stellar.toml, allowlisted by review. */
  webAuthEndpoint: string;
  /** SIGNING_KEY from the anchor's stellar.toml: the challenge tx source. */
  signingKey: string;
}

/** Signs an unsigned XDR and returns the signed XDR. Defaults to the session. */
export type ChallengeSigner = (xdr: string) => string | Promise<string>;

/** What the user is shown before any challenge is signed. */
export interface Sep10Confirmation {
  /** Allowlisted anchor home domain the challenge is for. */
  homeDomain: string;
  /** Plain-language purpose, e.g. authenticating for deposit/withdraw. */
  purpose: string;
  /** Account that will sign. */
  account: string;
}

/** Injectable dependencies, so tests never touch the network or a real key. */
export interface Sep10Deps {
  fetchFn?: typeof fetch;
  sign?: ChallengeSigner;
  /** Expected network passphrase; defaults to the configured network. */
  networkPassphrase?: string;
  /** Clock override (ms since epoch) for timebounds checks in tests. */
  now?: () => number;
  signal?: AbortSignal;
  /**
   * Explicit user confirmation, called with the anchor domain and purpose
   * after the challenge validates and before signing. Returning false (or
   * throwing) refuses: nothing is signed. Callers that already showed an
   * equivalent confirmation step may omit it, but the anchor flow passes
   * one so signing is never a surprise.
   */
  confirm?: (info: Sep10Confirmation) => boolean | Promise<boolean>;
  /** Purpose shown to the user; defaults to a generic authentication line. */
  purpose?: string;
  /** Token cache to read/store through; defaults to the shared cache. */
  tokenCache?: Sep10TokenCache;
  /** Set false to bypass the token cache entirely (always re-authenticate). */
  useTokenCache?: boolean;
}

/** Anchor/auth failure with a message that is safe to render as text. */
export class AnchorAuthError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(safeAnchorText(message));
    this.name = "AnchorAuthError";
    this.code = code;
  }
}

/**
 * Make anchor-supplied text safe to display: strip markup/control
 * characters, redact secret-shaped values, and cap the length. Anchor
 * error strings are untrusted input and are only ever rendered as text.
 */
export function safeAnchorText(text: string, maxLength = 300): string {
  const cleaned = redactSensitive(text.replace(/[<>\u0000-\u001f\u007f]/g, " "))
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 1)}…` : cleaned;
}

/** https everywhere; plain http only for loopback (local test anchors). */
export function isSafeAnchorUrl(url: URL): boolean {
  if (url.protocol === "https:") return true;
  return (
    url.protocol === "http:" &&
    (url.hostname === "localhost" ||
      url.hostname === "127.0.0.1" ||
      url.hostname === "[::1]")
  );
}

function parseEndpoint(raw: string, label: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AnchorAuthError(
      "invalid_config",
      `The anchor ${label} is not a valid URL.`
    );
  }
  if (!isSafeAnchorUrl(url) || url.username || url.password) {
    throw new AnchorAuthError(
      "invalid_config",
      `The anchor ${label} must be an https URL without embedded credentials.`
    );
  }
  return url;
}

/** Validate the SEP-10 slice of an allowlist entry; returns parsed endpoint. */
export function validateSep10Config(config: Sep10AnchorConfig): URL {
  if (
    !/^[a-z0-9.-]+$/i.test(config.homeDomain.trim()) ||
    config.homeDomain.includes("..")
  ) {
    throw new AnchorAuthError("invalid_config", "The anchor home domain is not valid.");
  }
  if (!isValidAddress(config.signingKey)) {
    throw new AnchorAuthError(
      "invalid_config",
      "The anchor signing key is not a valid Stellar account."
    );
  }
  return parseEndpoint(config.webAuthEndpoint, "web auth endpoint");
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new AnchorAuthError(
      "invalid_response",
      "The anchor returned a response Nyx could not read."
    );
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new AnchorAuthError(
      "invalid_response",
      "The anchor returned a response Nyx could not read."
    );
  }
  return body as Record<string, unknown>;
}

function anchorErrorFrom(
  body: Record<string, unknown>,
  fallback: string
): AnchorAuthError {
  const raw = typeof body.error === "string" ? body.error : "";
  const message = safeAnchorText(raw);
  return new AnchorAuthError("anchor_error", message || fallback);
}

/** Clock-skew tolerance (seconds) applied to challenge start / token expiry. */
export const CLOCK_SKEW_SECONDS = 60;

/** Longest challenge validity window Nyx will sign, in seconds (1 hour). */
export const MAX_CHALLENGE_LIFETIME_SECONDS = 3600;

/** Decoded JWT claims Nyx inspects. Never trusted for authorisation. */
export interface Sep10TokenClaims {
  /** Subject: the account (optionally `account:memo`) the token is for. */
  sub?: string;
  /** Expiry, seconds since epoch. */
  exp?: number;
  iss?: string;
  /** Issued-at, seconds since epoch. */
  iat?: number;
}

/**
 * Decode a JWT payload without verifying it. Nyx cannot verify an
 * anchor's JWT signature (that is the anchor's job on each API call);
 * claims are read only to honour expiry and to refuse a token issued for
 * a different account than the one that just authenticated.
 */
export function decodeTokenClaims(token: string): Sep10TokenClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const json = new TextDecoder().decode(
      Uint8Array.from(atob(padded), (c) => c.charCodeAt(0))
    );
    const claims = JSON.parse(json) as Record<string, unknown>;
    return {
      sub: typeof claims.sub === "string" ? claims.sub : undefined,
      exp: typeof claims.exp === "number" ? claims.exp : undefined,
      iss: typeof claims.iss === "string" ? claims.iss : undefined,
      iat: typeof claims.iat === "number" ? claims.iat : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * In-memory SEP-10 token cache, keyed by anchor origin + account.
 *
 * Memory only: nothing is written to storage, and {@link clear} runs when
 * the wallet locks (wired via `subscribeSession` for the shared cache).
 * A token is handed out only while unexpired (with a small skew margin
 * so a token cannot die mid-request); network switches cannot leak a
 * token across anchors because the origin is part of the key and the
 * allowlist pins endpoints per network.
 */
export class Sep10TokenCache {
  private readonly tokens = new Map<string, { token: string; exp: number }>();

  private key(origin: string, account: string): string {
    return `${origin}\n${account}`;
  }

  get(origin: string, account: string, nowMs: number = Date.now()): string | null {
    const entry = this.tokens.get(this.key(origin, account));
    if (!entry) return null;
    if (Math.floor(nowMs / 1000) + CLOCK_SKEW_SECONDS >= entry.exp) {
      this.tokens.delete(this.key(origin, account));
      return null;
    }
    return entry.token;
  }

  set(origin: string, account: string, token: string, exp: number): void {
    this.tokens.set(this.key(origin, account), { token, exp });
  }

  /** Drop every cached token (wallet lock, account switch, network switch). */
  clear(): void {
    this.tokens.clear();
  }

  /** Number of cached tokens; for tests/diagnostics, never the tokens. */
  get size(): number {
    return this.tokens.size;
  }
}

/** Shared cache for the app; cleared automatically when the wallet locks. */
export const sharedSep10TokenCache = new Sep10TokenCache();

let lockWatcherAttached = false;
function watchForLock(): void {
  if (lockWatcherAttached) return;
  lockWatcherAttached = true;
  subscribeSession(() => {
    if (!isUnlocked()) sharedSep10TokenCache.clear();
  });
}

/**
 * Validate a SEP-10 challenge transaction before it is signed.
 *
 * Checks (SEP-10 "Challenge transaction" + client verification steps):
 * source is the allowlisted signing key, sequence is 0, no memo, timebounds
 * cover now, first operation is the `<home_domain> auth` ManageData from the
 * client account carrying a base64 nonce, any further operations are
 * server-sourced ManageData (`web_auth_domain` must match the endpoint
 * host; `client_domain` is refused because Nyx does not send one), and the
 * single existing signature verifies against the signing key.
 *
 * @throws {AnchorAuthError} On any mismatch. Never sign on failure.
 */
export function validateChallengeTx(
  xdr: string,
  config: Sep10AnchorConfig,
  account: string,
  deps: Pick<Sep10Deps, "networkPassphrase" | "now"> = {}
): Transaction {
  const endpoint = validateSep10Config(config);
  if (!isValidAddress(account)) {
    throw new AnchorAuthError("invalid_account", "Unlock a valid wallet account first.");
  }
  const passphrase = deps.networkPassphrase ?? stellarConfig.networkPassphrase;
  let tx: Transaction;
  try {
    tx = new Transaction(xdr, passphrase);
  } catch {
    throw new AnchorAuthError(
      "invalid_challenge",
      "The anchor sent an authentication challenge Nyx could not parse. Nothing was signed."
    );
  }
  const refuse = (detail: string, code = "invalid_challenge"): never => {
    throw new AnchorAuthError(
      code,
      `The anchor's authentication challenge failed verification (${detail}). Nothing was signed.`
    );
  };

  if (tx.source !== config.signingKey) refuse("unexpected source account");
  if (tx.sequence !== "0") refuse("sequence is not 0");
  if (tx.memo.type !== "none") refuse("unexpected memo");

  const nowSeconds = Math.floor((deps.now?.() ?? Date.now()) / 1000);
  const minTime = Number(tx.timeBounds?.minTime ?? 0);
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
  if (!maxTime || nowSeconds > maxTime) {
    refuse("challenge has expired", "challenge_expired");
  }
  // Bounded clock-skew tolerance on the start bound only (60s); expiry is
  // strict. A challenge valid far into the future is refused outright:
  // SEP-10 challenges are short-lived (minutes), and a long window would
  // let a captured signed challenge be replayed long after the user
  // approved it. One hour is already generous headroom over spec practice.
  if (minTime && nowSeconds + CLOCK_SKEW_SECONDS < minTime) {
    refuse("challenge is not yet valid");
  }
  if (minTime && minTime > maxTime) refuse("challenge timebounds are inverted");
  if (maxTime - nowSeconds > MAX_CHALLENGE_LIFETIME_SECONDS) {
    refuse("challenge timebounds are implausibly far in the future");
  }

  type ManageDataOp = Extract<(typeof tx.operations)[number], { type: "manageData" }>;
  const operations = tx.operations as ManageDataOp[];
  if (operations.length === 0) refuse("no operations");
  const [first, ...rest] = operations;
  if (first.type !== "manageData") refuse("first operation is not ManageData");
  if (first.source !== account) refuse("first operation is not from your account");
  if (first.name !== `${config.homeDomain} auth`) refuse("unexpected home domain");
  const nonce = first.value ? new TextDecoder().decode(first.value) : "";
  // SEP-10 nonce: base64-encoded 48 random bytes => exactly 64 base64
  // characters with no padding (a padded 63-char value is only 47 bytes).
  if (!/^[A-Za-z0-9+/]{64}$/.test(nonce)) {
    refuse("malformed challenge nonce");
  }

  let sawWebAuthDomain = false;
  for (const op of rest) {
    if (op.type !== "manageData") refuse("unexpected extra operation");
    if (op.name === "client_domain") {
      refuse("unexpected client_domain operation");
    }
    if (op.source !== config.signingKey) refuse("extra operation is not from the anchor");
    if (op.name === "web_auth_domain") {
      // Exactly one binding operation: a duplicate could make different
      // verifiers read different hosts from the same challenge.
      if (sawWebAuthDomain) refuse("duplicate web_auth_domain operation");
      sawWebAuthDomain = true;
      if (!op.value || new TextDecoder().decode(op.value) !== endpoint.hostname) {
        refuse("web_auth_domain does not match the allowlisted endpoint");
      }
    }
  }
  // SEP-10 servers must include web_auth_domain; its absence means we cannot
  // bind this challenge to the endpoint we are about to POST it back to.
  if (!sawWebAuthDomain) refuse("missing web_auth_domain operation");

  if (tx.signatures.length !== 1) refuse("expected exactly one server signature");
  const serverKey = Keypair.fromPublicKey(config.signingKey);
  const [signature] = tx.signatures;
  let verified = false;
  try {
    verified = serverKey.verify(tx.hash(), signature.signature);
  } catch {
    verified = false;
  }
  if (!verified) refuse("server signature does not verify");

  return tx;
}

/**
 * Run SEP-10 for `account` against an allowlisted anchor and return the JWT.
 *
 * Cached-token fast path first (memory only, expiry honoured). Otherwise:
 * GET challenge -> validate -> user confirmation (domain + purpose) ->
 * sign via the session (or injected signer) -> POST signed challenge ->
 * verify the token's subject/expiry -> cache in memory and return it.
 * An expired challenge is re-fetched exactly once; a second expiry, a
 * declined confirmation, or a locked wallet all fail with typed errors
 * and nothing signed. Anchor 4xx/5xx surface as `anchor_error` with safe
 * text. Tokens and XDRs never appear in errors or logs.
 */
export async function authenticateWithAnchor(
  config: Sep10AnchorConfig,
  account: string,
  deps: Sep10Deps = {}
): Promise<string> {
  const endpoint = validateSep10Config(config);
  if (!isValidAddress(account)) {
    throw new AnchorAuthError("invalid_account", "Unlock a valid wallet account first.");
  }
  const fetchFn = deps.fetchFn ?? fetch;
  const passphrase = deps.networkPassphrase ?? stellarConfig.networkPassphrase;
  const cache =
    deps.useTokenCache === false ? null : (deps.tokenCache ?? sharedSep10TokenCache);
  if (cache === sharedSep10TokenCache) watchForLock();
  const nowMs = () => deps.now?.() ?? Date.now();

  const cached = cache?.get(endpoint.origin, account, nowMs());
  if (cached) return cached;

  const fetchChallenge = async (): Promise<string> => {
    const challengeUrl = new URL(endpoint.toString());
    challengeUrl.searchParams.set("account", account);
    challengeUrl.searchParams.set("home_domain", config.homeDomain);
    let challengeResponse: Response;
    try {
      challengeResponse = await fetchFn(challengeUrl.toString(), {
        method: "GET",
        headers: { Accept: "application/json" },
        // Never follow a redirect away from the allowlisted auth endpoint.
        redirect: "error",
        signal: deps.signal,
      });
    } catch {
      throw new AnchorAuthError(
        "network",
        "Nyx could not reach the anchor to start authentication. Check your connection and try again."
      );
    }
    const challengeBody = await readJson(challengeResponse);
    if (!challengeResponse.ok) {
      throw anchorErrorFrom(challengeBody, "The anchor refused to start authentication.");
    }
    const challengeXdr =
      typeof challengeBody.transaction === "string" ? challengeBody.transaction : "";
    if (!challengeXdr) {
      throw new AnchorAuthError(
        "invalid_response",
        "The anchor did not return an authentication challenge."
      );
    }
    const returnedPassphrase =
      typeof challengeBody.network_passphrase === "string"
        ? challengeBody.network_passphrase
        : "";
    if (returnedPassphrase && returnedPassphrase !== passphrase) {
      throw new AnchorAuthError(
        "invalid_challenge",
        "The anchor's authentication challenge is for a different network. Nothing was signed."
      );
    }
    return challengeXdr;
  };

  // Validate before signing, always — even though the signer is the session.
  // One re-fetch if the first challenge had already expired in transit.
  let challengeXdr = await fetchChallenge();
  try {
    validateChallengeTx(challengeXdr, config, account, deps);
  } catch (e) {
    if (e instanceof AnchorAuthError && e.code === "challenge_expired") {
      challengeXdr = await fetchChallenge();
      validateChallengeTx(challengeXdr, config, account, deps);
    } else {
      throw e;
    }
  }

  if (deps.confirm) {
    let confirmed = false;
    try {
      confirmed = await deps.confirm({
        homeDomain: config.homeDomain,
        purpose:
          deps.purpose ??
          `Authenticate to ${config.homeDomain} so Nyx can use its deposit/withdraw services for your account. This signs a login challenge only — it cannot move funds.`,
        account,
      });
    } catch {
      confirmed = false;
    }
    if (!confirmed) {
      throw new AnchorAuthError(
        "confirmation_declined",
        "Authentication was cancelled before signing. Nothing was signed."
      );
    }
  }

  const sign = deps.sign ?? signTransactionXdr;
  let signedXdr: string;
  try {
    signedXdr = await sign(challengeXdr);
  } catch (e) {
    if (e instanceof WalletLockedError) {
      throw new AnchorAuthError(
        "wallet_locked",
        "The wallet is locked. Unlock it first, then try again."
      );
    }
    throw new AnchorAuthError("signing_failed", "Signing the anchor challenge failed.");
  }
  if (typeof signedXdr !== "string" || !signedXdr) {
    throw new AnchorAuthError("signing_failed", "Signing the anchor challenge failed.");
  }

  let tokenResponse: Response;
  try {
    tokenResponse = await fetchFn(endpoint.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ transaction: signedXdr }),
      // The signed challenge must only ever go to the allowlisted endpoint.
      redirect: "error",
      signal: deps.signal,
    });
  } catch {
    throw new AnchorAuthError(
      "network",
      "Nyx could not reach the anchor to finish authentication. Check your connection and try again."
    );
  }
  const tokenBody = await readJson(tokenResponse);
  if (!tokenResponse.ok) {
    throw anchorErrorFrom(tokenBody, "The anchor rejected the signed challenge.");
  }
  const token = typeof tokenBody.token === "string" ? tokenBody.token.trim() : "";
  // Shape check only (three base64url segments); the anchor verifies its own
  // JWT on each API call, Nyx never trusts claims for authorisation.
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
    throw new AnchorAuthError(
      "invalid_response",
      "The anchor did not return a valid authentication token."
    );
  }
  const claims = decodeTokenClaims(token);
  if (claims?.sub) {
    // SEP-10 subject is the account, optionally `account:memo`.
    const subjectAccount = claims.sub.split(":")[0];
    if (subjectAccount !== account) {
      throw new AnchorAuthError(
        "token_subject_mismatch",
        "The anchor issued a token for a different account, so Nyx refused it."
      );
    }
  }
  const nowSeconds = Math.floor(nowMs() / 1000);
  if (claims?.iss) {
    // Bind the token to the allowlisted anchor: SEP-10 issuers identify
    // themselves by web-auth endpoint or home domain. A token minted by
    // someone else must not be cached or used for this anchor.
    const expectedIssuers = new Set([
      endpoint.origin,
      endpoint.toString(),
      config.homeDomain,
      `https://${config.homeDomain}`,
    ]);
    if (!expectedIssuers.has(claims.iss)) {
      throw new AnchorAuthError(
        "token_issuer_mismatch",
        "The anchor issued a token from an unexpected issuer, so Nyx refused it."
      );
    }
  }
  if (
    claims?.iat !== undefined &&
    claims.iat > nowSeconds + CLOCK_SKEW_SECONDS
  ) {
    throw new AnchorAuthError(
      "token_not_yet_valid",
      "The anchor issued a token dated in the future, so Nyx refused it."
    );
  }
  if (claims?.exp !== undefined && claims.exp <= nowSeconds) {
    throw new AnchorAuthError(
      "token_expired",
      "The anchor issued an already-expired token, so Nyx refused it."
    );
  }
  // Cache only tokens with a known expiry; an exp-less token is used once
  // and forgotten rather than held indefinitely.
  if (cache && claims?.exp !== undefined) {
    cache.set(endpoint.origin, account, token, claims.exp);
  }
  return token;
}
