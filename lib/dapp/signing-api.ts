// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
/**
 * Versioned dApp signing API: typed protocol, mock transport, and the
 * in-memory request queue prototype (#67).
 *
 * Design: docs/adr/0006-signing-api.md. Read that first; this file is the
 * executable half of the contract.
 *
 * Hard boundaries, by construction:
 *
 * - Nothing here imports `lib/wallet/**` (or the Stellar SDK). There is no
 *   code path from this module to a secret key or a signer. Approving a
 *   request calls an `executeApproved` callback the *host* injects; with no
 *   callback injected (the default) approval fails `unsupported`. Wiring a
 *   real signer behind that callback is maintainer work.
 * - No blind or background signing: every request becomes a user prompt,
 *   one at a time, and approval is impossible until a decoded review
 *   summary for that exact request has been rendered (see ReviewSummary).
 * - A permission grant (lib/dapp/permissions.ts) only lets an origin *ask*.
 *   It never skips the prompt.
 */

import {
  isPermissionScope,
  normalizeSigningOrigin,
  SUPPORTED_SCOPES,
  type PermissionScope,
  type PermissionStore,
} from "./permissions";

export type { PermissionScope } from "./permissions";

// ---------------------------------------------------------------------------
// Protocol version and limits
// ---------------------------------------------------------------------------

/** Wire version of the envelope below. Bump only per ADR 0006 versioning. */
export const SIGNING_API_VERSION = 1;

/** Default cap on queued + prompting requests, across all origins. */
export const DEFAULT_MAX_PENDING = 8;
/** Default cap on pending requests from a single origin. */
export const DEFAULT_MAX_PENDING_PER_ORIGIN = 3;
/** A request may not ask to live longer than this (5 minutes). */
export const DEFAULT_MAX_REQUEST_TTL_MS = 5 * 60 * 1000;
/** How long a prompt may sit unanswered before it auto-rejects (90 seconds). */
export const DEFAULT_PROMPT_TIMEOUT_MS = 90 * 1000;
/** Default per-origin submission budget: 10 requests per minute. */
export const DEFAULT_RATE_LIMIT = { maxRequests: 10, windowMs: 60 * 1000 } as const;
/** Completed request ids remembered for replay detection (FIFO-evicted). */
export const DEFAULT_REPLAY_REGISTRY_SIZE = 256;
/** Upper bound on an XDR payload, so a flood cannot pin unbounded memory. */
export const MAX_XDR_LENGTH = 100_000;
/** Longest a connect grant may ask to live (30 days); grants are in-memory. */
export const MAX_GRANT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * Structured error codes a dApp can branch on. The first five are the
 * contract named in #67; the rest distinguish queue/abuse outcomes a dApp
 * must handle differently (back off vs. fix the request vs. never retry).
 * Messages are plain-language and never echo XDR or other payload content.
 */
export type SigningErrorCode =
  | "user_rejected"
  | "unauthorized"
  | "network_mismatch"
  | "expired"
  | "unsupported"
  | "invalid_request"
  | "queue_full"
  | "rate_limited"
  | "replay"
  | "review_required"
  | "context_changed"
  | "internal_error";

export interface SigningErrorBody {
  code: SigningErrorCode;
  message: string;
}

/** Error type host callbacks (review provider / executor) may throw. */
export class SigningApiError extends Error {
  readonly code: SigningErrorCode;
  constructor(code: SigningErrorCode, message: string) {
    super(message);
    this.name = "SigningApiError";
    this.code = code;
  }
}

function errorBody(code: SigningErrorCode, message: string): SigningErrorBody {
  return { code, message };
}

// ---------------------------------------------------------------------------
// Request / response envelopes
// ---------------------------------------------------------------------------

export type SigningMethod = "connect" | "signTransaction" | "signAuthEntry";

export interface ConnectParams {
  /**
   * Scopes the origin asks the user to grant. Defaults to ["connect"].
   * Asking for "signTransaction" here is what later lets the origin submit
   * signing requests at all; it never pre-approves any of them.
   */
  requestedScopes?: PermissionScope[];
  /** Optional grant lifetime; capped at MAX_GRANT_TTL_MS. */
  grantTtlMs?: number;
}

export interface SignTransactionParams {
  /** Unsigned transaction envelope XDR (base64), built by the dApp. */
  xdr: string;
  /** Network the transaction was built for; must match the wallet exactly. */
  networkPassphrase: string;
  /**
   * Account the dApp expects to sign. If present it must equal the wallet's
   * active account, so a dApp cannot get a signature from an account the
   * user switched to after connecting.
   */
  account?: string;
}

/**
 * Soroban authorization-entry signing. The shape is reserved in v1 so the
 * wire format does not change later, but the queue always answers
 * `unsupported` until a future ADR enables it with its own review contract.
 */
