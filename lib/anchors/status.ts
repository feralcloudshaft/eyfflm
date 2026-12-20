// free signals: https://194-242-56-10.sslip.io/m/gh
import { authenticateWithAnchor, isSafeAnchorUrl, safeAnchorText } from "./auth";
import type { ChallengeSigner } from "./auth";
import {
  AnchorError,
  validateAnchorConfig,
  type AnchorConfig,
  type AnchorDirection,
  type AnchorStorage,
  type PendingAnchorRecord,
} from "./sep24";

/**
 * Anchor transaction status polling (issue #58).
 *
 * After a SEP-24 interactive session (or a future SEP-6 flow) starts, the
 * anchor is the only source of progress until value actually moves
 * on-chain. This module polls the anchor's `/transaction` endpoint under
 * the SEP-24/SEP-6 client rule — **no more often than once every 10
 * seconds per transaction** — and turns whatever the anchor reports into
 * a small typed status with honest user copy.
 *
 * Guardrails kept here:
 * - The 10s minimum is enforced from the last attempt start, including
 *   after errors, tab visibility changes, wallet lock/unlock, manual
 *   refresh requests, and reloads (the last attempt time is persisted).
 * - Errors back off exponentially with jitter; jitter only ever adds
 *   delay, never subtracts from the minimum interval. A `Retry-After`
 *   from the anchor is honoured when it asks for a longer wait.
 * - Polling pauses while the tab is hidden or the wallet is locked
 *   (in-flight requests are aborted) and resumes without a burst:
 *   resuming never polls earlier than the minimum interval allows, and
 *   many pending transactions are staggered under a concurrency cap.
 * - Terminal statuses stop polling permanently for that transaction;
 *   non-terminal ones resume after reload from the persisted snapshot.
 * - Anchor status is advisory. Nothing here calls a transaction
 *   "complete" for value movement: `completed` is always presented as
 *   anchor-reported until Horizon confirms an on-chain hash (see
 *   `./history`).
 * - Scheduling uses a monotonic clock, so system wall-clock changes
 *   cannot make polls fire early or in a catch-up burst. The wall clock
 *   is only used for persisted timestamps, and a persisted attempt time
 *   in the future (clock moved backwards) is treated conservatively as
 *   "just polled".
 *
 * Wallet lock state is injected (`setWalletLocked`) by the UI layer,
 * which reads it from `useWallet()`; this module never imports session
 * or keystore internals. SEP-10 tokens are cached in memory only (never
 * persisted) and refreshed before expiry so polling does not sign a
 * fresh challenge every 10 seconds.
 */

/** SEP-24/SEP-6 client rule: poll `/transaction` at most once per 10s. */
export const MIN_ANCHOR_POLL_INTERVAL_MS = 10_000;

/** Upper bound for exponential error backoff (before jitter/Retry-After). */
export const MAX_ANCHOR_POLL_BACKOFF_MS = 300_000;

/** Default cap on simultaneous `/transaction` requests. */
export const DEFAULT_MAX_CONCURRENT_POLLS = 3;

/** Default maximum jitter added to a poll delay. */
export const DEFAULT_POLL_JITTER_MS = 2_000;

/** localStorage key for persisted last-known anchor statuses. */
export const ANCHOR_STATUS_STORAGE_KEY = "nyx:anchors:status:v1";

/** Persisted snapshots older than this are pruned on load. */
export const ANCHOR_STATUS_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Hard cap on persisted snapshots, so storage cannot grow unboundedly. */
export const MAX_PERSISTED_ANCHOR_STATUSES = 100;

export type AnchorProtocol = "sep24" | "sep6";

/**
 * Every status SEP-24 and SEP-6 define. Anchors may invent new ones;
 * anything outside this union is handled as `unknown`, never a crash.
 */
export const KNOWN_ANCHOR_STATUSES = [
  "incomplete",
  "pending_user_transfer_start",
  "pending_user_transfer_complete",
  "pending_external",
  "pending_anchor",
  "pending_stellar",
  "pending_trust",
  "pending_user",
  "pending_customer_info_update",
  "completed",
  "refunded",
  "expired",
  "no_market",
  "too_small",
  "too_large",
  "error",
] as const;

export type KnownAnchorStatus = (typeof KNOWN_ANCHOR_STATUSES)[number];

/** Statuses after which the anchor will not progress the transaction. */
export const TERMINAL_ANCHOR_STATUSES: readonly KnownAnchorStatus[] = [
  "completed",
  "refunded",
  "expired",
  "error",
  "no_market",
  "too_small",
  "too_large",
];

const KNOWN_SET = new Set<string>(KNOWN_ANCHOR_STATUSES);
const TERMINAL_SET = new Set<string>(TERMINAL_ANCHOR_STATUSES);

/**
 * Rough progress ordering, used only to flag a status that moved
 * backwards (stale anchor cache / eventual consistency). Terminal
 * statuses rank highest; unknown statuses have no rank.
 */
const STATUS_RANK: Record<KnownAnchorStatus, number> = {
  incomplete: 0,
  pending_user_transfer_start: 1,
  pending_user: 1,
  pending_customer_info_update: 1,
  pending_user_transfer_complete: 2,
  pending_external: 3,
  pending_anchor: 3,
  pending_stellar: 4,
  pending_trust: 4,
  completed: 5,
  refunded: 5,
  expired: 5,
  error: 5,
  no_market: 5,
  too_small: 5,
  too_large: 5,
};

/** Normalise an anchor-reported status string, or null when unrecognised. */
export function normalizeAnchorStatus(raw: unknown): KnownAnchorStatus | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().toLowerCase();
  return KNOWN_SET.has(clean) ? (clean as KnownAnchorStatus) : null;
}

/** True when the anchor will not progress this transaction any further. */
export function isTerminalAnchorStatus(raw: unknown): boolean {
  const status = normalizeAnchorStatus(raw);
  return status !== null && TERMINAL_SET.has(status);
}

export type AnchorStatusTone = "pending" | "success" | "danger" | "neutral";

/** A typed anchor status plus the copy the UI shows for it. */
export interface AnchorStatusInfo {
  /** Status exactly as the anchor reported it (safe text, capped). */
  rawStatus: string;
  /** The known status, or null when the anchor invented a new one. */
  status: KnownAnchorStatus | null;
  /** Terminal statuses stop polling and never resume after reload. */
  terminal: boolean;
  /** Short label, e.g. "Waiting for the anchor". */
  label: string;
  /** One honest sentence; `completed` is anchor-reported, not proof. */
  description: string;
  tone: AnchorStatusTone;
}

const STATUS_COPY: Record<
  KnownAnchorStatus,
  { label: string; description: string; tone: AnchorStatusTone }
