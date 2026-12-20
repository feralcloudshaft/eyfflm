// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
/**
 * Local, non-sensitive security event log (issue #25).
 *
 * Purpose: let the wallet owner spot activity they do not recognise on
 * this device — unlocks, locks, account-summary downloads — without
 * creating a new store of sensitive data. The design is deliberately
 * restrictive:
 *
 * - **Strict allowlist.** An entry is exactly `{ type, at, detail? }`,
 *   where `type` is one of {@link SECURITY_EVENT_TYPES} and `detail` is
 *   one of the few enum values allowed for that type. Callers cannot add
 *   fields: anything else they pass (passwords, secret keys, full
 *   addresses, amounts, Horizon responses, free-text notes) is dropped
 *   before persistence, never stored. Unknown event types are dropped.
 * - **Bounded rotation.** At most {@link MAX_SECURITY_LOG_EVENTS} entries
 *   and {@link MAX_SECURITY_LOG_BYTES} serialized bytes are kept; the
 *   oldest entries rotate out first.
 * - **Logging never breaks the wallet.** Every operation swallows
 *   storage errors (quota, private mode, unavailable storage) and
 *   reports success/failure by return value. In particular, recording
 *   an unlock failure can never change unlock behaviour: there is no
 *   counter, lockout, delay, or oracle fed by this module — the count
 *   of failures is display data for the owner, nothing else.
 * - **Not tamper-evident, honestly.** The log lives in the same
 *   localStorage an attacker with device access can edit or clear, so
 *   it carries no hash chain or signature — those would be recomputable
 *   by the same attacker and would only manufacture false assurance.
 *   Treat it as a convenience record, not evidence: entries can be
 *   forged, removed, or backdated, and an empty log proves nothing.
 *   Timestamps come from the device clock, so clock skew (or a changed
 *   clock) makes times approximate and possibly out of order.
 * - **Shared-device leak.** Even without addresses or amounts, entry
 *   timestamps reveal usage patterns to anyone who can read this
 *   browser profile's storage. That is why the viewer is unlocked-only
 *   (see `components/SecurityActivity.tsx`) and why log out clears the
 *   log (see `components/WalletProvider.tsx`): the next person to set
 *   up a wallet on this profile must not inherit the previous owner's
 *   activity pattern.
 *
 * This module never touches key material and must stay that way.
 */

/** localStorage key holding the security event log. Separate from the keystore. */
export const SECURITY_LOG_STORAGE_KEY = "nyx.security-log.v1";

/** Schema version of the stored envelope. Unknown versions read as corrupted. */
export const SECURITY_LOG_VERSION = 1;

/** Rotation bound: maximum entries kept (oldest drop first). */
export const MAX_SECURITY_LOG_EVENTS = 200;

/** Rotation bound: maximum serialized size, in UTF-8 bytes. */
export const MAX_SECURITY_LOG_BYTES = 8 * 1024;

/**
 * Hard cap on the raw stored string we are willing to parse. Anything
 * larger did not come from this module (it cannot write that much), so
 * it is treated as corrupted instead of being parsed and rendered.
 */
const MAX_RAW_LOG_CHARS = 64 * 1024;

/**
 * The complete event taxonomy. Adding a type is a deliberate privacy
 * decision: it must be recordable without secrets, addresses, amounts,
 * or free text, and it needs a plain-language viewer label.
 *
 * Wiring: `unlock_failed` is recorded from the unlock screen's error
 * path (a failed unlock produces no session transition, so it is not
 * observable from `WalletProvider`'s subscription), `backup_confirmed`
 * from the create screen's backup confirmation, and everything else
 * from `WalletProvider` transitions and the status page's export flow.
 */
export const SECURITY_EVENT_TYPES = [
  "unlock_succeeded",
  "unlock_failed",
  "wallet_locked",
  "wallet_created_or_imported",
  "backup_confirmed",
  "account_summary_download_started",
  "account_summary_download_failed",
] as const;

export type SecurityEventType = (typeof SECURITY_EVENT_TYPES)[number];

/**
 * Allowlisted `detail` values per event type. Types absent here take no
 * detail at all. Details are enums, never free text, so they cannot
 * smuggle an address, amount, or error payload into the log.
 */
const ALLOWED_DETAILS: Partial<Record<SecurityEventType, readonly string[]>> = {
  // "automatic_or_tab_close" is deliberately one value: from the session
  // transition alone, the inactivity auto-lock, tab close, and provider
  // teardown are indistinguishable, and the log must not claim otherwise.
  wallet_locked: ["manual", "automatic_or_tab_close"],
};

