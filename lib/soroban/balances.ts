// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
import { isValidAddress, isValidContractId } from "../stellar/validation";
import { formatTokenSupply } from "./metadata";
import { simulateContractCall, type SimulateParams, type SimulationPreview } from "./rpc";

/**
 * Soroban token balances via read-only simulation (issue #68).
 *
 * For each watched contract this simulates the SEP-41 view functions
 * `balance(address)`, `decimals()`, `symbol()`, and `name()` through the
 * existing read-only RPC client (`lib/soroban/rpc.ts`). Simulation is the
 * only network operation: nothing is signed, submitted, or restored, and
 * no trustline is created or implied. A contract balance is not a
 * trustline balance and carries no reserve deduction.
 *
 * Amounts are exact: the i128 result is decoded as a `bigint`/integer
 * string and scaled by the contract's own `decimals` with integer math
 * only — no floats anywhere, so large values survive intact.
 *
 * Failures are isolated per asset (and per metadata call): one bad,
 * archived, or auth-demanding contract yields an inline error result for
 * that row while the rest of the watchlist still loads. Symbol/name are
 * untrusted contract-reported metadata; identity is the contract id,
 * which callers must always display alongside them.
 */

/** Default number of contracts read at once, however long the watchlist. */
export const CONTRACT_BALANCE_CONCURRENCY = 3;
/**
 * Decimals above this are unusual for a token (SEP-41 tokens are typically
 * ≤ 18); the balance still formats exactly, with a warning attached.
 */
export const UNUSUAL_DECIMALS_THRESHOLD = 18;
/**
 * Hard cap for exact decimal formatting. Beyond it the raw integer units
 * are shown labelled as such instead of a misleading scaled figure.
 */
export const MAX_FORMATTABLE_DECIMALS = 255;

const I128_MIN = -(2n ** 127n);
const I128_MAX = 2n ** 127n - 1n;
const MAX_METADATA_TEXT_LENGTH = 64;

/**
 * The simulation seam. Tests inject fixtures; production simulates via
 * `rpc.ts` without the footprint-TTL lookup balance reads don't need.
 */
export interface BalanceSimulationTransport {
  simulate(params: SimulateParams): Promise<SimulationPreview>;
}

const defaultTransport: BalanceSimulationTransport = {
  simulate: (params) =>
    simulateContractCall(params, undefined, { includeFootprintTtl: false }),
};

export type ContractBalanceErrorKind =
  | "invalid-contract"
  | "archived"
  | "auth-required"
  | "invalid-result"
  | "simulation-failed";

export interface ContractTokenBalance {
  status: "ok";
  contractId: string;
  /** Exact i128 balance in raw contract units, as an integer string. */
  rawBalance: string;
  /**
   * Balance scaled by `decimals`, exact decimal string — or null when
   * decimals are unavailable/unformattable, in which case `rawBalance`
   * is the only honest figure and `warnings` says why.
   */
  formattedBalance: string | null;
  /** Contract-reported decimals, when the call succeeded. */
  decimals?: number;
  /** Contract-reported symbol — untrusted, may impersonate another asset. */
  symbol?: string;
  /** Contract-reported name — untrusted, same caveat as `symbol`. */
  name?: string;
  /** Ledger the balance simulation ran against, when reported. */
  latestLedger?: number;
  warnings: string[];
}

export interface ContractTokenBalanceError {
  status: "error";
  contractId: string;
  kind: ContractBalanceErrorKind;
  /** Plain-language explanation safe to render inline. */
  message: string;
  /** Contract-reported symbol/name if metadata still answered. Untrusted. */
  symbol?: string;
  name?: string;
}

export type ContractBalanceResult = ContractTokenBalance | ContractTokenBalanceError;

/**
 * Format an exact i128 amount with a token's decimals. Integer math only
 * (via `formatTokenSupply` in metadata.ts); throws on a non-integer input,
 * an out-of-i128-range value, or decimals outside 0–255.
 */
export function formatContractBalance(rawBalance: string, decimals: number): string {
  if (!/^-?\d+$/.test(rawBalance)) {
    throw new Error("Contract balance must be an integer string.");
  }
  const value = BigInt(rawBalance);
  if (value < I128_MIN || value > I128_MAX) {
    throw new Error("Contract balance is outside the i128 range.");
  }
  return formatTokenSupply(rawBalance, decimals);
}

/**
 * Decode the i128 return value of a `balance(address)` simulation.
 *
 * @throws {Error} When the call returned nothing, a non-i128 type, or a
 *   value outside the i128 range — a contract that does not answer like a
 *   SEP-41 token must not be rendered as if it did.
 */