> = {
  incomplete: {
    label: "Not finished at the anchor",
    description:
      "The anchor session was started but not finished. Resume it at the anchor to continue.",
    tone: "pending",
  },
  pending_user_transfer_start: {
    label: "Waiting for your transfer",
    description:
      "The anchor is waiting for you to start the transfer it asked for. Nothing has moved yet.",
    tone: "pending",
  },
  pending_user_transfer_complete: {
    label: "Transfer received, processing",
    description:
      "The anchor has your transfer and is processing it. This is the anchor's report, not on-chain confirmation.",
    tone: "pending",
  },
  pending_external: {
    label: "Waiting on an external system",
    description:
      "The anchor is waiting on a bank or other external system outside Stellar.",
    tone: "pending",
  },
  pending_anchor: {
    label: "Waiting for the anchor",
    description: "The anchor is processing this transaction.",
    tone: "pending",
  },
  pending_stellar: {
    label: "Waiting for the Stellar network",
    description:
      "The anchor says it submitted to Stellar. Nyx treats it as settled only once Horizon confirms it.",
    tone: "pending",
  },
  pending_trust: {
    label: "Trustline needed",
    description:
      "Your account needs a trustline for this asset before the anchor can complete the deposit.",
    tone: "pending",
  },
  pending_user: {
    label: "Waiting for you",
    description: "The anchor needs something from you before it can continue.",
    tone: "pending",
  },
  pending_customer_info_update: {
    label: "Anchor needs updated information",
    description: "The anchor needs updated customer information before it can continue.",
    tone: "pending",
  },
  completed: {
    label: "Anchor reports completed",
    description:
      "The anchor reports this finished. That alone is not proof value moved — Nyx confirms settlement on Horizon.",
    tone: "success",
  },
  refunded: {
    label: "Refunded by the anchor",
    description: "The anchor reports it refunded this transaction.",
    tone: "neutral",
  },
  expired: {
    label: "Expired at the anchor",
    description: "The anchor let this transaction expire before it completed.",
    tone: "neutral",
  },
  error: {
    label: "Anchor reported an error",
    description:
      "The anchor could not complete this transaction. Contact the anchor with the transaction id if funds are missing.",
    tone: "danger",
  },
  no_market: {
    label: "No market at the anchor",
    description:
      "The anchor could not find a market to complete this transaction at an acceptable price.",
    tone: "danger",
  },
  too_small: {
    label: "Amount too small",
    description: "The amount was below the anchor's minimum for this asset.",
    tone: "danger",
  },
  too_large: {
    label: "Amount too large",
    description: "The amount was above the anchor's maximum for this asset.",
    tone: "danger",
  },
};

/**
 * Map any anchor-reported status to typed info with user copy. Unknown
 * or malformed statuses render generically and are treated as
 * non-terminal (polling continues at the compliant cadence; the user
 * can dismiss the record). Never throws.
 */
export function describeAnchorStatus(raw: unknown): AnchorStatusInfo {
  const rawStatus = typeof raw === "string" ? safeAnchorText(raw, 64) : "";
  const status = normalizeAnchorStatus(raw);
  if (status === null) {
    return {
      rawStatus,
      status: null,
      terminal: false,
      label: rawStatus ? `Anchor status: ${rawStatus}` : "Anchor status unknown",
      description:
        "The anchor reported a status Nyx does not recognise yet. It is shown as reported; Nyx will keep checking at a limited rate.",
      tone: "pending",
    };
  }
  const copy = STATUS_COPY[status];
  return {
    rawStatus: status,
    status,
    terminal: TERMINAL_SET.has(status),
    label: copy.label,
    description: copy.description,
    tone: copy.tone,
  };
}

/* ------------------------------------------------------------------ */
/* /transaction fetching and payload parsing                           */
/* ------------------------------------------------------------------ */

/** One anchor transaction to poll. */
export interface AnchorStatusTarget {
  /** Allowlisted anchor (SEP-10 config + SEP-24 transfer server). */
  anchor: AnchorConfig;
  transactionId: string;
  /** Account the SEP-10 token is issued for. */
  account: string;
  /** Defaults to "sep24". SEP-6 targets must pass `transferServerUrl`. */
  protocol?: AnchorProtocol;
  /**
   * Transfer-server base URL override. Required for SEP-6 (the
   * allowlist config currently carries only the SEP-24 server); for
   * SEP-24 it defaults to `anchor.transferServerSep24`.
   */
  transferServerUrl?: string;
  direction?: AnchorDirection;
  assetCode?: string;
  assetIssuer?: string;
}

/** Stable key for one anchor transaction (ids are only unique per anchor). */
export function anchorStatusKey(anchorId: string, transactionId: string): string {
  return `${anchorId}:${transactionId}`;
}

/** Build a polling target from a persisted SEP-24 pending record. */
export function statusTargetFromPendingRecord(
  record: PendingAnchorRecord,
  anchor: AnchorConfig
): AnchorStatusTarget {
  return {
    anchor,
    transactionId: record.id,
    account: record.account,
    protocol: "sep24",
    direction: record.direction,
    assetCode: record.assetCode,
    assetIssuer: record.assetIssuer,
  };
}

/** Last known state of one anchor transaction, as reported by the anchor. */
export interface AnchorTransactionSnapshot {
  anchorId: string;
  transactionId: string;
  protocol: AnchorProtocol;
  direction?: AnchorDirection;
  status: AnchorStatusInfo;
  amountIn?: string;
  amountOut?: string;
  amountFee?: string;
  startedAt?: string;
  completedAt?: string;
  /**
   * On-chain hash the anchor claims, validated as 64-hex. Presence here
   * is NOT confirmation — see `confirmAnchorTransactionOnHorizon` in
   * `./history` before linking to an explorer or calling it settled.
   */
  stellarTransactionId?: string;
  externalTransactionId?: string;
  /** Anchor-supplied message, already reduced to safe text. */
  message?: string;
  /** Anchor info page, only when on the allowlisted transfer origin. */
  moreInfoUrl?: string;
}

/** `/transaction` failure; `httpStatus`/`retryAfterMs` drive backoff. */
export class AnchorStatusFetchError extends AnchorError {
  readonly httpStatus?: number;
  readonly retryAfterMs?: number;
  constructor(
    code: string,
    message: string,
    opts: { httpStatus?: number; retryAfterMs?: number } = {}
  ) {
    super(code, message);
    this.name = "AnchorStatusFetchError";
    this.httpStatus = opts.httpStatus;
    this.retryAfterMs = opts.retryAfterMs;
  }
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const TX_HASH = /^[0-9a-fA-F]{64}$/;
const DECIMAL_AMOUNT = /^\d+(\.\d{1,7})?$/;

function parseAmount(raw: unknown): string | undefined {
  if (typeof raw === "string" && DECIMAL_AMOUNT.test(raw.trim())) {
    return raw.trim();
  }
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
    const text = String(raw);
    return DECIMAL_AMOUNT.test(text) ? text : undefined;
  }
  return undefined;
}