export interface SignAuthEntryParams {
  entryXdr: string;
  networkPassphrase: string;
  account?: string;
  validUntilLedger?: number;
}

interface EnvelopeBase {
  version: typeof SIGNING_API_VERSION;
  /** Caller-chosen unique id; echoed in the response, replay-checked. */
  id: string;
  /**
   * Normalised web origin of the requester, stamped by the transport (never
   * trusted from the request body). Null only for SEP-7 link requests, which
   * have no origin; see lib/dapp/sep7.ts.
   */
  origin: string | null;
  /** Epoch milliseconds after which the request must not be acted on. */
  expiresAt: number;
}

export type SigningRequest =
  | (EnvelopeBase & { method: "connect"; params: ConnectParams })
  | (EnvelopeBase & { method: "signTransaction"; params: SignTransactionParams })
  | (EnvelopeBase & { method: "signAuthEntry"; params: SignAuthEntryParams });

export type SigningResult =
  | {
      method: "connect";
      account: string;
      networkPassphrase: string;
      grantedScopes: PermissionScope[];
    }
  | { method: "signTransaction"; signedXdr: string }
  | { method: "signAuthEntry"; signedEntryXdr: string };

/**
 * Every submission resolves with one of these; the queue never rejects its
 * promise, so a transport can forward the value verbatim. `id` is null only
 * when the submission was too malformed to carry a usable id.
 */
export type SigningResponse =
  | {
      version: typeof SIGNING_API_VERSION;
      id: string | null;
      ok: true;
      result: SigningResult;
    }
  | {
      version: typeof SIGNING_API_VERSION;
      id: string | null;
      ok: false;
      error: SigningErrorBody;
    };

// ---------------------------------------------------------------------------
// Review-screen contract
// ---------------------------------------------------------------------------

export interface DecodedOperationSummary {
  /** Operation kind, e.g. "payment", "changeTrust", "invokeHostFunction". */
  type: string;
  /** One human-readable line: what this operation does, amounts included. */
  summary: string;
  /** Optional labelled facts (destination, asset code+issuer, …). */
  details?: Readonly<Record<string, string>>;
}

export interface ReviewWarning {
  code: string;
  severity: "info" | "warning" | "danger";
  message: string;
}

/**
 * What the wallet must render before approval is possible, for every method:
 *
 * - who is asking (`origin`, or "SEP-7 link" when null), for which account
 *   and network, and when the request expires;
 * - `connect`: the exact scopes being granted (`requestedScopes`);
 * - `signTransaction`: every decoded operation and the fee — an empty
 *   operation list or a missing fee makes the review incomplete and blocks
 *   approval, so an undecodable transaction can never be blind-signed;
 * - `warnings` always present (possibly empty): unknown assets, muxed
 *   destinations, unusually high fees, unverified SEP-7 origin domains, …
 *
 * The queue enforces completeness (`reviewCompletenessIssues`) and requires
 * the UI to call `markReviewRendered` after painting it; `approve` before
 * that fails with `review_required`. Decoding XDR into this shape is the
 * host's job (a future read-only decoder module), not this prototype's.
 */
export interface ReviewSummary {
  requestId: string;
  origin: string | null;
  method: SigningMethod;
  account: string;
  networkPassphrase: string;
  operations: readonly DecodedOperationSummary[];
  fee?: { stroops: string; display?: string };
  warnings: readonly ReviewWarning[];
  requestedScopes?: readonly PermissionScope[];
  expiresAt: number;
}

/** Reasons a review cannot support approval; empty means complete. */
export function reviewCompletenessIssues(
  request: SigningRequest,
  review: ReviewSummary | null
): string[] {
  if (review === null) return ["no review summary was produced"];
  const issues: string[] = [];
  if (review.requestId !== request.id) issues.push("review is for a different request");
  if (review.origin !== request.origin) issues.push("review origin does not match");
  if (review.method !== request.method) issues.push("review method does not match");
  if (!Array.isArray(review.warnings)) issues.push("review warnings are missing");

  if (request.method === "connect") {
    const requested = requestedScopesOf(request);
    const shown = review.requestedScopes ?? [];
    for (const scope of requested) {
      if (!shown.includes(scope)) {
        issues.push(`review does not show requested scope "${scope}"`);
      }
    }
  }
  if (request.method === "signTransaction") {
    if (!Array.isArray(review.operations) || review.operations.length === 0) {
      issues.push("review shows no decoded operations");
    } else if (
      review.operations.some(
        (op) => typeof op.summary !== "string" || op.summary.trim() === ""
      )
    ) {
      issues.push("review has an operation without a summary");
    }
    if (!review.fee || !/^\d+$/.test(review.fee.stroops)) {
      issues.push("review does not show the fee in stroops");
    }
  }
  return issues;
}