export function decodeI128Balance(preview: SimulationPreview): string {
  const result = preview.result;
  if (!result) {
    throw new Error("The contract's balance function returned no value.");
  }
  if (result.typeLabel !== "i128") {
    throw new Error(
      `Expected balance to return i128, but the contract returned ${result.typeLabel}. ` +
        "It may not be a SEP-41 token contract."
    );
  }
  if (!/^-?\d+$/.test(result.display)) {
    throw new Error("The contract returned a balance that is not an integer.");
  }
  const value = BigInt(result.display);
  if (value < I128_MIN || value > I128_MAX) {
    throw new Error("The contract returned a balance outside the i128 range.");
  }
  return value.toString();
}

function classifySimulationError(error: unknown): {
  kind: ContractBalanceErrorKind;
  message: string;
} {
  const raw = error instanceof Error ? error.message : "";
  if (/archiv|restore|expired.*(entry|ttl)|ttl.*expired/i.test(raw)) {
    return {
      kind: "archived",
      message:
        "This contract's data is archived (expired) on the network, so its " +
        "balance cannot be read right now. Nyx does not restore archived " +
        "entries automatically — restoring is a signed transaction someone " +
        "must choose to submit.",
    };
  }
  if (/only available on testnet/i.test(raw)) {
    return {
      kind: "simulation-failed",
      message:
        "Contract balances are only available on testnet for now, until a " +
        "maintainer chooses a mainnet Soroban RPC endpoint.",
    };
  }
  if (/could not be reached|unreachable|timeout|timed out/i.test(raw)) {
    return {
      kind: "simulation-failed",
      message:
        "The Soroban RPC service could not be reached, so this balance " +
        "could not be checked. You can retry the refresh.",
    };
  }
  if (
    /function.*(not found|missing|does not exist)|unknown function|missing function/i.test(
      raw
    )
  ) {
    return {
      kind: "simulation-failed",
      message:
        "This contract does not expose a SEP-41 balance function, so Nyx " +
        "cannot read a token balance from it.",
    };
  }
  if (/contract.*not found|unknown contract|not found/i.test(raw)) {
    return {
      kind: "simulation-failed",
      message: "This contract could not be found on the selected network.",
    };
  }
  const cleaned = raw.trim();
  return {
    kind: "simulation-failed",
    message: cleaned
      ? `The balance check failed: ${cleaned.length > 240 ? `${cleaned.slice(0, 237)}…` : cleaned}`
      : "The balance check failed for this contract.",
  };
}

/** Contract-reported text is untrusted: strip controls, cap length. */
function sanitizeMetadataText(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, MAX_METADATA_TEXT_LENGTH);
  return cleaned === "" ? undefined : cleaned;
}

async function simulateView(
  transport: BalanceSimulationTransport,
  source: string,
  contractId: string,
  functionName: string,
  args: SimulateParams["args"] = []
): Promise<SimulationPreview> {
  return transport.simulate({ source, contractId, functionName, args });
}

/** Best-effort metadata text; a failing symbol/name never fails the row. */
async function fetchMetadataText(
  transport: BalanceSimulationTransport,
  source: string,
  contractId: string,
  functionName: "symbol" | "name"
): Promise<string | undefined> {
  try {
    const preview = await simulateView(transport, source, contractId, functionName);
    if (preview.restoreNeeded || preview.auth.length > 0) return undefined;
    if (preview.result?.typeLabel !== "string") return undefined;
    return sanitizeMetadataText(preview.result.display);
  } catch {
    return undefined;
  }
}

/**
 * Read one contract's token balance for `source`. Never rejects for a
 * per-contract problem — failures come back as an error result so a
 * single bad contract cannot blank the list.
 */