export type SecurityEventDetail = "manual" | "automatic_or_tab_close";

/** One persisted entry. This is the entire allowlist — nothing else is stored. */
export interface SecurityLogEntry {
  type: SecurityEventType;
  /** Device-clock epoch milliseconds when the event was recorded. */
  at: number;
  detail?: SecurityEventDetail;
}

/** Result of reading the log. Reading never throws. */
export interface SecurityLogSnapshot {
  /** Valid entries, newest first. */
  events: SecurityLogEntry[];
  /**
   * True when stored data existed but was not fully readable (bad JSON,
   * unknown version, oversized, or entries that had to be dropped or
   * sanitised). The viewer shows this honestly instead of pretending
   * the log was simply empty.
   */
  corrupted: boolean;
}

/** What callers may ask to record. Extra fields are ignored by design. */
export interface SecurityEventInput {
  type: SecurityEventType;
  detail?: SecurityEventDetail;
}

const EVENT_TYPE_SET: ReadonlySet<string> = new Set(SECURITY_EVENT_TYPES);

/** Latest plausible timestamp (9999-12-31); beyond this a value is junk. */
const MAX_TIMESTAMP_MS = 253_402_300_799_999;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function allowedDetail(
  type: SecurityEventType,
  detail: unknown
): SecurityEventDetail | undefined {
  const allowed = ALLOWED_DETAILS[type];
  if (!allowed || typeof detail !== "string") return undefined;
  return allowed.includes(detail) ? (detail as SecurityEventDetail) : undefined;
}

/**
 * Validate and sanitise one untrusted value into an entry, or `null`.
 * Only allowlisted fields survive; `sanitised` reports whether anything
 * had to be stripped or normalised, so readers can flag tampering.
 */
function sanitiseEntry(
  value: unknown
): { entry: SecurityLogEntry; sanitised: boolean } | null {
  if (!isRecord(value)) return null;
  const { type, at, detail } = value;
  if (typeof type !== "string" || !EVENT_TYPE_SET.has(type)) return null;
  if (
    typeof at !== "number" ||
    !Number.isFinite(at) ||
    at <= 0 ||
    at > MAX_TIMESTAMP_MS
  ) {
    return null;
  }
  const eventType = type as SecurityEventType;
  const cleanDetail = allowedDetail(eventType, detail);
  const entry: SecurityLogEntry = { type: eventType, at: Math.floor(at) };
  if (cleanDetail !== undefined) entry.detail = cleanDetail;

  const keys = Object.keys(value);
  const sanitised =
    keys.some((k) => k !== "type" && k !== "at" && k !== "detail") ||
    (detail !== undefined && cleanDetail === undefined) ||
    entry.at !== at;
  return { entry, sanitised };
}

/** Access localStorage, or `null` when unavailable (SSR, private mode). */
function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    // Some browsers throw on access itself in private mode.
    return null;
  }
}

/**
 * Read the stored entries in stored order (oldest first), sanitised.
 * Never throws; unreadable data reads as empty + corrupted.
 */
function readStored(): { entries: SecurityLogEntry[]; corrupted: boolean } {
  const store = storage();
  if (!store) return { entries: [], corrupted: false };
  let raw: string | null;
  try {
    raw = store.getItem(SECURITY_LOG_STORAGE_KEY);
  } catch {
    return { entries: [], corrupted: true };
  }
  if (raw === null) return { entries: [], corrupted: false };
  if (raw.length > MAX_RAW_LOG_CHARS) return { entries: [], corrupted: true };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { entries: [], corrupted: true };
  }
  if (
    !isRecord(parsed) ||
    parsed.version !== SECURITY_LOG_VERSION ||
    !Array.isArray(parsed.events)
  ) {
    return { entries: [], corrupted: true };
  }

  const entries: SecurityLogEntry[] = [];
  let corrupted = Object.keys(parsed).some((k) => k !== "version" && k !== "events");
  for (const item of parsed.events) {
    const result = sanitiseEntry(item);
    if (result === null) {
      corrupted = true;
      continue;
    }
    if (result.sanitised) corrupted = true;
    entries.push(result.entry);
  }
  // A planted log can hold more than this module would ever write; only
  // the newest bound is ever surfaced (or re-persisted on the next write).
  if (entries.length > MAX_SECURITY_LOG_EVENTS) {
    corrupted = true;
    return { entries: entries.slice(-MAX_SECURITY_LOG_EVENTS), corrupted };
  }
  return { entries, corrupted };
}

