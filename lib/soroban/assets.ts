// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
import type { StellarNetwork } from "../env";
import { stellarConfig } from "../stellar/config";
import { isValidContractId } from "../stellar/validation";

/**
 * Contract-asset model + user-managed local watchlist (issue #68).
 *
 * A Soroban token balance is identified by its contract id alone. The
 * symbol/name a contract reports about itself are untrusted display
 * metadata (any contract can claim to be "USDC"), so they never appear in
 * this model: identity here is the C-address, and the UI always shows it.
 *
 * The watchlist is local-only (browser localStorage), starts empty — Nyx
 * endorses no token by default — and is scoped per network, matching the
 * saved-contracts store. Nothing here signs, submits, or creates a
 * trustline; it only remembers which contracts the user asked to watch.
 */

export const CONTRACT_WATCHLIST_KEY = "nyx.soroban.watchlist.v1";
/** Upper bound so a pasted/corrupt list cannot fan out unbounded RPC work. */
export const MAX_WATCHLIST_CONTRACTS = 200;
const MAX_JSON_LENGTH = 1_000_000;

/**
 * Reference to a Soroban contract asset, as distinct from a classic
 * code+issuer trustline asset. `kind` makes the two impossible to confuse
 * in a shared asset selector.
 */
export interface ContractAssetRef {
  kind: "soroban-contract";
  contractId: string;
}

/** One watchlist entry: a contract asset the user chose to watch. */
export interface WatchlistEntry extends ContractAssetRef {
  network: StellarNetwork;
  addedAt: number;
}

export interface WatchlistStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Validate user input as a contract id for the watchlist.
 *
 * @returns The trimmed contract id.
 * @throws {Error} Plain-language message when the input is not a
 *   checksum-valid C-address (G-addresses and secret keys included).
 */
export function validateWatchlistContractId(input: string): string {
  const contractId = input.trim();
  if (!isValidContractId(contractId)) {
    throw new Error(
      "Enter a valid Soroban contract id (starts with C, 56 characters, " +
        "checksum included). Account G-addresses are not contracts."
    );
  }
  return contractId;
}

/** Build a contract-asset reference from validated user input. */
export function contractAssetRef(input: string): ContractAssetRef {
  return { kind: "soroban-contract", contractId: validateWatchlistContractId(input) };
}

/**
 * Shortened contract id for display, e.g. `CABC…WXYZ`. The full id must
 * always be reachable next to it (copy button / title) — truncation is a
 * layout aid, never the identity.
 */
export function truncateContractId(contractId: string): string {
  return contractId.length > 12
    ? `${contractId.slice(0, 6)}…${contractId.slice(-4)}`
    : contractId;
}

function defaultStorage(): WatchlistStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function parseEntry(value: unknown): WatchlistEntry | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  // Strict shape: unknown fields (including anything secret-shaped a
  // tampered store might carry) reject the entry rather than ride along.
  if (
    Object.keys(item).some((key) => !["contractId", "network", "addedAt"].includes(key))
  ) {
    return null;
  }
  if (typeof item.contractId !== "string" || !isValidContractId(item.contractId)) {
    return null;
  }
  if (item.network !== "testnet" && item.network !== "mainnet") return null;
  if (
    typeof item.addedAt !== "number" ||
    !Number.isSafeInteger(item.addedAt) ||
    item.addedAt < 0
  ) {
    return null;
  }
  return {
    kind: "soroban-contract",
    contractId: item.contractId.trim(),
    network: item.network,
    addedAt: item.addedAt,
  };
}

/**
 * A watchlist store instance for one network. Keeps an in-memory fallback
 * if browser storage is unavailable or corrupt, so add/remove still work
 * for the session; `warning()` explains when persistence is off.
 */
export function createContractWatchlistStore(
  network: StellarNetwork = stellarConfig.name,
  storage: WatchlistStorage | null = defaultStorage()
) {
  let persistent = storage !== null;
  let entries: WatchlistEntry[] = [];
  let warning = "";
  try {
    const raw = storage?.getItem(CONTRACT_WATCHLIST_KEY);
    if (raw) {
      if (raw.length > MAX_JSON_LENGTH) throw new Error("Watchlist is too large.");
      const parsed: unknown = JSON.parse(raw);
      const data =
        typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null;
      if (!data || data.version !== 1 || !Array.isArray(data.entries)) {
        throw new Error("Invalid watchlist or unsupported version.");
      }
      // Drop individually invalid/duplicate entries instead of losing the
      // whole list to one bad record; valid entries are never invented.
      const seen = new Set<string>();
      for (const value of data.entries) {
        const entry = parseEntry(value);
        if (!entry) continue;
        const key = `${entry.network}:${entry.contractId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push(entry);
        if (entries.length >= MAX_WATCHLIST_CONTRACTS) break;
      }
    }
  } catch {
    entries = [];
    persistent = false;
    warning =
      "Your contract watchlist could not be read. Changes will last for this session only.";
  }

  function persist() {
    if (!persistent || !storage) return;
    try {
      storage.setItem(
        CONTRACT_WATCHLIST_KEY,
        JSON.stringify({
          version: 1,
          entries: entries.map(({ contractId, network: entryNetwork, addedAt }) => ({
            contractId,
            network: entryNetwork,
            addedAt,
          })),
        })
      );
    } catch {
      persistent = false;
      warning =
        "Browser storage is unavailable. Changes will last for this session only.";
    }
  }

  function list(): WatchlistEntry[] {
    return entries
      .filter((entry) => entry.network === network)
      .map((entry) => ({ ...entry }));
  }

  /**
   * Add a contract id to the watchlist.
   *
   * @throws {Error} On an invalid C-address, a duplicate, or a full list.
   */
  function add(input: string): WatchlistEntry[] {
    const contractId = validateWatchlistContractId(input);
    if (
      entries.some(
        (entry) => entry.network === network && entry.contractId === contractId
      )
    ) {
      throw new Error("This contract is already on your watchlist.");
    }
    if (list().length >= MAX_WATCHLIST_CONTRACTS) {
      throw new Error(
        `Your watchlist is full (${MAX_WATCHLIST_CONTRACTS} contracts). Remove one first.`
      );
    }
    entries = [
      ...entries,
      { kind: "soroban-contract", contractId, network, addedAt: Date.now() },
    ];
    persist();
    return list();
  }

  /** Remove a contract id from this network's watchlist (no-op if absent). */
  function remove(contractId: string): WatchlistEntry[] {
    const trimmed = contractId.trim();
    entries = entries.filter(
      (entry) => entry.network !== network || entry.contractId !== trimmed
    );
    persist();
    return list();
  }

  return {
    network,
    list,
    add,
    remove,
    isPersistent: () => persistent,
    warning: () =>
      warning ||
      (!persistent
        ? "Browser storage is unavailable. Changes will last for this session only."
        : ""),
  };
}

export type ContractWatchlistStore = ReturnType<typeof createContractWatchlistStore>;