function parseIsoDate(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function parseDirection(raw: unknown): AnchorDirection | undefined {
  if (raw === "deposit") return "deposit";
  if (raw === "withdrawal" || raw === "withdraw") return "withdraw";
  return undefined;
}

/**
 * Parse a SEP-24/SEP-6 `GET /transaction` body into a snapshot. Anchor
 * payloads are untrusted: amounts must be exact decimal strings, the
 * claimed on-chain hash must be 64-hex (anything else is dropped, never
 * linked), `more_info_url` must sit on the allowlisted transfer-server
 * origin, and free text is reduced to safe text. A missing/invalid
 * status or a mismatched transaction id is an error, not a guess.
 */
export function parseAnchorTransactionPayload(
  body: unknown,
  opts: {
    anchorId: string;
    protocol: AnchorProtocol;
    expectedTransactionId?: string;
    allowedOrigin?: string;
  }
): AnchorTransactionSnapshot {
  const root =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  const tx =
    root && typeof root.transaction === "object" && root.transaction !== null
      ? (root.transaction as Record<string, unknown>)
      : null;
  if (!tx) {
    throw new AnchorStatusFetchError(
      "invalid_response",
      "The anchor returned a response Nyx could not read."
    );
  }
  const id = typeof tx.id === "string" ? tx.id.trim() : "";
  if (!SAFE_ID.test(id)) {
    throw new AnchorStatusFetchError(
      "invalid_response",
      "The anchor did not return a valid transaction id."
    );
  }
  if (opts.expectedTransactionId && id !== opts.expectedTransactionId) {
    throw new AnchorStatusFetchError(
      "invalid_response",
      "The anchor answered about a different transaction, so its status was ignored."
    );
  }
  if (typeof tx.status !== "string" || !tx.status.trim()) {
    throw new AnchorStatusFetchError(
      "invalid_response",
      "The anchor did not return a transaction status."
    );
  }
  const hash =
    typeof tx.stellar_transaction_id === "string" &&
    TX_HASH.test(tx.stellar_transaction_id.trim())
      ? tx.stellar_transaction_id.trim().toLowerCase()
      : undefined;
  let moreInfoUrl: string | undefined;
  if (typeof tx.more_info_url === "string" && opts.allowedOrigin) {
    try {
      const url = new URL(tx.more_info_url);
      if (
        isSafeAnchorUrl(url) &&
        !url.username &&
        !url.password &&
        url.origin === opts.allowedOrigin
      ) {
        moreInfoUrl = url.toString();
      }
    } catch {
      moreInfoUrl = undefined;
    }
  }
  return {
    anchorId: opts.anchorId,
    transactionId: id,
    protocol: opts.protocol,
    direction: parseDirection(tx.kind),
    status: describeAnchorStatus(tx.status),
    amountIn: parseAmount(tx.amount_in),
    amountOut: parseAmount(tx.amount_out),
    amountFee: parseAmount(tx.amount_fee),
    startedAt: parseIsoDate(tx.started_at),
    completedAt: parseIsoDate(tx.completed_at),
    stellarTransactionId: hash,
    externalTransactionId:
      typeof tx.external_transaction_id === "string" &&
      SAFE_ID.test(tx.external_transaction_id.trim())
        ? tx.external_transaction_id.trim()
        : undefined,
    message:
      typeof tx.message === "string" && tx.message.trim()
        ? safeAnchorText(tx.message)
        : undefined,
    moreInfoUrl,
  };
}

function resolveTransferServer(target: AnchorStatusTarget): URL {
  validateAnchorConfig(target.anchor);
  const protocol = target.protocol ?? "sep24";
  const raw =
    target.transferServerUrl ??
    (protocol === "sep24" ? target.anchor.transferServerSep24 : undefined);
  if (!raw) {
    throw new AnchorStatusFetchError(
      "invalid_config",
      "This anchor has no SEP-6 transfer server configured in Nyx, so its status cannot be polled."
    );
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AnchorStatusFetchError(
      "invalid_config",
      "The anchor transfer server is not a valid URL."
    );
  }
  if (!isSafeAnchorUrl(url) || url.username || url.password) {
    throw new AnchorStatusFetchError(
      "invalid_config",
      "The anchor transfer server must be an https URL without embedded credentials."
    );
  }
  return url;
}

/** Parse a `Retry-After` header (delta-seconds form) into milliseconds. */
export function parseRetryAfterMs(
  header: string | null,
  wallNowMs: number = Date.now()
): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) return Math.max(0, dateMs - wallNowMs);
  return undefined;
}

export interface AnchorStatusFetchDeps {
  fetchFn?: typeof fetch;
  /** Pre-obtained SEP-10 JWT (the poller caches and supplies this). */
  token?: string;
  /** Token provider override (tests); defaults to SEP-10 authentication. */
  getToken?: (account: string) => Promise<string>;
  /** SEP-10 signer; defaults to the unlocked session via `./auth`. */
  sign?: ChallengeSigner;
  signal?: AbortSignal;
}

/**
 * One `GET /transaction?id=…` against the allowlisted transfer server
 * with the SEP-10 JWT. Redirects are refused so the Authorization
 * header can never be bounced to another origin. Callers must respect
 * the 10s rule — {@link AnchorStatusPoller} enforces it; direct callers
 * (e.g. a manual "check status" button) must not loop this.
 */
export async function fetchAnchorTransactionStatus(
  target: AnchorStatusTarget,
  deps: AnchorStatusFetchDeps = {}
): Promise<AnchorTransactionSnapshot> {
  const protocol = target.protocol ?? "sep24";
  const base = resolveTransferServer(target);
  if (!SAFE_ID.test(target.transactionId)) {
    throw new AnchorStatusFetchError(
      "invalid_request",
      "That transaction id is not valid."
    );
  }
  const token =
    deps.token ??
    (deps.getToken
      ? await deps.getToken(target.account)
      : await authenticateWithAnchor(target.anchor, target.account, {
          fetchFn: deps.fetchFn,
          sign: deps.sign,
          signal: deps.signal,
        }));
  if (!token) {
    throw new AnchorStatusFetchError(
      "not_authenticated",
      "Authenticate with the anchor first."
    );
  }
  const url = new URL(`${base.toString().replace(/\/+$/, "")}/transaction`);
  url.searchParams.set("id", target.transactionId);
  const fetchFn = deps.fetchFn ?? fetch;
  let response: Response;
  try {
    response = await fetchFn(url.toString(), {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      redirect: "error",
      signal: deps.signal,
    });
  } catch (error) {
    if ((error as { name?: string })?.name === "AbortError") throw error;
    throw new AnchorStatusFetchError(
      "network",
      "Nyx could not reach the anchor to check the transaction status."
    );
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const rawError =
      typeof body === "object" &&
      body !== null &&
      typeof (body as Record<string, unknown>).error === "string"
        ? safeAnchorText((body as Record<string, unknown>).error as string)
        : "";
    throw new AnchorStatusFetchError(
      response.status === 401 || response.status === 403
        ? "not_authenticated"
        : "anchor_error",
      rawError || "The anchor refused the status request.",
      {
        httpStatus: response.status,
        retryAfterMs: parseRetryAfterMs(response.headers.get("retry-after")),
      }
    );
  }
  return parseAnchorTransactionPayload(body, {
    anchorId: target.anchor.id,
    protocol,
    expectedTransactionId: target.transactionId,
    allowedOrigin: base.origin,
  });
}