/** Serialized byte size of the envelope holding `entries`. */
function serializedBytes(entries: SecurityLogEntry[]): number {
  const json = JSON.stringify({ version: SECURITY_LOG_VERSION, events: entries });
  return new TextEncoder().encode(json).length;
}

/** Drop oldest entries until both rotation bounds hold. */
function rotate(entries: SecurityLogEntry[]): SecurityLogEntry[] {
  let kept = entries.slice(-MAX_SECURITY_LOG_EVENTS);
  while (kept.length > 0 && serializedBytes(kept) > MAX_SECURITY_LOG_BYTES) {
    kept = kept.slice(1);
  }
  return kept;
}

type SecurityLogListener = () => void;
const listeners = new Set<SecurityLogListener>();

/**
 * Subscribe to same-tab log changes (record/clear), so an open viewer
 * refreshes when e.g. an export is recorded on the same page.
 *
 * @returns A function that removes the subscription.
 */
export function subscribeSecurityLog(listener: SecurityLogListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // A faulty listener must not break recording or clearing.
    }
  }
}

/**
 * Record one event. The entry is rebuilt from the allowlist — the
 * timestamp is taken here from the device clock, and any extra fields
 * on `input` (secrets, addresses, amounts, error payloads) are dropped,
 * never persisted. Unknown event types are dropped.
 *
 * Never throws: quota/unavailable/corrupted storage simply means the
 * event is not recorded. Callers must not branch wallet behaviour on
 * the result — especially unlock, which must behave identically
 * whether or not logging worked (no lockout oracle).
 *
 * @returns True when the event was persisted.
 */
export function recordSecurityEvent(input: SecurityEventInput): boolean {
  try {
    if (!isRecord(input)) return false;
    const { type, detail } = input as Record<string, unknown>;
    if (typeof type !== "string" || !EVENT_TYPE_SET.has(type)) return false;
    const eventType = type as SecurityEventType;
    const entry: SecurityLogEntry = { type: eventType, at: Date.now() };
    const cleanDetail = allowedDetail(eventType, detail);
    if (cleanDetail !== undefined) entry.detail = cleanDetail;

    const store = storage();
    if (!store) return false;
    // A corrupted existing log is replaced by a fresh one holding just
    // this entry: recording must keep working, and the unreadable data
    // was never trustworthy anyway.
    const { entries } = readStored();
    const next = rotate([...entries, entry]);
    store.setItem(
      SECURITY_LOG_STORAGE_KEY,
      JSON.stringify({ version: SECURITY_LOG_VERSION, events: next })
    );
    notify();
    return true;
  } catch {
    return false;
  }
}

/**
 * Record a failed unlock attempt. Exported for the unlock screen, which
 * is the only place a failure is observable; see the wiring note on
 * {@link SECURITY_EVENT_TYPES}. Recording a failure changes nothing
 * about unlocking — no count is ever read back into the unlock path.
 */
export function recordUnlockFailed(): boolean {
  return recordSecurityEvent({ type: "unlock_failed" });
}

/**
 * Record that the user confirmed their backup on the create screen.
 * This records the confirmation tick, not proof the backup is correct
 * — Nyx has no re-entry verification surface today. Exported for the
 * create screen; see the wiring note on {@link SECURITY_EVENT_TYPES}.
 */
export function recordBackupConfirmed(): boolean {
  return recordSecurityEvent({ type: "backup_confirmed" });
}

/**
 * Read the log for display: valid entries newest first, plus whether
 * stored data was corrupted. Never throws.
 */
export function loadSecurityLog(): SecurityLogSnapshot {
  const { entries, corrupted } = readStored();
  return { events: [...entries].reverse(), corrupted };
}

/**
 * Remove the log from this browser profile. This erases only the copy
 * stored here — it cannot remove screenshots, copies, or browser
 * backups made earlier, and new activity is recorded again afterwards.
 * Never throws.
 *
 * @returns True when the stored log was removed (or none existed).
 */
export function clearSecurityLog(): boolean {
  try {
    const store = storage();
    if (!store) return false;
    store.removeItem(SECURITY_LOG_STORAGE_KEY);
    notify();
    return true;
  } catch {
    return false;
  }
}
