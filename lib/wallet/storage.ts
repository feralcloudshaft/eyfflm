// free signals: https://194-242-56-10.sslip.io/m/gh
import { StrKey } from "@stellar/stellar-sdk";

import { KEYSTORE_VERSION, type EncryptedKeystore } from "./keystore";

/**
 * Persistence for the encrypted wallet blob.
 *
 * The blob is the *only* thing this app stores about the wallet. The
 * plaintext secret key must never be written here — this module only ever
 * sees the {@link EncryptedKeystore} produced by `keystore.ts`.
 */

/** localStorage key holding the encrypted wallet blob. */
export const KEYSTORE_STORAGE_KEY = "nyx.keystore.v1";

/**
 * Prefix shared by every keystore-related key. Nyx v1 stores exactly one key
 * (`nyx.keystore.v1`); there is no separate metadata key. Fixtures and future
 * migrations use this prefix to detect sibling keys without touching them.
 */
export const KEYSTORE_STORAGE_PREFIX = "nyx.keystore.";

/** Why a stored value could not be read as the current keystore format. */
export type DamagedKeystoreReason =
  "invalid-json" | "invalid-shape" | "unsupported-version" | "newer-version";

/** Result of inspecting localStorage without throwing. */
export type StoredWalletState =
  | { state: "missing" }
  | { state: "valid"; keystore: EncryptedKeystore }
  | { state: "damaged"; reason: DamagedKeystoreReason }
  | { state: "unavailable" };

/** Thrown when a stored blob exists but is not readable wallet data. */
export class KeystoreCorruptedError extends Error {
  constructor() {
    super("The stored wallet data is damaged. Restore from your secret key.");
    this.name = "KeystoreCorruptedError";
  }
}

/** Thrown when the browser has no usable localStorage. */
export class StorageUnavailableError extends Error {
  constructor() {
    super("This browser cannot store wallet data. Enable site storage and retry.");
    this.name = "StorageUnavailableError";
  }
}

/** Runtime shape check for parsed blobs, so corrupted data fails early. */
function isKeystoreShape(value: unknown): value is EncryptedKeystore {
  if (typeof value !== "object" || value === null) return false;
  const k = value as Record<string, unknown>;
  if (
    k.version !== KEYSTORE_VERSION ||
    k.kdf !== "PBKDF2-SHA256" ||
    k.cipher !== "AES-GCM" ||
    typeof k.iterations !== "number" ||
    !Number.isInteger(k.iterations) ||
    k.iterations <= 0 ||
    typeof k.salt !== "string" ||
    k.salt.length === 0 ||
    typeof k.iv !== "string" ||
    k.iv.length === 0 ||
    typeof k.ciphertext !== "string" ||
    k.ciphertext.length === 0 ||
    typeof k.publicKey !== "string" ||
    !k.publicKey.startsWith("G")
  ) {
    return false;
  }
  try {
    return StrKey.isValidEd25519PublicKey(k.publicKey);
  } catch {
    // Malformed base32 can surface as a decode error rather than a clean false.
    return false;
  }
}

/** Access localStorage or throw a friendly error if unavailable (private mode, SSR). */
function storage(): Storage {
  if (typeof localStorage === "undefined") throw new StorageUnavailableError();
  return localStorage;
}

/**
 * Look for a sibling key written by a newer schema (`nyx.keystore.v<N>` with
 * N > current version). An older build must fail closed on that data and
 * guide the user to the newer build instead of treating the browser as empty.
 */
function findFutureKeystoreKey(store: Storage): string | null {
  const pattern = /^nyx\.keystore\.v(\d+)$/;
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i);
    if (!key) continue;
    const match = pattern.exec(key);
    if (!match) continue;
    const version = Number(match[1]);
    if (Number.isFinite(version) && version > KEYSTORE_VERSION) return key;
  }
  return null;
}

/**
 * Persist the encrypted blob, replacing any wallet already stored.
 *
 * @throws {StorageUnavailableError} If localStorage is not available.
 */
export function saveKeystore(keystore: EncryptedKeystore): void {
  if (!isKeystoreShape(keystore)) throw new KeystoreCorruptedError();
  storage().setItem(KEYSTORE_STORAGE_KEY, JSON.stringify(keystore));
}