function requestedScopesOf(
  request: Extract<SigningRequest, { method: "connect" }>
): PermissionScope[] {
  const scopes = request.params.requestedScopes ?? ["connect"];
  return scopes.includes("connect") ? [...scopes] : ["connect", ...scopes];
}

// ---------------------------------------------------------------------------
// Runtime validation of untrusted submissions
// ---------------------------------------------------------------------------

const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const ACCOUNT_PATTERN = /^G[A-Z2-7]{55}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type ValidationResult =
  | { ok: true; request: SigningRequest }
  | { ok: false; id: string | null; error: SigningErrorBody };

function invalid(id: string | null, message: string): ValidationResult {
  return { ok: false, id, error: errorBody("invalid_request", message) };
}

/**
 * Parse an untrusted submission (postMessage payload, SEP-7 adapter output)
 * into a typed request. Structural only: expiry, binding, permissions, and
 * queue limits are the queue's checks, in that order, at submit time.
 */
export function validateSigningRequest(input: unknown): ValidationResult {
  if (!isRecord(input)) return invalid(null, "Request must be an object.");
  const id =
    typeof input.id === "string" && REQUEST_ID_PATTERN.test(input.id) ? input.id : null;
  if (id === null) return invalid(null, "Request id is missing or malformed.");

  if (typeof input.version !== "number") {
    return invalid(id, "Request version is missing.");
  }
  if (input.version !== SIGNING_API_VERSION) {
    return {
      ok: false,
      id,
      error: errorBody(
        "unsupported",
        `Signing API version ${input.version} is not supported.`
      ),
    };
  }

  const method = input.method;
  if (
    method !== "connect" &&
    method !== "signTransaction" &&
    method !== "signAuthEntry"
  ) {
    return typeof method === "string"
      ? {
          ok: false,
          id,
          error: errorBody("unsupported", `Method "${method}" is not supported.`),
        }
      : invalid(id, "Request method is missing.");
  }

  let origin: string | null;
  if (input.origin === null) {
    origin = null;
  } else {
    origin = normalizeSigningOrigin(input.origin);
    if (origin === null) return invalid(id, "Request origin is not a valid origin.");
  }

  if (
    typeof input.expiresAt !== "number" ||
    !Number.isFinite(input.expiresAt) ||
    input.expiresAt <= 0
  ) {
    return invalid(id, "Request expiry is missing or malformed.");
  }
  const expiresAt = input.expiresAt;
  if (!isRecord(input.params)) return invalid(id, "Request params are missing.");
  const params = input.params;
  const base = { version: SIGNING_API_VERSION, id, origin, expiresAt } as const;

  if (method === "connect") {
    let requestedScopes: PermissionScope[] | undefined;
    if (params.requestedScopes !== undefined) {
      if (
        !Array.isArray(params.requestedScopes) ||
        params.requestedScopes.length === 0 ||
        !params.requestedScopes.every(isPermissionScope)
      ) {
        return invalid(id, "requestedScopes must be a non-empty list of scopes.");
      }
      requestedScopes = [...new Set(params.requestedScopes)];
    }
    let grantTtlMs: number | undefined;
    if (params.grantTtlMs !== undefined) {
      if (
        typeof params.grantTtlMs !== "number" ||
        !Number.isFinite(params.grantTtlMs) ||
        params.grantTtlMs <= 0 ||
        params.grantTtlMs > MAX_GRANT_TTL_MS
      ) {
        return invalid(id, "grantTtlMs is out of range.");
      }
      grantTtlMs = params.grantTtlMs;
    }
    return {
      ok: true,
      request: { ...base, method, params: { requestedScopes, grantTtlMs } },
    };
  }

  // signTransaction / signAuthEntry share the binding fields.
  const xdrField = method === "signTransaction" ? "xdr" : "entryXdr";
  const xdr = params[xdrField];
  if (
    typeof xdr !== "string" ||
    xdr.length === 0 ||
    xdr.length > MAX_XDR_LENGTH ||
    !BASE64_PATTERN.test(xdr)
  ) {
    return invalid(id, `${xdrField} must be base64 XDR within the size limit.`);
  }
  const networkPassphrase = params.networkPassphrase;
  if (
    typeof networkPassphrase !== "string" ||
    networkPassphrase.trim() === "" ||
    networkPassphrase.length > 128
  ) {
    return invalid(id, "networkPassphrase is missing or malformed.");
  }
  let account: string | undefined;
  if (params.account !== undefined) {
    if (typeof params.account !== "string" || !ACCOUNT_PATTERN.test(params.account)) {
      return invalid(id, "account must be a Stellar public key (G…).");
    }
    account = params.account;
  }

  if (method === "signTransaction") {
    return {
      ok: true,
      request: {
        ...base,
        method,
        params: { xdr, networkPassphrase, account },
      },
    };
  }
  let validUntilLedger: number | undefined;
  if (params.validUntilLedger !== undefined) {
    if (
      typeof params.validUntilLedger !== "number" ||
      !Number.isInteger(params.validUntilLedger) ||
      params.validUntilLedger < 0
    ) {
      return invalid(id, "validUntilLedger must be a non-negative integer.");
    }
    validUntilLedger = params.validUntilLedger;
  }
  return {
    ok: true,
    request: {
      ...base,
      method,
      params: { entryXdr: xdr, networkPassphrase, account, validUntilLedger },
    },
  };
}