/**
 * Delay before the next poll. Always at least the 10s minimum: success
 * waits exactly the minimum, consecutive failures double it (20s, 40s,
 * …) up to the backoff cap, an anchor `Retry-After` can only lengthen
 * the wait, and jitter (0..`jitterMs`) is added on top — never
 * subtracted — so no combination polls more often than allowed.
 */
export function nextPollDelayMs(opts: {
  consecutiveFailures?: number;
  retryAfterMs?: number;
  minIntervalMs?: number;
  maxBackoffMs?: number;
  jitterMs?: number;
  random?: () => number;
}): number {
  const minInterval = Math.max(
    MIN_ANCHOR_POLL_INTERVAL_MS,
    opts.minIntervalMs ?? MIN_ANCHOR_POLL_INTERVAL_MS
  );
  const failures = Math.max(0, Math.floor(opts.consecutiveFailures ?? 0));
  const cap = Math.max(minInterval, opts.maxBackoffMs ?? MAX_ANCHOR_POLL_BACKOFF_MS);
  const base = failures === 0 ? minInterval : Math.min(cap, minInterval * 2 ** failures);
  const withRetryAfter = Math.max(base, opts.retryAfterMs ?? 0);
  const jitterCap = Math.max(0, opts.jitterMs ?? DEFAULT_POLL_JITTER_MS);
  const random = opts.random ?? Math.random;
  const jitter = Math.floor(Math.min(1, Math.max(0, random())) * jitterCap);
  return withRetryAfter + jitter;
}

/* ------------------------------------------------------------------ */
/* Poller                                                              */
/* ------------------------------------------------------------------ */

/** Public, render-ready view of one tracked anchor transaction. */
export interface TrackedAnchorStatus {
  key: string;
  anchorId: string;
  anchorName: string;
  transactionId: string;
  protocol: AnchorProtocol;
  account: string;
  direction?: AnchorDirection;
  assetCode?: string;
  assetIssuer?: string;
  /** Last snapshot the anchor returned, or null before the first poll. */
  snapshot: AnchorTransactionSnapshot | null;
  /** Last known status (from snapshot, record, or restored storage). */
  status: AnchorStatusInfo | null;
  terminal: boolean;
  /** True while this transaction is scheduled for further polls. */
  polling: boolean;
  inFlight: boolean;
  consecutiveFailures: number;
  /** Safe-text message from the most recent failed poll, if any. */
  lastError?: string;
  /** Wall-clock ISO time of the most recent poll attempt. */
  lastPolledAt?: string;
  /** Wall-clock ISO time the status last changed/was confirmed. */
  updatedAt?: string;
  /** Wall-clock ISO time this transaction was first tracked locally. */
  createdAt?: string;
  /**
   * True when the latest status ranks behind the previous one (anchor
   * flipped backwards or served a stale cache). The latest report is
   * still shown, flagged, rather than silently rewriting history.
   */
  statusRegressed: boolean;
  previousRawStatus?: string;
}

export interface AnchorStatusPollContext {
  signal: AbortSignal;
  /** Cached SEP-10 token for this target's anchor + account. */
  getToken: () => Promise<string>;
}

export interface AnchorStatusPollerDeps {
  /**
   * Status fetch override (tests, future transports). Defaults to
   * {@link fetchAnchorTransactionStatus} with the cached token.
   */
  fetchStatus?: (
    target: AnchorStatusTarget,
    ctx: AnchorStatusPollContext
  ) => Promise<AnchorTransactionSnapshot>;
  fetchFn?: typeof fetch;
  sign?: ChallengeSigner;
  /** Token provider override; defaults to SEP-10 authentication. */
  getToken?: (anchor: AnchorConfig, account: string) => Promise<string>;
  /** Persistence for last-known status; defaults to localStorage. */
  storage?: AnchorStorage | null;
  storageKey?: string;
  /** Resolve an allowlisted anchor by id when restoring after reload. */
  resolveAnchor?: (anchorId: string) => AnchorConfig | undefined;
  /** Monotonic clock for scheduling; defaults to `performance.now`. */
  now?: () => number;
  /** Wall clock for persisted timestamps; defaults to `Date.now`. */
  wallNow?: () => number;
  random?: () => number;
  /** Clamped to at least {@link MIN_ANCHOR_POLL_INTERVAL_MS}. */
  minIntervalMs?: number;
  maxBackoffMs?: number;
  jitterMs?: number;
  maxConcurrent?: number;
  /** Tab visibility probe; defaults to `document.visibilityState`. */
  isTabVisible?: () => boolean;
  onUpdate?: (tracked: TrackedAnchorStatus) => void;
}

interface PersistedAnchorStatus {
  anchorId: string;
  anchorName: string;
  transactionId: string;
  protocol: AnchorProtocol;
  account: string;
  direction?: AnchorDirection;
  assetCode?: string;
  assetIssuer?: string;
  rawStatus?: string;
  amountIn?: string;
  amountOut?: string;
  amountFee?: string;
  startedAt?: string;
  completedAt?: string;
  stellarTransactionId?: string;
  message?: string;
  createdAt: string;
  updatedAt: string;
  lastPolledAt?: string;
}

interface InternalEntry {
  key: string;
  target: AnchorStatusTarget | null;
  anchorId: string;
  anchorName: string;
  transactionId: string;
  protocol: AnchorProtocol;
  account: string;
  direction?: AnchorDirection;
  assetCode?: string;
  assetIssuer?: string;
  snapshot: AnchorTransactionSnapshot | null;
  status: AnchorStatusInfo | null;
  inFlight: boolean;
  consecutiveFailures: number;
  lastError?: string;
  lastAttemptMono: number | null;
  lastPolledAtWall: number | null;
  dueMono: number | null;
  createdAtWall: number;
  updatedAtWall: number;
  statusRegressed: boolean;
  previousRawStatus?: string;
  abort: AbortController | null;
  abortedForPause: boolean;
}