export async function fetchContractBalance(
  source: string,
  contractIdInput: string,
  transport: BalanceSimulationTransport = defaultTransport
): Promise<ContractBalanceResult> {
  const contractId = contractIdInput.trim();
  if (!isValidContractId(contractId)) {
    return {
      status: "error",
      contractId,
      kind: "invalid-contract",
      message:
        "This is not a valid Soroban contract id (C-address with a valid " +
        "checksum), so no balance was checked.",
    };
  }
  if (!isValidAddress(source)) {
    return {
      status: "error",
      contractId,
      kind: "simulation-failed",
      message: "Connect (unlock) an account before checking contract balances.",
    };
  }

  let balancePreview: SimulationPreview;
  try {
    balancePreview = await simulateView(transport, source, contractId, "balance", [
      { type: "address", value: source },
    ]);
  } catch (error) {
    const { kind, message } = classifySimulationError(error);
    return { status: "error", contractId, kind, message };
  }

  // Archived entries: simulation reports what would happen *if* the entry
  // were restored. Showing that number as a live balance would be a lie,
  // and Nyx never auto-restores (that is a signed, fee-bearing submit).
  if (balancePreview.restoreNeeded) {
    return {
      status: "error",
      contractId,
      kind: "archived",
      message:
        "This contract's data is archived (expired) on the network, so its " +
        "balance cannot be read right now. Nyx does not restore archived " +
        "entries automatically — restoring is a signed transaction someone " +
        "must choose to submit.",
    };
  }

  // A view function must not demand authorization. If simulation says an
  // auth entry would be required, this is not a plain read — surface it
  // as an error state; Nyx signs nothing for a balance check.
  if (balancePreview.auth.length > 0) {
    const other = balancePreview.auth.find((entry) => entry.needsOtherAccount);
    return {
      status: "error",
      contractId,
      kind: "auth-required",
      message: other
        ? "Reading this balance would require authorization from a different " +
          "account, so Nyx cannot check it read-only. Nothing was signed."
        : "Reading this balance would require your authorization signature, " +
          "so Nyx cannot check it read-only. Nothing was signed.",
    };
  }

  let rawBalance: string;
  try {
    rawBalance = decodeI128Balance(balancePreview);
  } catch (error) {
    return {
      status: "error",
      contractId,
      kind: "invalid-result",
      message:
        error instanceof Error
          ? error.message
          : "The contract returned an unreadable balance.",
    };
  }

  const warnings: string[] = [];
  if (BigInt(rawBalance) < 0n) {
    warnings.push(
      "This contract reports a negative balance, which is unusual for a token."
    );
  }

  // Decimals/symbol/name are independent reads; each fails in isolation.
  // Sequential on purpose: with the per-asset pool bound this keeps the
  // total in-flight simulation count predictable for RPC rate posture.
  let decimals: number | undefined;
  try {
    const preview = await simulateView(transport, source, contractId, "decimals");
    if (preview.restoreNeeded) {
      warnings.push(
        "The contract's decimals could not be read (its data may be archived); " +
          "the balance is shown in raw units."
      );
    } else if (preview.auth.length > 0) {
      warnings.push(
        "The contract's decimals would require authorization to read; " +
          "the balance is shown in raw units."
      );
    } else if (
      preview.result?.typeLabel === "u32" &&
      /^\d+$/.test(preview.result.display)
    ) {
      const parsed = Number(preview.result.display);
      if (Number.isSafeInteger(parsed) && parsed <= 4_294_967_295) {
        decimals = parsed;
      } else {
        warnings.push(
          "The contract reported an implausible decimals value; " +
            "the balance is shown in raw units."
        );
      }
    } else {
      warnings.push(
        "The contract did not report decimals as a u32; " +
          "the balance is shown in raw units."
      );
    }
  } catch {
    warnings.push(
      "The contract's decimals could not be read; the balance is shown in raw units."
    );
  }

  let formattedBalance: string | null = null;
  if (decimals !== undefined) {
    if (decimals > UNUSUAL_DECIMALS_THRESHOLD) {
      warnings.push(
        `This token reports ${decimals} decimal places, which is unusual — ` +
          "double-check the contract id before trusting the amount."
      );
    }
    if (decimals <= MAX_FORMATTABLE_DECIMALS) {
      formattedBalance = formatContractBalance(rawBalance, decimals);
    } else {
      warnings.push(
        "The reported precision is too large to format safely; " +
          "the balance is shown in raw units."
      );
    }
  }

  const symbol = await fetchMetadataText(transport, source, contractId, "symbol");
  const name = await fetchMetadataText(transport, source, contractId, "name");

  return {
    status: "ok",
    contractId,
    rawBalance,
    formattedBalance,
    decimals,
    symbol,
    name,
    latestLedger: balancePreview.latestLedger,
    warnings,
  };
}

export interface FetchContractBalancesOptions {
  transport?: BalanceSimulationTransport;
  /** Max contracts read concurrently. Clamped to 1–10. */
  concurrency?: number;
  /**
   * Called as each contract finishes (in completion order, with its index
   * in the de-duplicated input), so the UI can resolve loading skeletons
   * row by row instead of waiting for the slowest contract.
   */
  onResult?: (result: ContractBalanceResult, index: number) => void;
}

/**
 * Read balances for a whole watchlist with bounded concurrency.
 *
 * Input ids are trimmed and de-duplicated (first occurrence wins, order
 * preserved) so a long or repetitive list cannot fan out unbounded RPC
 * work. The returned array aligns with that de-duplicated order, and
 * per-contract failures are error results, never a rejected promise.
 */
export async function fetchContractBalances(
  source: string,
  contractIds: readonly string[],
  options: FetchContractBalancesOptions = {}
): Promise<ContractBalanceResult[]> {
  const transport = options.transport ?? defaultTransport;
  const concurrency = Math.min(
    10,
    Math.max(1, Math.floor(options.concurrency ?? CONTRACT_BALANCE_CONCURRENCY))
  );

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const id of contractIds) {
    const trimmed = id.trim();
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(trimmed);
  }

  const results: ContractBalanceResult[] = new Array(unique.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < unique.length) {
      const index = nextIndex++;
      const result = await fetchContractBalance(source, unique[index], transport);
      results[index] = result;
      options.onResult?.(result, index);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, unique.length) }, () => worker())
  );
  return results;
}