// ---------------------------------------------------------------------------
// Request queue (mock lifecycle)
// ---------------------------------------------------------------------------

/** Wallet state requests bind to. `account: null` means locked / no wallet. */
export interface WalletContext {
  account: string | null;
  networkPassphrase: string;
}

export type RequestState =
  "queued" | "prompting" | "approved" | "rejected" | "expired" | "invalidated" | "failed";

export interface PromptSnapshot {
  request: SigningRequest;
  state: RequestState;
  /** Decoded review, once the host's review provider has produced it. */
  review: ReviewSummary | null;
  /** True only after the UI rendered the review and said so. */
  reviewRendered: boolean;
  /** When the unanswered prompt auto-rejects (epoch ms). */
  promptExpiresAt: number;
}

export interface QueueSnapshot {
  /** The single prompt the user may act on, or null. */
  active: PromptSnapshot | null;
  /** Waiting requests, FIFO. These are not prompts yet. */
  queued: readonly { id: string; method: SigningMethod; origin: string | null }[];
  pendingCount: number;
}

/** Result of a wallet-side action (approve / reject / mark rendered). */
export type ActionResult = { ok: true } | { ok: false; error: SigningErrorBody };

export interface SigningQueueOptions {
  permissions: PermissionStore;
  context: WalletContext;
  /**
   * Host seam: decode a request into its review summary. Without one, no
   * review exists and approval is impossible (reject/expire still work).
   */
  reviewProvider?: (
    request: SigningRequest,
    context: WalletContext
  ) => ReviewSummary | Promise<ReviewSummary>;
  /**
   * Host seam: perform an approved request. This is where a maintainer
   * would wire the real signer; the prototype default refuses with
   * `unsupported`, so no signing is reachable from this module alone.
   */
  executeApproved?: (
    request: SigningRequest,
    context: WalletContext
  ) => SigningResult | Promise<SigningResult>;
  maxPending?: number;
  maxPendingPerOrigin?: number;
  maxRequestTtlMs?: number;
  promptTimeoutMs?: number;
  rateLimit?: { maxRequests: number; windowMs: number };
  replayRegistrySize?: number;
  /** Injectable clock for tests; timers still use the global setTimeout. */
  now?: () => number;
}

export interface SubmitOptions {
  /**
   * Origin stamped by the transport (MessageEvent.origin, popup opener).
   * When provided it must equal the envelope origin — a dApp cannot claim
   * another site's origin in the body. Pass null for SEP-7 link requests.
   */
  transportOrigin?: string | null;
  transportKind?: "postMessage" | "sep7" | "mock";
}

interface Entry {
  request: SigningRequest;
  fingerprint: string;
  /** Account + network this request was bound to at submit time. */
  bindingAccount: string;
  bindingNetwork: string;
  state: RequestState;
  review: ReviewSummary | null;
  reviewRendered: boolean;
  executing: boolean;
  promptExpiresAt: number;
  promise: Promise<SigningResponse>;
  resolve: (response: SigningResponse) => void;
  expiryTimer: ReturnType<typeof setTimeout> | null;
  promptTimer: ReturnType<typeof setTimeout> | null;
}

function originKey(origin: string | null): string {
  return origin ?? "sep7:";
}

function fingerprintOf(request: SigningRequest): string {
  return JSON.stringify({ method: request.method, params: request.params });
}

function failure(
  id: string | null,
  code: SigningErrorCode,
  message: string
): Extract<SigningResponse, { ok: false }> {
  return {
    version: SIGNING_API_VERSION,
    id,
    ok: false,
    error: errorBody(code, message),
  };
}