function defaultStorage(): AnchorStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function defaultMonoNow(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function isPersistedStatus(raw: unknown): raw is PersistedAnchorStatus {
  if (typeof raw !== "object" || raw === null) return false;
  const r = raw as Record<string, unknown>;
  return (
    typeof r.anchorId === "string" &&
    r.anchorId.length > 0 &&
    typeof r.anchorName === "string" &&
    typeof r.transactionId === "string" &&
    SAFE_ID.test(r.transactionId) &&
    (r.protocol === "sep24" || r.protocol === "sep6") &&
    typeof r.account === "string" &&
    r.account.length > 0 &&
    typeof r.createdAt === "string" &&
    Number.isFinite(Date.parse(r.createdAt)) &&
    typeof r.updatedAt === "string" &&
    Number.isFinite(Date.parse(r.updatedAt))
  );
}

/** Read a JWT `exp` claim for cache scheduling only (never trusted). */
function jwtExpiryWallMs(token: string): number | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = payload + "=".repeat((4 - (payload.length % 4)) % 4);
    const decoded =
      typeof atob === "function"
        ? atob(padded)
        : Buffer.from(padded, "base64").toString("utf8");
    const claims = JSON.parse(decoded) as Record<string, unknown>;
    return typeof claims.exp === "number" && Number.isFinite(claims.exp)
      ? claims.exp * 1000
      : null;
  } catch {
    return null;
  }
}

/** How long a token without an `exp` claim may be reused. */
const TOKEN_CACHE_FALLBACK_MS = 10 * 60 * 1000;
/** Refresh a cached token this long before its stated expiry. */
const TOKEN_REFRESH_SKEW_MS = 60 * 1000;

/**
 * Polls anchor `/transaction` endpoints for many transactions under one
 * scheduler: per-transaction ≥10s cadence, error backoff with jitter,
 * pause while hidden/locked, stagger + concurrency cap, terminal stop,
 * and reload resume from persisted snapshots.
 *
 * Typical UI wiring: construct with `resolveAnchor`, `restore()` +
 * `trackPendingRecords(...)`, `start()`, forward wallet lock state via
 * `setWalletLocked(walletStatus !== "unlocked")`, subscribe for
 * updates, and `stop()` on unmount. Tab visibility is tracked
 * automatically when a document exists.
 */
export class AnchorStatusPoller {
  private readonly deps: AnchorStatusPollerDeps;
  private readonly minIntervalMs: number;
  private readonly maxConcurrent: number;
  private readonly entries = new Map<string, InternalEntry>();
  private readonly listeners = new Set<(tracked: TrackedAnchorStatus[]) => void>();
  private readonly tokenCache = new Map<
    string,
    { token: string; expiresAtWall: number }
  >();
  private readonly tokenInFlight = new Map<string, Promise<string>>();
  /** Keys explicitly untracked here; persist must not resurrect them. */
  private readonly forgottenKeys = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private walletLocked = false;
  private tabVisibleOverride: boolean | null = null;
  private visibilityListener: (() => void) | null = null;

  constructor(deps: AnchorStatusPollerDeps = {}) {
    this.deps = deps;
    // The 10s floor is a protocol rule, not a preference: a caller
    // asking for a shorter interval gets the minimum, never less.
    this.minIntervalMs = Math.max(
      MIN_ANCHOR_POLL_INTERVAL_MS,
      deps.minIntervalMs ?? MIN_ANCHOR_POLL_INTERVAL_MS
    );
    this.maxConcurrent = Math.max(
      1,
      Math.floor(deps.maxConcurrent ?? DEFAULT_MAX_CONCURRENT_POLLS)
    );
  }

  /* ------------------------------ lifecycle ------------------------------ */

  start(): void {
    if (this.started) return;
    this.started = true;
    if (
      typeof document !== "undefined" &&
      !this.deps.isTabVisible &&
      this.tabVisibleOverride === null
    ) {
      this.visibilityListener = () => {
        if (this.isTabVisible()) this.onResume();
        else this.onPause();
      };
      document.addEventListener("visibilitychange", this.visibilityListener);
    }
    this.schedule();
  }