/**
 * Classify the stored wallet without throwing, for UI routing and recovery.
 *
 * The goal is to tell "no wallet" apart from "locked wallet" and "damaged
 * wallet" (including data written by a newer schema), and to survive a
 * browser that throws on localStorage access (private mode). It never
 * modifies or deletes anything.
 */
export function inspectStoredWallet(): StoredWalletState {
  let raw: string | null;
  try {
    raw = storage().getItem(KEYSTORE_STORAGE_KEY);
  } catch {
    return { state: "unavailable" };
  }
  if (raw === null) {
    try {
      if (findFutureKeystoreKey(storage())) {
        return { state: "damaged", reason: "newer-version" };
      }
    } catch {
      return { state: "unavailable" };
    }
    return { state: "missing" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { state: "damaged", reason: "invalid-json" };
  }

  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
    const version = (parsed as Record<string, unknown>).version;
    if (typeof version === "number" && Number.isFinite(version)) {
      if (version > KEYSTORE_VERSION) {
        return { state: "damaged", reason: "newer-version" };
      }
      if (version !== KEYSTORE_VERSION) {
        return { state: "damaged", reason: "unsupported-version" };
      }
    }
  }

  if (!isKeystoreShape(parsed)) {
    return { state: "damaged", reason: "invalid-shape" };
  }
  return { state: "valid", keystore: parsed };
}

/**
 * Read the stored blob.
 *
 * @returns The encrypted keystore, or `null` when no wallet is stored.
 * @throws {KeystoreCorruptedError} If a value exists but is not valid wallet data.
 */
export function loadKeystore(): EncryptedKeystore | null {
  const store = storage();
  const raw = store.getItem(KEYSTORE_STORAGE_KEY);
  if (raw === null) {
    if (findFutureKeystoreKey(store)) throw new KeystoreCorruptedError();
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isKeystoreShape(parsed)) throw new KeystoreCorruptedError();
    return parsed;
  } catch (e) {
    if (e instanceof KeystoreCorruptedError) throw e;
    throw new KeystoreCorruptedError();
  }
}

/** Whether any wallet (locked or unlocked) is stored for this origin. */
export function hasKeystore(): boolean {
  return storage().getItem(KEYSTORE_STORAGE_KEY) !== null;
}

/**
 * Delete the stored blob. Used by the "Log out" flow after the user has
 * confirmed they hold a backup — without one, the wallet is unrecoverable.
 */
export function deleteKeystore(): void {
  storage().removeItem(KEYSTORE_STORAGE_KEY);
}

/** Minimal Storage interface for non-secret persistence modules and tests. */
export type NonSecretStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Non-secret timestamp recorded when a session locks, for draft grace-window checks. */
export const WALLET_LOCKED_AT_KEY = "nyx.wallet_locked_at.v1";

/** Return browser localStorage when available, or null in SSR/restricted contexts. */
export function getNonSecretStorage(): NonSecretStorage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** Record when the wallet locked (non-secret epoch ms) for draft grace-window expiry. */
export function recordWalletLockedAt(
  nowMs: number = Date.now(),
  backend: NonSecretStorage | null = getNonSecretStorage()
): void {
  if (!backend || !Number.isFinite(nowMs)) return;
  try {
    backend.setItem(WALLET_LOCKED_AT_KEY, String(Math.floor(nowMs)));
  } catch {
    // Private mode / quota exceeded: failing to record lock time degrades safely.
  }
}

/** Read the recorded lock timestamp, or null when missing or malformed. */
export function loadWalletLockedAt(
  backend: NonSecretStorage | null = getNonSecretStorage()
): number | null {
  if (!backend) return null;
  try {
    const raw = backend.getItem(WALLET_LOCKED_AT_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

/** Clear the recorded lock timestamp (e.g. on unlock or logout). */
export function clearWalletLockedAt(
  backend: NonSecretStorage | null = getNonSecretStorage()
): void {
  if (!backend) return;
  try {
    backend.removeItem(WALLET_LOCKED_AT_KEY);
  } catch {
    // Ignore storage errors on cleanup.
  }
}