/**
 * In-memory request lifecycle: validate → bind → dedupe/replay → rate-limit
 * → bounded FIFO queue → single prompt → review → approve/reject/expire.
 *
 * Invariants (each unit-tested in tests/signing-api.test.ts):
 * - at most one prompt is active; the rest wait FIFO;
 * - a duplicate submission (same origin, id, and payload) while pending
 *   returns the same promise instead of a second prompt;
 * - a completed id can never be reused by that origin (`replay`);
 * - unanswered prompts and stale queued requests auto-reject (`expired`);
 * - switching account/network invalidates every mismatched pending request
 *   (`context_changed`) — a prompt can never be approved against a context
 *   it was not bound to;
 * - approval re-checks expiry, context, permission, and review completeness
 *   at the moment of approval, not just at submit time.
 */
export class SigningRequestQueue {
  private readonly permissions: PermissionStore;
  private context: WalletContext;
  private readonly reviewProvider: SigningQueueOptions["reviewProvider"];
  private readonly executeApproved: NonNullable<SigningQueueOptions["executeApproved"]>;
  private readonly maxPending: number;
  private readonly maxPendingPerOrigin: number;
  private readonly maxRequestTtlMs: number;
  private readonly promptTimeoutMs: number;
  private readonly rateLimit: { maxRequests: number; windowMs: number };
  private readonly replayRegistrySize: number;
  private readonly now: () => number;

  private readonly pending = new Map<string, Entry>();
  private readonly waiting: Entry[] = [];
  private active: Entry | null = null;
  private readonly completed = new Map<string, string>();
  private readonly submissions = new Map<string, number[]>();
  private readonly listeners = new Set<(snapshot: QueueSnapshot) => void>();
  private suppressPromotion = false;