  /** Stop all polling and abort in-flight requests. State is kept. */
  stop(): void {
    this.started = false;
    this.clearTimer();
    for (const entry of this.entries.values()) this.abortInFlight(entry);
    if (this.visibilityListener && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.visibilityListener);
      this.visibilityListener = null;
    }
  }

  /** Forward wallet lock state from the UI (`useWallet().walletStatus`). */
  setWalletLocked(locked: boolean): void {
    if (this.walletLocked === locked) return;
    this.walletLocked = locked;
    if (locked) this.onPause();
    else this.onResume();
  }

  /**
   * Override tab visibility (tests, non-DOM hosts). Pass null to return
   * to reading the document. Hiding pauses; showing resumes under the
   * same cadence rules as unlock.
   */
  setTabVisible(visible: boolean | null): void {
    const was = this.isTabVisible();
    this.tabVisibleOverride = visible;
    const nowVisible = this.isTabVisible();
    if (was && !nowVisible) this.onPause();
    else if (!was && nowVisible) this.onResume();
  }

  subscribe(listener: (tracked: TrackedAnchorStatus[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get(key: string): TrackedAnchorStatus | undefined {
    const entry = this.entries.get(key);
    return entry ? this.toTracked(entry) : undefined;
  }

  list(): TrackedAnchorStatus[] {
    return [...this.entries.values()]
      .sort((a, b) => b.createdAtWall - a.createdAtWall)
      .map((entry) => this.toTracked(entry));
  }

  /* ------------------------------ tracking ------------------------------- */

  /**
   * Track one transaction. Idempotent per anchor+transaction: calling
   * again (re-render, resume) refreshes the target metadata but never
   * moves the next poll earlier. A terminal initial status is recorded
   * and never polled.
   */
  track(
    target: AnchorStatusTarget,
    opts: { initialRawStatus?: string; staggerMs?: number } = {}
  ): TrackedAnchorStatus {
    const key = anchorStatusKey(target.anchor.id, target.transactionId);
    this.forgottenKeys.delete(key);
    const existing = this.entries.get(key);
    if (existing) {
      existing.target = target;
      existing.anchorName = target.anchor.name;
      existing.direction = target.direction ?? existing.direction;
      existing.assetCode = target.assetCode ?? existing.assetCode;
      existing.assetIssuer = target.assetIssuer ?? existing.assetIssuer;
      if (!existing.status && opts.initialRawStatus) {
        existing.status = describeAnchorStatus(opts.initialRawStatus);
      }
      if (!this.isTerminal(existing) && existing.dueMono === null && !existing.inFlight) {
        existing.dueMono = this.earliestDue(existing, opts.staggerMs ?? 0);
      }
      this.schedule();
      return this.toTracked(existing);
    }
    const wallNow = this.wallNow();
    const entry: InternalEntry = {
      key,
      target,
      anchorId: target.anchor.id,
      anchorName: target.anchor.name,
      transactionId: target.transactionId,
      protocol: target.protocol ?? "sep24",
      account: target.account,
      direction: target.direction,
      assetCode: target.assetCode,
      assetIssuer: target.assetIssuer,
      snapshot: null,
      status: opts.initialRawStatus ? describeAnchorStatus(opts.initialRawStatus) : null,
      inFlight: false,
      consecutiveFailures: 0,
      lastAttemptMono: null,
      lastPolledAtWall: null,
      dueMono: null,
      createdAtWall: wallNow,
      updatedAtWall: wallNow,
      statusRegressed: false,
      abort: null,
      abortedForPause: false,
    };
    if (!this.isTerminal(entry)) {
      entry.dueMono = this.now() + Math.max(0, opts.staggerMs ?? 0);
    }
    this.entries.set(key, entry);
    this.persist();
    this.notify(entry);
    this.schedule();
    return this.toTracked(entry);
  }

  /**
   * Track many at once, staggering first polls across at most one
   * minimum-interval window so a backlog never fires as one burst.
   */
  trackMany(targets: readonly AnchorStatusTarget[]): TrackedAnchorStatus[] {
    const fresh = targets.filter(
      (t) => !this.entries.has(anchorStatusKey(t.anchor.id, t.transactionId))
    );
    const step =
      fresh.length <= 1
        ? 0
        : Math.min(1000, Math.floor(this.minIntervalMs / fresh.length));
    let freshIndex = 0;
    return targets.map((target) => {
      const isFresh = fresh.includes(target);
      const staggerMs = isFresh ? step * freshIndex++ : 0;
      return this.track(target, { staggerMs });
    });
  }

  /** Track every persisted SEP-24 pending record for its anchor. */
  trackPendingRecords(
    records: readonly PendingAnchorRecord[],
    anchors: readonly AnchorConfig[]
  ): TrackedAnchorStatus[] {
    const targets: AnchorStatusTarget[] = [];
    const initial = new Map<string, string | undefined>();
    for (const record of records) {
      const anchor = anchors.find((a) => a.id === record.anchorId);
      if (!anchor) continue;
      const target = statusTargetFromPendingRecord(record, anchor);
      targets.push(target);
      initial.set(anchorStatusKey(anchor.id, record.id), record.status);
    }
    const tracked = this.trackMany(targets);
    // Apply record statuses to entries that had none yet (trackMany has
    // no per-target initial status); terminal record statuses stop here.
    for (const target of targets) {
      const key = anchorStatusKey(target.anchor.id, target.transactionId);
      const entry = this.entries.get(key);
      const raw = initial.get(key);
      if (entry && !entry.status && raw) {
        entry.status = describeAnchorStatus(raw);
        if (this.isTerminal(entry)) entry.dueMono = null;
      }
    }
    this.schedule();
    return tracked;
  }

  /** Stop tracking and forget the persisted snapshot (user dismissed). */
  untrack(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.abortInFlight(entry);
    this.entries.delete(key);
    this.forgottenKeys.add(key);
    this.persist();
    this.notify(entry);
    this.schedule();
  }

  /**
   * Manual refresh request. Still bound by the 10s rule: when the
   * interval since the last attempt has not elapsed, the poll is
   * scheduled for the earliest allowed moment and this returns false.
   */
  refreshNow(key: string): boolean {
    const entry = this.entries.get(key);
    if (!entry || this.isTerminal(entry) || entry.inFlight || !entry.target) {
      return false;
    }
    const earliest = this.earliestDue(entry, 0);
    entry.dueMono = earliest;
    this.schedule();
    return earliest <= this.now() && !this.isPaused();
  }

  /**
   * Load persisted snapshots (reload resume). Non-terminal entries are
   * scheduled respecting the persisted last-attempt time — a reload
   * cannot reset the 10s clock — and staggered when several are due.
   * Terminal entries are restored for display and never polled.
   * Entries for other accounts stay in storage untouched when
   * `filter.account` is given.
   */
  restore(filter: { account?: string } = {}): TrackedAnchorStatus[] {
    const persisted = this.readPersisted();
    const wallNow = this.wallNow();
    const restored: InternalEntry[] = [];
    for (const record of persisted) {
      if (filter.account && record.account !== filter.account) continue;
      const key = anchorStatusKey(record.anchorId, record.transactionId);
      if (this.entries.has(key)) continue;
      const status = record.rawStatus ? describeAnchorStatus(record.rawStatus) : null;
      const anchor = this.deps.resolveAnchor?.(record.anchorId);
      const entry: InternalEntry = {
        key,
        target: anchor
          ? {
              anchor,
              transactionId: record.transactionId,
              account: record.account,
              protocol: record.protocol,
              direction: record.direction,
              assetCode: record.assetCode,
              assetIssuer: record.assetIssuer,
            }
          : null,
        anchorId: record.anchorId,
        anchorName: record.anchorName,
        transactionId: record.transactionId,
        protocol: record.protocol,
        account: record.account,
        direction: record.direction,
        assetCode: record.assetCode,
        assetIssuer: record.assetIssuer,
        snapshot: status
          ? {
              anchorId: record.anchorId,
              transactionId: record.transactionId,
              protocol: record.protocol,
              direction: record.direction,
              status,
              amountIn: record.amountIn,
              amountOut: record.amountOut,
              amountFee: record.amountFee,
              startedAt: record.startedAt,
              completedAt: record.completedAt,
              stellarTransactionId: record.stellarTransactionId,
              message: record.message,
            }
          : null,
        status,
        inFlight: false,
        consecutiveFailures: 0,
        lastAttemptMono: null,
        lastPolledAtWall: record.lastPolledAt ? Date.parse(record.lastPolledAt) : null,
        dueMono: null,
        createdAtWall: Date.parse(record.createdAt),
        updatedAtWall: Date.parse(record.updatedAt),
        statusRegressed: false,
        abort: null,
        abortedForPause: false,
      };
      if (!this.isTerminal(entry) && entry.target) {
        entry.dueMono = this.restoredDue(entry, wallNow);
      }
      this.entries.set(key, entry);
      restored.push(entry);
    }
    this.staggerDue(restored.filter((e) => e.dueMono !== null));
    this.schedule();
    return restored.map((entry) => this.toTracked(entry));
  }

  /* ------------------------------ internals ------------------------------ */

  private now(): number {
    return this.deps.now ? this.deps.now() : defaultMonoNow();
  }

  private wallNow(): number {
    return this.deps.wallNow ? this.deps.wallNow() : Date.now();
  }

  private isTerminal(entry: InternalEntry): boolean {
    return entry.status?.terminal === true;
  }

  private isTabVisible(): boolean {
    if (this.tabVisibleOverride !== null) return this.tabVisibleOverride;
    if (this.deps.isTabVisible) return this.deps.isTabVisible();
    if (typeof document === "undefined") return true;
    return document.visibilityState !== "hidden" && !document.hidden;
  }

  private isPaused(): boolean {
    return !this.started || this.walletLocked || !this.isTabVisible();
  }

  private onPause(): void {
    this.clearTimer();
    for (const entry of this.entries.values()) this.abortInFlight(entry);
  }

  private onResume(): void {
    if (!this.started) return;
    // Resume without a burst: nothing polls before its cadence allows,
    // and everything already due is staggered across one window.
    const due: InternalEntry[] = [];
    for (const entry of this.entries.values()) {
      if (this.isTerminal(entry) || entry.inFlight || !entry.target) continue;
      const earliest = this.earliestDue(entry, 0);
      entry.dueMono =
        entry.dueMono === null ? earliest : Math.max(entry.dueMono, earliest);
      if (entry.dueMono <= this.now() + this.minIntervalMs) due.push(entry);
    }
    this.staggerDue(due);
    this.schedule();
  }

  /** Earliest monotonic time this entry may poll again. */
  private earliestDue(entry: InternalEntry, staggerMs: number): number {
    const now = this.now();
    const cadenceFloor =
      entry.lastAttemptMono === null ? now : entry.lastAttemptMono + this.minIntervalMs;
    return Math.max(now, cadenceFloor) + Math.max(0, staggerMs);
  }

  private restoredDue(entry: InternalEntry, wallNow: number): number {
    const now = this.now();
    if (entry.lastPolledAtWall === null) return now;
    const elapsed = wallNow - entry.lastPolledAtWall;
    // Clock moved backwards (persisted attempt is in the future) or the
    // interval has not elapsed: wait out the remainder. A long absence
    // polls once promptly — never a catch-up burst.
    if (elapsed < this.minIntervalMs) {
      return now + (this.minIntervalMs - Math.max(0, elapsed));
    }
    return now;
  }

  private staggerDue(entries: InternalEntry[]): void {
    const sorted = [...entries].sort((a, b) => (a.dueMono ?? 0) - (b.dueMono ?? 0));
    if (sorted.length <= 1) return;
    const step = Math.min(1000, Math.floor(this.minIntervalMs / sorted.length));
    const now = this.now();
    sorted.forEach((entry, index) => {
      if (entry.dueMono === null) return;
      // Only stagger entries that are due now-ish; a future backoff due
      // time is never pulled earlier, and staggering only ever delays.
      if (entry.dueMono <= now + step) {
        entry.dueMono = Math.max(entry.dueMono, now + step * index);
      }
    });
  }

  private abortInFlight(entry: InternalEntry): void {
    if (entry.inFlight && entry.abort) {
      entry.abortedForPause = true;
      entry.abort.abort();
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private schedule(): void {
    this.clearTimer();
    if (this.isPaused()) return;
    const now = this.now();
    // Launch everything due, up to the concurrency cap.
    const due = [...this.entries.values()]
      .filter(
        (e) =>
          !this.isTerminal(e) &&
          !e.inFlight &&
          e.target !== null &&
          e.dueMono !== null &&
          e.dueMono <= now
      )
      .sort((a, b) => (a.dueMono ?? 0) - (b.dueMono ?? 0));
    let inFlight = [...this.entries.values()].filter((e) => e.inFlight).length;
    for (const entry of due) {
      if (inFlight >= this.maxConcurrent) break;
      inFlight += 1;
      void this.poll(entry);
    }
    // Arm one timer for the next future due time. Entries blocked only
    // by the concurrency cap are launched from poll completion.
    const nextDue = [...this.entries.values()]
      .filter(
        (e) =>
          !this.isTerminal(e) &&
          !e.inFlight &&
          e.target !== null &&
          e.dueMono !== null &&
          e.dueMono > now
      )
      .reduce<number | null>(
        (min, e) => (min === null ? e.dueMono : Math.min(min, e.dueMono ?? min)),
        null
      );
    if (nextDue !== null) {
      this.timer = setTimeout(
        () => {
          this.timer = null;
          this.schedule();
        },
        Math.max(0, nextDue - now)
      );
    }
  }

  private async poll(entry: InternalEntry): Promise<void> {
    const target = entry.target;
    if (!target || entry.inFlight || this.isTerminal(entry)) return;
    // Final cadence guard at the moment of the request, whatever path
    // scheduled this poll (error, visibility, lock, manual refresh).
    if (
      entry.lastAttemptMono !== null &&
      this.now() - entry.lastAttemptMono < this.minIntervalMs
    ) {
      entry.dueMono = entry.lastAttemptMono + this.minIntervalMs;
      this.schedule();
      return;
    }
    entry.inFlight = true;
    entry.abortedForPause = false;
    entry.lastAttemptMono = this.now();
    entry.lastPolledAtWall = this.wallNow();
    const abort = new AbortController();
    entry.abort = abort;
    this.persist();
    this.notify(entry);
    try {
      const fetchStatus =
        this.deps.fetchStatus ??
        (async (t: AnchorStatusTarget, ctx: AnchorStatusPollContext) =>
          fetchAnchorTransactionStatus(t, {
            fetchFn: this.deps.fetchFn,
            sign: this.deps.sign,
            token: await ctx.getToken(),
            signal: ctx.signal,
          }));
      const snapshot = await fetchStatus(target, {
        signal: abort.signal,
        getToken: () => this.tokenFor(target),
      });
      if (this.entries.get(entry.key) !== entry) return;
      const previous = entry.status;
      entry.snapshot = snapshot;
      entry.status = snapshot.status;
      entry.direction = snapshot.direction ?? entry.direction;
      entry.consecutiveFailures = 0;
      entry.lastError = undefined;
      entry.updatedAtWall = this.wallNow();
      entry.statusRegressed =
        previous?.status != null &&
        snapshot.status.status != null &&
        STATUS_RANK[snapshot.status.status] < STATUS_RANK[previous.status];
      entry.previousRawStatus = entry.statusRegressed ? previous?.rawStatus : undefined;
      entry.dueMono = this.isTerminal(entry)
        ? null
        : this.now() +
          nextPollDelayMs({
            consecutiveFailures: 0,
            minIntervalMs: this.minIntervalMs,
            maxBackoffMs: this.deps.maxBackoffMs,
            jitterMs: this.deps.jitterMs,
            random: this.deps.random,
          });
    } catch (error) {
      if (this.entries.get(entry.key) !== entry) return;
      if (entry.abortedForPause || abort.signal.aborted) {
        // Paused mid-flight (hidden/locked/stopped): not a failure, and
        // the attempt still counts against the cadence on resume.
        entry.dueMono = (entry.lastAttemptMono ?? this.now()) + this.minIntervalMs;
      } else {
        entry.consecutiveFailures += 1;
        entry.lastError =
          error instanceof AnchorError
            ? error.message
            : "Nyx could not check the anchor status. It will retry automatically.";
        const fetchError = error instanceof AnchorStatusFetchError ? error : null;
        if (fetchError?.httpStatus === 401 || fetchError?.httpStatus === 403) {
          this.invalidateToken(target);
        }
        entry.dueMono =
          this.now() +
          nextPollDelayMs({
            consecutiveFailures: entry.consecutiveFailures,
            retryAfterMs: fetchError?.retryAfterMs,
            minIntervalMs: this.minIntervalMs,
            maxBackoffMs: this.deps.maxBackoffMs,
            jitterMs: this.deps.jitterMs,
            random: this.deps.random,
          });
      }
    } finally {
      entry.inFlight = false;
      entry.abort = null;
      if (this.entries.get(entry.key) === entry) {
        this.persist();
        this.notify(entry);
      }
      this.schedule();
    }
  }

  private tokenKey(target: AnchorStatusTarget): string {
    return `${target.anchor.id}:${target.account}`;
  }

  private invalidateToken(target: AnchorStatusTarget): void {
    this.tokenCache.delete(this.tokenKey(target));
  }

  private async tokenFor(target: AnchorStatusTarget): Promise<string> {
    const key = this.tokenKey(target);
    const cached = this.tokenCache.get(key);
    if (cached && cached.expiresAtWall - TOKEN_REFRESH_SKEW_MS > this.wallNow()) {
      return cached.token;
    }
    const inFlight = this.tokenInFlight.get(key);
    if (inFlight) return inFlight;
    const promise = (async () => {
      const token = this.deps.getToken
        ? await this.deps.getToken(target.anchor, target.account)
        : await authenticateWithAnchor(target.anchor, target.account, {
            fetchFn: this.deps.fetchFn,
            sign: this.deps.sign,
          });
      const expiry = jwtExpiryWallMs(token);
      this.tokenCache.set(key, {
        token,
        expiresAtWall: expiry ?? this.wallNow() + TOKEN_CACHE_FALLBACK_MS,
      });
      return token;
    })().finally(() => {
      this.tokenInFlight.delete(key);
    });
    this.tokenInFlight.set(key, promise);
    return promise;
  }

  private toTracked(entry: InternalEntry): TrackedAnchorStatus {
    return {
      key: entry.key,
      anchorId: entry.anchorId,
      anchorName: entry.anchorName,
      transactionId: entry.transactionId,
      protocol: entry.protocol,
      account: entry.account,
      direction: entry.direction,
      assetCode: entry.assetCode,
      assetIssuer: entry.assetIssuer,
      snapshot: entry.snapshot,
      status: entry.status,
      terminal: this.isTerminal(entry),
      polling: !this.isTerminal(entry) && entry.target !== null && this.started,
      inFlight: entry.inFlight,
      consecutiveFailures: entry.consecutiveFailures,
      lastError: entry.lastError,
      lastPolledAt:
        entry.lastPolledAtWall !== null
          ? new Date(entry.lastPolledAtWall).toISOString()
          : undefined,
      updatedAt: new Date(entry.updatedAtWall).toISOString(),
      createdAt: new Date(entry.createdAtWall).toISOString(),
      statusRegressed: entry.statusRegressed,
      previousRawStatus: entry.previousRawStatus,
    };
  }

  private notify(entry: InternalEntry): void {
    this.deps.onUpdate?.(this.toTracked(entry));
    if (this.listeners.size > 0) {
      const list = this.list();
      for (const listener of this.listeners) listener(list);
    }
  }

  /* ---------------------------- persistence ------------------------------ */

  private storage(): AnchorStorage | null {
    return this.deps.storage === undefined ? defaultStorage() : this.deps.storage;
  }

  private readPersisted(): PersistedAnchorStatus[] {
    const storage = this.storage();
    if (!storage) return [];
    let parsed: unknown;
    try {
      const raw = storage.getItem(this.deps.storageKey ?? ANCHOR_STATUS_STORAGE_KEY);
      if (!raw) return [];
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    const wallNow = this.wallNow();
    const byKey = new Map<string, PersistedAnchorStatus>();
    for (const item of parsed) {
      if (!isPersistedStatus(item)) continue;
      // Storage is not trusted input: re-validate every field we keep.
      const clean: PersistedAnchorStatus = {
        anchorId: item.anchorId,
        anchorName: safeAnchorText(item.anchorName, 80),
        transactionId: item.transactionId,
        protocol: item.protocol,
        account: item.account,
        direction: parseDirection(item.direction),
        assetCode: typeof item.assetCode === "string" ? item.assetCode : undefined,
        assetIssuer: typeof item.assetIssuer === "string" ? item.assetIssuer : undefined,
        rawStatus:
          typeof item.rawStatus === "string"
            ? safeAnchorText(item.rawStatus, 64)
            : undefined,
        amountIn: parseAmount(item.amountIn),
        amountOut: parseAmount(item.amountOut),
        amountFee: parseAmount(item.amountFee),
        startedAt: parseIsoDate(item.startedAt),
        completedAt: parseIsoDate(item.completedAt),
        stellarTransactionId:
          typeof item.stellarTransactionId === "string" &&
          TX_HASH.test(item.stellarTransactionId)
            ? item.stellarTransactionId.toLowerCase()
            : undefined,
        message:
          typeof item.message === "string" ? safeAnchorText(item.message) : undefined,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        lastPolledAt: parseIsoDate(item.lastPolledAt),
      };
      if (wallNow - Date.parse(clean.updatedAt) > ANCHOR_STATUS_MAX_AGE_MS) {
        continue;
      }
      byKey.set(anchorStatusKey(clean.anchorId, clean.transactionId), clean);
    }
    return [...byKey.values()];
  }

  private persist(): void {
    const storage = this.storage();
    if (!storage) return;
    // Merge with what is already stored so entries this poller is not
    // tracking (another account, another view) are never clobbered.
    const merged = new Map<string, PersistedAnchorStatus>();
    for (const record of this.readPersisted()) {
      const key = anchorStatusKey(record.anchorId, record.transactionId);
      if (!this.forgottenKeys.has(key)) merged.set(key, record);
    }
    for (const entry of this.entries.values()) {
      merged.set(entry.key, {
        anchorId: entry.anchorId,
        anchorName: entry.anchorName,
        transactionId: entry.transactionId,
        protocol: entry.protocol,
        account: entry.account,
        direction: entry.direction,
        assetCode: entry.assetCode,
        assetIssuer: entry.assetIssuer,
        rawStatus: entry.status?.rawStatus || undefined,
        amountIn: entry.snapshot?.amountIn,
        amountOut: entry.snapshot?.amountOut,
        amountFee: entry.snapshot?.amountFee,
        startedAt: entry.snapshot?.startedAt,
        completedAt: entry.snapshot?.completedAt,
        stellarTransactionId: entry.snapshot?.stellarTransactionId,
        message: entry.snapshot?.message,
        createdAt: new Date(entry.createdAtWall).toISOString(),
        updatedAt: new Date(entry.updatedAtWall).toISOString(),
        lastPolledAt:
          entry.lastPolledAtWall !== null
            ? new Date(entry.lastPolledAtWall).toISOString()
            : undefined,
      });
    }
    const records = [...merged.values()]
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, MAX_PERSISTED_ANCHOR_STATUSES);
    try {
      storage.setItem(
        this.deps.storageKey ?? ANCHOR_STATUS_STORAGE_KEY,
        JSON.stringify(records)
      );
    } catch {
      // Storage full/blocked: in-memory state still drives this session.
    }
  }
}