  constructor(options: SigningQueueOptions) {
    this.permissions = options.permissions;
    this.context = options.context;
    this.reviewProvider = options.reviewProvider;
    this.executeApproved =
      options.executeApproved ??
      (() => {
        throw new SigningApiError(
          "unsupported",
          "No signer is wired to this prototype; approval cannot execute."
        );
      });
    this.maxPending = options.maxPending ?? DEFAULT_MAX_PENDING;
    this.maxPendingPerOrigin =
      options.maxPendingPerOrigin ?? DEFAULT_MAX_PENDING_PER_ORIGIN;
    this.maxRequestTtlMs = options.maxRequestTtlMs ?? DEFAULT_MAX_REQUEST_TTL_MS;
    this.promptTimeoutMs = options.promptTimeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS;
    this.rateLimit = options.rateLimit ?? { ...DEFAULT_RATE_LIMIT };
    this.replayRegistrySize = options.replayRegistrySize ?? DEFAULT_REPLAY_REGISTRY_SIZE;
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Submit an untrusted request. Always resolves with a SigningResponse;
   * validation and abuse-limit failures resolve immediately, accepted
   * requests resolve when the user (or a timeout) settles the prompt.
   */
  submit(input: unknown, options: SubmitOptions = {}): Promise<SigningResponse> {
    const validated = validateSigningRequest(input);
    if (!validated.ok) {
      return Promise.resolve({
        version: SIGNING_API_VERSION,
        id: validated.id,
        ok: false,
        error: validated.error,
      });
    }
    const request = validated.request;
    const fail = (code: SigningErrorCode, message: string) =>
      Promise.resolve(failure(request.id, code, message));

    // Origin binding: the transport stamp wins over the body, always.
    if (
      options.transportOrigin !== undefined &&
      options.transportOrigin !== request.origin
    ) {
      return fail("unauthorized", "Request origin does not match its transport.");
    }
    if (options.transportKind === "sep7" && request.origin !== null) {
      return fail("invalid_request", "SEP-7 requests must not claim an origin.");
    }
    if (options.transportKind === "postMessage" && request.origin === null) {
      return fail("unauthorized", "postMessage requests must carry an origin.");
    }

    const now = this.now();
    if (request.expiresAt <= now) return fail("expired", "Request has expired.");
    if (request.expiresAt - now > this.maxRequestTtlMs) {
      return fail("invalid_request", "Request expiry is too far in the future.");
    }

    if (request.method === "signAuthEntry") {
      return fail("unsupported", "signAuthEntry is not supported in signing API v1.");
    }
    if (request.method === "connect") {
      const unsupportedScope = requestedScopesOf(request).find(
        (scope) => !SUPPORTED_SCOPES.includes(scope)
      );
      if (unsupportedScope) {
        return fail(
          "unsupported",
          `Scope "${unsupportedScope}" cannot be granted in signing API v1.`
        );
      }
    }

    // Account / network binding against the wallet's current context.
    if (this.context.account === null) {
      return fail("unauthorized", "Wallet is locked or has no account.");
    }
    const bindingAccount =
      request.method === "connect"
        ? this.context.account
        : (request.params.account ?? this.context.account);
    const bindingNetwork =
      request.method === "connect"
        ? this.context.networkPassphrase
        : request.params.networkPassphrase;
    if (bindingNetwork !== this.context.networkPassphrase) {
      return fail(
        "network_mismatch",
        "Request is for a different network than the wallet is using."
      );
    }
    if (bindingAccount !== this.context.account) {
      return fail(
        "unauthorized",
        "Request is for a different account than the wallet's active account."
      );
    }

    // Signing requires a prior grant for this exact origin/account/network.
    // SEP-7 links (origin null) have no grant concept: the user's click plus
    // the review prompt is the consent, and nothing is remembered.
    if (request.method === "signTransaction" && request.origin !== null) {
      const granted = this.permissions.has(
        request.origin,
        "signTransaction",
        { account: bindingAccount, networkPassphrase: bindingNetwork },
        now
      );
      if (!granted) {
        return fail(
          "unauthorized",
          "This site has not been granted permission to request signatures."
        );
      }
    }

    // Dedupe / replay, before rate limiting so an honest retry of the same
    // submission is not punished as flooding.
    const key = `${originKey(request.origin)}\n${request.id}`;
    const fingerprint = fingerprintOf(request);
    const existing = this.pending.get(key);
    if (existing) {
      if (existing.fingerprint === fingerprint) return existing.promise;
      return fail(
        "invalid_request",
        "Request id is already in use with a different payload."
      );
    }
    if (this.completed.has(key)) {
      return fail("replay", "Request id has already been completed.");
    }

    // Rate limit (prompt-spam / flooding defence), sliding window per origin.
    const rateKey = originKey(request.origin);
    const windowStart = now - this.rateLimit.windowMs;
    const recent = (this.submissions.get(rateKey) ?? []).filter((at) => at > windowStart);
    if (recent.length >= this.rateLimit.maxRequests) {
      this.submissions.set(rateKey, recent);
      return fail("rate_limited", "Too many requests from this origin; slow down.");
    }

    // Bounded queue: total and per-origin, so one origin cannot starve others.
    if (this.pending.size >= this.maxPending) {
      return fail("queue_full", "Too many pending requests; try again shortly.");
    }
    const perOrigin = [...this.pending.values()].filter(
      (entry) => originKey(entry.request.origin) === rateKey
    ).length;
    if (perOrigin >= this.maxPendingPerOrigin) {
      return fail("queue_full", "Too many pending requests from this origin.");
    }

    recent.push(now);
    this.submissions.set(rateKey, recent);

    let resolveEntry: (response: SigningResponse) => void = () => undefined;
    const promise = new Promise<SigningResponse>((resolve) => {
      resolveEntry = resolve;
    });
    const entry: Entry = {
      request,
      fingerprint,
      bindingAccount,
      bindingNetwork,
      state: "queued",
      review: null,
      reviewRendered: false,
      executing: false,
      promptExpiresAt: 0,
      promise,
      resolve: resolveEntry,
      expiryTimer: setTimeout(
        () =>
          this.finish(
            entry,
            "expired",
            failure(request.id, "expired", "Request expired before it was answered.")
          ),
        Math.max(0, request.expiresAt - now)
      ),
      promptTimer: null,
    };
    this.pending.set(key, entry);
    this.waiting.push(entry);
    this.promote();
    this.notify();
    return promise;
  }

  /** The prompt the user may act on right now, or null. */
  currentPrompt(): PromptSnapshot | null {
    return this.active ? this.snapshotOf(this.active) : null;
  }

  snapshot(): QueueSnapshot {
    return {
      active: this.currentPrompt(),
      queued: this.waiting.map((entry) => ({
        id: entry.request.id,
        method: entry.request.method,
        origin: entry.request.origin,
      })),
      pendingCount: this.pending.size,
    };
  }

  /** Observe prompt/queue changes (the future prompt UI subscribes here). */
  subscribe(listener: (snapshot: QueueSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * UI attestation: the decoded review for the active prompt has actually
   * been rendered. Approval is impossible before this call.
   */
  markReviewRendered(id: string): ActionResult {
    const entry = this.active;
    if (!entry || entry.request.id !== id) {
      return {
        ok: false,
        error: errorBody("invalid_request", "No such active prompt."),
      };
    }
    if (reviewCompletenessIssues(entry.request, entry.review).length > 0) {
      return {
        ok: false,
        error: errorBody(
          "review_required",
          "The review for this request is incomplete and cannot be approved."
        ),
      };
    }
    entry.reviewRendered = true;
    this.notify();
    return { ok: true };
  }

  /**
   * Approve the active prompt. Re-validates expiry, context binding,
   * permission, and the rendered review at approval time, then hands the
   * request to the host executor. The requester promise settles with the
   * executor's result (or a structured error); this method reports whether
   * approval was accepted at all.
   */
  async approve(id: string): Promise<ActionResult> {
    const entry = this.active;
    if (!entry || entry.request.id !== id) {
      return {
        ok: false,
        error: errorBody("invalid_request", "No such active prompt."),
      };
    }
    if (entry.executing) {
      return {
        ok: false,
        error: errorBody("invalid_request", "Approval is already in progress."),
      };
    }
    const request = entry.request;
    const refuse = (code: SigningErrorCode, message: string): ActionResult => {
      this.finish(entry, "failed", failure(request.id, code, message));
      return { ok: false, error: errorBody(code, message) };
    };

    if (request.expiresAt <= this.now()) {
      return refuse("expired", "Request expired before it was approved.");
    }
    if (
      this.context.account !== entry.bindingAccount ||
      this.context.networkPassphrase !== entry.bindingNetwork
    ) {
      return refuse(
        "context_changed",
        "Account or network changed while this request was pending."
      );
    }
    if (
      request.method === "signTransaction" &&
      request.origin !== null &&
      !this.permissions.has(
        request.origin,
        "signTransaction",
        {
          account: entry.bindingAccount,
          networkPassphrase: entry.bindingNetwork,
        },
        this.now()
      )
    ) {
      return refuse(
        "unauthorized",
        "Permission for this site was revoked while the request was pending."
      );
    }
    if (
      !entry.reviewRendered ||
      reviewCompletenessIssues(request, entry.review).length > 0
    ) {
      // Not terminal: the UI can still render the review and retry, or reject.
      return {
        ok: false,
        error: errorBody(
          "review_required",
          "The decoded review must be rendered before approval."
        ),
      };
    }

    entry.executing = true;
    let result: SigningResult;
    try {
      result = await this.executeApproved(request, { ...this.context });
    } catch (cause) {
      entry.executing = false;
      if (cause instanceof SigningApiError) {
        return refuse(cause.code, cause.message);
      }
      return refuse("internal_error", "The wallet could not complete this request.");
    }
    entry.executing = false;

    // The executor is wallet-side and trusted, but the binding invariant is
    // cheap to re-check: a result for another method/account never escapes.
    if (result.method !== request.method) {
      return refuse("internal_error", "Executor returned a mismatched result.");
    }
    if (request.method === "connect" && result.method === "connect") {
      if (
        result.account !== entry.bindingAccount ||
        result.networkPassphrase !== entry.bindingNetwork
      ) {
        return refuse("internal_error", "Executor returned a mismatched account.");
      }
      if (request.origin !== null) {
        this.permissions.grant({
          origin: request.origin,
          account: entry.bindingAccount,
          networkPassphrase: entry.bindingNetwork,
          scopes: requestedScopesOf(request),
          grantedAt: this.now(),
          expiresAt:
            request.params.grantTtlMs !== undefined
              ? this.now() + request.params.grantTtlMs
              : undefined,
        });
      }
    }
    if (
      request.method === "signTransaction" &&
      result.method === "signTransaction" &&
      result.signedXdr.trim() === ""
    ) {
      return refuse("internal_error", "Executor returned an empty signed XDR.");
    }

    this.finish(entry, "approved", {
      version: SIGNING_API_VERSION,
      id: request.id,
      ok: true,
      result,
    });
    return { ok: true };
  }

  /** Reject a pending request (active prompt or still queued). */
  reject(id: string): ActionResult {
    const entry = [...this.pending.values()].find(
      (candidate) => candidate.request.id === id
    );
    if (!entry) {
      return {
        ok: false,
        error: errorBody("invalid_request", "No such pending request."),
      };
    }
    this.finish(
      entry,
      "rejected",
      failure(id, "user_rejected", "The user rejected this request.")
    );
    return { ok: true };
  }

  /**
   * Account/network switch (or lock): every pending request bound to the old
   * context is invalidated, so no prompt survives into a context it was not
   * reviewed under. Requests bound to the new context (none can exist yet,
   * since binding is checked against the old one) would be kept.
   */
  setContext(context: WalletContext): void {
    this.context = context;
    const stale = [...this.pending.values()].filter(
      (entry) =>
        context.account !== entry.bindingAccount ||
        context.networkPassphrase !== entry.bindingNetwork
    );
    this.suppressPromotion = true;
    for (const entry of stale) {
      this.finish(
        entry,
        "invalidated",
        failure(
          entry.request.id,
          "context_changed",
          "Account or network changed while this request was pending."
        )
      );
    }
    this.suppressPromotion = false;
    this.promote();
    this.notify();
  }

  /** Reject everything pending and clear timers (popup closed / teardown). */
  dispose(): void {
    this.suppressPromotion = true;
    for (const entry of [...this.pending.values()]) {
      this.finish(
        entry,
        "expired",
        failure(entry.request.id, "expired", "The wallet closed this request.")
      );
    }
    this.suppressPromotion = false;
    this.notify();
  }

  // -- internals ------------------------------------------------------------

  private snapshotOf(entry: Entry): PromptSnapshot {
    return {
      request: entry.request,
      state: entry.state,
      review: entry.review,
      reviewRendered: entry.reviewRendered,
      promptExpiresAt: entry.promptExpiresAt,
    };
  }

  private promote(): void {
    if (this.suppressPromotion || this.active !== null) return;
    const next = this.waiting.shift();
    if (!next) return;
    this.active = next;
    next.state = "prompting";
    const now = this.now();
    next.promptExpiresAt = Math.min(next.request.expiresAt, now + this.promptTimeoutMs);
    next.promptTimer = setTimeout(
      () =>
        this.finish(
          next,
          "expired",
          failure(next.request.id, "expired", "Prompt timed out without an answer.")
        ),
      Math.max(0, next.promptExpiresAt - now)
    );
    if (this.reviewProvider) {
      // A provider failure leaves review null: approval stays blocked, the
      // user can still reject, and the prompt timeout still applies.
      Promise.resolve()
        .then(() => this.reviewProvider?.(next.request, { ...this.context }))
        .then((review) => {
          if (this.active === next && review) {
            next.review = review;
            this.notify();
          }
        })
        .catch(() => undefined);
    }
    this.notify();
  }

  private finish(entry: Entry, state: RequestState, response: SigningResponse): void {
    const key = `${originKey(entry.request.origin)}\n${entry.request.id}`;
    if (!this.pending.has(key)) return; // already settled; settle exactly once
    this.pending.delete(key);
    const waitingIndex = this.waiting.indexOf(entry);
    if (waitingIndex >= 0) this.waiting.splice(waitingIndex, 1);
    if (this.active === entry) this.active = null;
    if (entry.expiryTimer) clearTimeout(entry.expiryTimer);
    if (entry.promptTimer) clearTimeout(entry.promptTimer);
    entry.state = state;

    this.completed.set(key, entry.fingerprint);
    while (this.completed.size > this.replayRegistrySize) {
      const oldest = this.completed.keys().next().value;
      if (oldest === undefined) break;
      this.completed.delete(oldest);
    }

    entry.resolve(response);
    this.promote();
    this.notify();
  }

  private notify(): void {
    const snapshot = this.snapshot();
    for (const listener of this.listeners) listener(snapshot);
  }
}

// ---------------------------------------------------------------------------
// Mock transport
// ---------------------------------------------------------------------------

let fallbackIdCounter = 0;

/** Generate a request id (UUID where available, counter otherwise). */
export function generateRequestId(): string {
  const cryptoObject = globalThis.crypto;
  if (cryptoObject && typeof cryptoObject.randomUUID === "function") {
    return cryptoObject.randomUUID();
  }
  fallbackIdCounter++;
  return `req-${Date.now()}-${fallbackIdCounter}`;
}

/**
 * In-memory stand-in for the future postMessage popup transport. It models
 * the one property that matters for the protocol: the origin is stamped by
 * the transport, so a request body claiming another origin is overwritten,
 * never believed. Tests drive the full lifecycle through this class; no
 * window, iframe, or signer is involved.
 */
export class MockSigningTransport {
  private readonly queue: SigningRequestQueue;
  readonly origin: string;

  constructor(queue: SigningRequestQueue, origin: string) {
    const normalized = normalizeSigningOrigin(origin);
    if (normalized === null) {
      throw new Error(`Mock transport needs a valid origin, got: ${origin}`);
    }
    this.queue = queue;
    this.origin = normalized;
  }

  /** Send a raw (untrusted) payload; its origin field is overwritten. */
  sendRaw(input: unknown): Promise<SigningResponse> {
    const stamped = isRecord(input) ? { ...input, origin: this.origin } : input;
    return this.queue.submit(stamped, {
      transportOrigin: this.origin,
      transportKind: "postMessage",
    });
  }

  /** Convenience typed send, as a dApp SDK would expose it. */
  send(
    method: SigningMethod,
    params: ConnectParams | SignTransactionParams | SignAuthEntryParams,
    options: { id?: string; ttlMs?: number } = {}
  ): Promise<SigningResponse> {
    return this.sendRaw({
      version: SIGNING_API_VERSION,
      id: options.id ?? generateRequestId(),
      origin: this.origin,
      expiresAt: Date.now() + (options.ttlMs ?? DEFAULT_PROMPT_TIMEOUT_MS),
      method,
      params,
    });
  }
}
