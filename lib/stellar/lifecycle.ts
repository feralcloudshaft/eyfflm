// free signals: https://194-242-56-10.sslip.io/m/gh
import type { ReserveBreakdown } from "./reserves";
import { stroopsToAmount, toStroops } from "./validation";

/**
 * Account lifecycle model (issue #35): what state a Stellar account is
 * in, in plain language, derived purely from account/reserve data the
 * app already loaded — plus the one place Horizon result codes become
 * actionable sentences.
 *
 * States:
 * - `unfunded` — no on-chain account record yet (Horizon 404 and the
 *   account was never seen funded). The address/QR are still safe to
 *   share; the first XLM payment must create the account with at least
 *   the starting minimum (2 × base reserve).
 * - `funded-below-reserve` — the account exists but its XLM total is
 *   under the minimum balance for its sub-entries, so nothing is
 *   sendable and no trustline can be added until it is topped up (or
 *   sub-entries are removed).
 * - `trustline-blocked` — a specific trustline action the user is
 *   attempting cannot proceed: adding one without a spare base reserve
 *   of available XLM, or removing one that still holds a balance (or
 *   has offer liabilities). This is intent-scoped: an account that
 *   simply cannot afford another trustline is still `funded-ok`, with
 *   `canAddTrustline: false` reported alongside.
 * - `merged-closed` — the account was seen funded and now Horizon
 *   reports it missing (or a merge is known). A 404 alone cannot prove
 *   a merge — Horizon lag or the wrong network look identical — so the
 *   copy says exactly that and tells the user to refresh first.
 * - `funded-ok` — exists and meets its minimum balance. Includes
 *   exactly-at-reserve: available is zero, which is not an error.
 *
 * Reserve figures always come from the caller (`reserves.ts` breakdown
 * / `ReserveInfo`, or an explicitly labelled estimated base reserve) —
 * this module never hard-codes a reserve amount. When no base reserve
 * is supplied, copy says "2 × the base reserve" instead of inventing a
 * number. All math is BigInt stroops; no floats, no network, no React.
 */

export type AccountLifecycleState =
  | "unfunded"
  | "funded-below-reserve"
  | "trustline-blocked"
  | "merged-closed"
  | "funded-ok";

/** Display-ready balance shape (`account.ts` `Balance`), subset read here. */
export interface LifecycleBalance {
  assetCode: string;
  assetIssuer?: string;
  total: string;
  sellingLiabilities?: string;
  buyingLiabilities?: string;
}

/** Raw Horizon balance line shape, subset read here. */
export interface LifecycleRawBalance {
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
  balance: string;
  selling_liabilities?: string;
  buying_liabilities?: string;
}

/** Reserve figures as `account.ts` `ReserveInfo` provides them. */
export interface LifecycleReserve {
  totalReserved?: string;
  perEntryReserveXlm?: string;
  baseReserveXlm?: string;
  estimated?: boolean;
  breakdown?: ReserveBreakdown;
}

/** A trustline action the user is attempting, for intent-scoped state. */
export type TrustlineIntent =
  | { kind: "add"; assetCode?: string; assetIssuer?: string }
  | { kind: "remove"; assetCode: string; assetIssuer?: string };

export interface AccountLifecycleInput {
  /** Horizon reported the account missing (404). */
  notFunded?: boolean;
  /** An account record is loaded. */
  accountKnown?: boolean;
  /** The account was observed funded earlier (this session/view). */
  previouslyFunded?: boolean;
  /** A merge/closure is known, not just inferred from a 404. */
  merged?: boolean;
  /** Display balances, or raw Horizon lines via `account`. */
  balances?: readonly LifecycleBalance[];
  /** Raw account record (only `balances` is read). */
  account?: { balances?: readonly LifecycleRawBalance[] } | null;
  reserve?: LifecycleReserve | null;
  /** Base reserve override (stroops); wins over `reserve`. */
  baseReserveStroops?: bigint;
  /** True when `baseReserveStroops` is the estimated fallback. */
  baseReserveEstimated?: boolean;
  /** Network display name for copy ("testnet" / "mainnet"). */
  networkName?: string;
  /** Whether a faucet (Friendbot) exists on this network. */
  friendbotAvailable?: boolean;
  trustlineIntent?: TrustlineIntent;
}

/** A trustline that cannot be removed yet, and why. */
export interface BlockedTrustlineRemoval {
  assetCode: string;
  assetIssuer?: string;
  balance: string;
  reason: string;
}

export interface AccountLifecycle {
  state: AccountLifecycleState;
  headline: string;
  description: string;
  /** The next step the user can take, in one sentence. */
  action: string;
  tone: "neutral" | "warning" | "danger" | "success";
  /** XLM total held, decimal string; null when unknown/unfunded. */
  xlmTotal: string | null;
  /** Minimum balance for the current sub-entries; null when unknown. */
  minimumBalance: string | null;
  /** Starting minimum for a new account (2 × base reserve). */
  minimumStartingBalance: string | null;
  /** Per-sub-entry base reserve; null when not supplied. */
  baseReserve: string | null;
  /** True when reserve figures use the estimated base-reserve fallback. */
  estimatedReserve: boolean;
  /** XLM available to send (clamped at zero); null when unknown. */
  availableXlm: string | null;
  /** Amount below the minimum balance ("0" when met); null unknown. */
  reserveShortfall: string | null;
  /** Total exactly equals the minimum balance (available is zero). */
  exactlyAtReserve: boolean;
  /** Whether another trustline's reserve is covered; null when unknown. */
  canAddTrustline: boolean | null;
  /** Extra available XLM needed before adding a trustline. */
  trustlineReserveShortfall: string | null;
  blockedTrustlineRemovals: BlockedTrustlineRemoval[];
  /** Every current blocker, plain-language, for list rendering. */
  blockers: string[];
}

function amount(stroops: bigint): string {
  return stroops < 0n ? `-${stroopsToAmount(-stroops)}` : stroopsToAmount(stroops);
}

function xlm(stroops: bigint, estimated: boolean): string {
  return `${amount(stroops)} XLM${estimated ? " (estimated)" : ""}`;
}

function normalizeBalances(input: AccountLifecycleInput): LifecycleBalance[] {
  if (input.balances) return [...input.balances];
  return (input.account?.balances ?? [])
    .filter((b) => b.asset_type !== "liquidity_pool")
    .map((b) => ({
      assetCode: b.asset_type === "native" ? "native" : (b.asset_code ?? "?"),
      assetIssuer: b.asset_type === "native" ? undefined : b.asset_issuer,
      total: b.balance,
      sellingLiabilities: b.selling_liabilities ?? "0",
      buyingLiabilities: b.buying_liabilities ?? "0",
    }));
}

function safeStroops(value: string | undefined): bigint | null {
  if (value === undefined) return null;
  try {
    return toStroops(value);
  } catch {
    return null;
  }
}

/**
 * Derive the lifecycle state and its copy from loaded account/reserve
 * data. Pure: same input, same output, no I/O.
 */
export function deriveAccountLifecycle(input: AccountLifecycleInput): AccountLifecycle {
  const network = input.networkName ?? "Stellar";
  const balances = normalizeBalances(input);
  const breakdown = input.reserve?.breakdown;

  const baseReserveStroops =
    input.baseReserveStroops ??
    breakdown?.baseReserveStroops ??
    safeStroops(input.reserve?.perEntryReserveXlm) ??
    null;
  const estimatedReserve =
    input.baseReserveEstimated ??
    breakdown?.estimated ??
    input.reserve?.estimated ??
    false;
  const minimumStartingStroops =
    baseReserveStroops === null ? null : 2n * baseReserveStroops;
  const minimumBalanceStroops =
    breakdown?.minimumBalanceStroops ?? safeStroops(input.reserve?.totalReserved);

  const native = balances.find((b) => b.assetCode === "native");
  const xlmTotalStroops =
    breakdown?.xlm?.totalStroops ?? (native ? safeStroops(native.total) : null);
  const sellingStroops =
    breakdown?.xlm?.sellingLiabilitiesStroops ??
    safeStroops(native?.sellingLiabilities) ??
    0n;
  const availableRawStroops =
    breakdown?.xlm?.availableRawStroops ??
    (xlmTotalStroops !== null && minimumBalanceStroops !== null
      ? xlmTotalStroops - minimumBalanceStroops - sellingStroops
      : null);
  const reserveShortfallStroops =
    xlmTotalStroops !== null && minimumBalanceStroops !== null
      ? minimumBalanceStroops > xlmTotalStroops
        ? minimumBalanceStroops - xlmTotalStroops
        : 0n
      : null;
  const exactlyAtReserve =
    xlmTotalStroops !== null &&
    minimumBalanceStroops !== null &&
    xlmTotalStroops === minimumBalanceStroops;

  const canAddTrustline =
    availableRawStroops !== null && baseReserveStroops !== null
      ? availableRawStroops >= baseReserveStroops
      : null;
  const trustlineReserveShortfallStroops =
    availableRawStroops !== null && baseReserveStroops !== null
      ? availableRawStroops >= baseReserveStroops
        ? 0n
        : baseReserveStroops - availableRawStroops
      : null;

  const blockedTrustlineRemovals: BlockedTrustlineRemoval[] = balances
    .filter((b) => b.assetCode !== "native")
    .flatMap((b) => {
      const total = safeStroops(b.total) ?? 0n;
      const selling = safeStroops(b.sellingLiabilities) ?? 0n;
      const buying = safeStroops(b.buyingLiabilities) ?? 0n;
      if (total <= 0n && selling <= 0n && buying <= 0n) return [];
      const reason =
        total > 0n
          ? `it still holds ${b.total} ${b.assetCode} — send or swap the balance to zero first`
          : "it still has open-offer commitments — cancel those offers first";
      return [
        {
          assetCode: b.assetCode,
          assetIssuer: b.assetIssuer,
          balance: b.total,
          reason,
        },
      ];
    });

  const base: Omit<
    AccountLifecycle,
    "state" | "headline" | "description" | "action" | "tone" | "blockers"
  > = {
    xlmTotal: xlmTotalStroops === null ? null : amount(xlmTotalStroops),
    minimumBalance: minimumBalanceStroops === null ? null : amount(minimumBalanceStroops),
    minimumStartingBalance:
      minimumStartingStroops === null ? null : amount(minimumStartingStroops),
    baseReserve: baseReserveStroops === null ? null : amount(baseReserveStroops),
    estimatedReserve,
    availableXlm:
      availableRawStroops === null
        ? null
        : amount(availableRawStroops > 0n ? availableRawStroops : 0n),
    reserveShortfall:
      reserveShortfallStroops === null ? null : amount(reserveShortfallStroops),
    exactlyAtReserve,
    canAddTrustline,
    trustlineReserveShortfall:
      trustlineReserveShortfallStroops === null
        ? null
        : amount(trustlineReserveShortfallStroops),
    blockedTrustlineRemovals,
  };

  const startingCopy =
    minimumStartingStroops === null
      ? "the starting minimum balance (2 × the base reserve)"
      : `at least ${xlm(minimumStartingStroops, estimatedReserve)} (2 × ${
          baseReserveStroops === null
            ? "the base reserve"
            : xlm(baseReserveStroops, estimatedReserve)
        })`;

  // --- merged / closed -------------------------------------------------
  if (input.merged || (input.notFunded && input.previouslyFunded)) {
    return {
      ...base,
      state: "merged-closed",
      tone: "danger",
      headline: "Account no longer found",
      description:
        `This account was funded before, but ${network} no longer has a record of it. ` +
        "It may have been merged into another account or closed. Horizon can also lag " +
        "behind, and looking at the wrong network looks exactly the same, so Nyx cannot " +
        "tell these apart from here. Balances and trustlines from before are not shown " +
        "as current.",
      action:
        "Refresh and check you are on the right network before doing anything else. " +
        `Funding this address again would create a fresh account at the same address ` +
        `(${startingCopy} to start), without the old trustlines.`,
      blockers: [
        "Account record missing after being funded (merged, closed, Horizon lag, or wrong network).",
      ],
    };
  }

  // --- unfunded --------------------------------------------------------
  const accountExists =
    input.accountKnown ?? (balances.length > 0 || minimumBalanceStroops !== null);
  if (input.notFunded || !accountExists) {
    return {
      ...base,
      state: "unfunded",
      tone: "warning",
      headline: "Account not funded yet",
      description:
        `This account doesn't exist on the ${network} network yet. A Stellar account ` +
        `must be created with ${startingCopy} before it can receive anything or hold ` +
        "trustlines. Your address and QR code are public and safe to share — the first " +
        "payment to them must be XLM that creates the account; an issued asset cannot " +
        "arrive first. If you just funded it, Horizon may still be catching up.",
      action: input.friendbotAvailable
        ? "Fund it with Friendbot (testnet play money with no real value), or have someone send the starting minimum to your address, then refresh."
        : "Have someone send the starting minimum in XLM to your address, then refresh.",
      blockers: ["Account does not exist on-chain yet."],
    };
  }

  // --- funded: collect blockers ---------------------------------------
  const blockers: string[] = [];
  const belowReserve = (reserveShortfallStroops ?? 0n) > 0n;
  if (belowReserve && minimumBalanceStroops !== null && xlmTotalStroops !== null) {
    blockers.push(
      `XLM total ${xlm(xlmTotalStroops, false)} is below the minimum balance ` +
        `${xlm(minimumBalanceStroops, estimatedReserve)} by ` +
        `${xlm(reserveShortfallStroops ?? 0n, estimatedReserve)}.`
    );
  }
  if (canAddTrustline === false && trustlineReserveShortfallStroops !== null) {
    blockers.push(
      `Adding a trustline needs one more base reserve ` +
        `(${baseReserveStroops === null ? "the base reserve" : xlm(baseReserveStroops, estimatedReserve)}) ` +
        `of available XLM; top up at least ${xlm(trustlineReserveShortfallStroops, estimatedReserve)} first.`
    );
  }
  for (const blocked of blockedTrustlineRemovals) {
    blockers.push(
      `The ${blocked.assetCode} trustline cannot be removed yet because ${blocked.reason}.`
    );
  }

  // --- trustline intent -------------------------------------------------
  const intent = input.trustlineIntent;
  if (intent?.kind === "remove") {
    const target = balances.find(
      (b) =>
        b.assetCode === intent.assetCode &&
        (intent.assetIssuer === undefined || b.assetIssuer === intent.assetIssuer)
    );
    const blocked = blockedTrustlineRemovals.find(
      (b) =>
        b.assetCode === intent.assetCode &&
        (intent.assetIssuer === undefined || b.assetIssuer === intent.assetIssuer)
    );
    if (!target || blocked) {
      return {
        ...base,
        state: "trustline-blocked",
        tone: "warning",
        headline: "Trustline cannot be removed yet",
        description: !target
          ? `This account has no ${intent.assetCode} trustline to remove. Refresh — it may already be gone.`
          : `The ${intent.assetCode} trustline cannot be removed because ${blocked?.reason}. ` +
            "Stellar only deletes a trustline at zero balance with no open-offer commitments.",
        action: !target
          ? "Refresh your balances and check the trustline list again."
          : `Clear the ${intent.assetCode} balance and any open offers, then remove the trustline to release its reserve.`,
        blockers,
      };
    }
  }
  if (intent?.kind === "add") {
    const alreadyTrusted =
      intent.assetCode !== undefined &&
      balances.some(
        (b) =>
          b.assetCode === intent.assetCode &&
          (intent.assetIssuer === undefined || b.assetIssuer === intent.assetIssuer)
      );
    if (alreadyTrusted || canAddTrustline === false) {
      return {
        ...base,
        state: "trustline-blocked",
        tone: "warning",
        headline: "Trustline cannot be added yet",
        description: alreadyTrusted
          ? `This account already trusts ${intent.assetCode} from that issuer, so there is nothing to add.`
          : `Each trustline reserves one base reserve ` +
            `(${baseReserveStroops === null ? "the base reserve" : xlm(baseReserveStroops, estimatedReserve)}) ` +
            `until it is removed, and this account does not have that much XLM available ` +
            `above its minimum balance` +
            (minimumBalanceStroops === null
              ? "."
              : ` of ${xlm(minimumBalanceStroops, estimatedReserve)}.`),
        action: alreadyTrusted
          ? "Check the existing trustlines list — the asset is already receivable."
          : `Top up at least ${
              trustlineReserveShortfallStroops === null
                ? "one base reserve"
                : xlm(trustlineReserveShortfallStroops, estimatedReserve)
            } of XLM (plus the network fee), or remove an unused trustline or offer to free its reserve, then try again.`,
        blockers,
      };
    }
  }

  // --- below reserve ----------------------------------------------------
  if (belowReserve && minimumBalanceStroops !== null && xlmTotalStroops !== null) {
    return {
      ...base,
      state: "funded-below-reserve",
      tone: "warning",
      headline: "Below the minimum balance",
      description:
        `This account holds ${xlm(xlmTotalStroops, false)} but its minimum balance is ` +
        `${xlm(minimumBalanceStroops, estimatedReserve)}, so no XLM is available to send ` +
        "and no new trustline can be added. The shortfall is " +
        `${xlm(reserveShortfallStroops ?? 0n, estimatedReserve)}. This can happen when ` +
        "the base reserve rises or sub-entries were added elsewhere.",
      action:
        `Receive at least ${xlm(reserveShortfallStroops ?? 0n, estimatedReserve)} more XLM, ` +
        "or remove unused trustlines/offers to lower the minimum balance.",
      blockers,
    };
  }

  // --- funded ok ---------------------------------------------------------
  if (exactlyAtReserve && minimumBalanceStroops !== null) {
    return {
      ...base,
      state: "funded-ok",
      tone: "neutral",
      headline: "Funded — exactly at the minimum balance",
      description:
        `This account holds exactly its minimum balance of ` +
        `${xlm(minimumBalanceStroops, estimatedReserve)}, so all of its XLM is reserved ` +
        "and 0 XLM is available to send. That is a valid, funded account — not an error — " +
        "but sending XLM or adding a trustline needs a top-up first" +
        (baseReserveStroops === null
          ? "."
          : ` (a trustline needs ${xlm(baseReserveStroops, estimatedReserve)} more available).`),
      action: "Top up XLM to send payments or add trustlines; receiving XLM works as-is.",
      blockers,
    };
  }

  return {
    ...base,
    state: "funded-ok",
    tone: "success",
    headline: "Account funded",
    description:
      minimumBalanceStroops === null || xlmTotalStroops === null
        ? "This account exists and meets its minimum balance."
        : `This account holds ${xlm(xlmTotalStroops, false)} against a minimum balance of ` +
          `${xlm(minimumBalanceStroops, estimatedReserve)}` +
          (availableRawStroops === null
            ? "."
            : `, with ${xlm(availableRawStroops > 0n ? availableRawStroops : 0n, estimatedReserve)} available to send.`),
    action:
      canAddTrustline === false
        ? `Top up at least ${
            trustlineReserveShortfallStroops === null
              ? "one base reserve"
              : xlm(trustlineReserveShortfallStroops, estimatedReserve)
          } before adding another trustline.`
        : "No action needed.",
    blockers,
  };
}

// ---------------------------------------------------------------------------
// Horizon error mapping
// ---------------------------------------------------------------------------

export type LifecycleErrorContext =
  | "send"
  | "add-trustline"
  | "remove-trustline"
  | "account"
  | "history"
  | "fund"
  | "generic";

export interface LifecycleErrorOptions {
  context?: LifecycleErrorContext;
  /** Per-entry base reserve, decimal string, for reserve copy. */
  baseReserveXlm?: string;
  /** Current minimum balance, decimal string, for reserve copy. */
  minimumBalanceXlm?: string;
  estimatedReserve?: boolean;
  networkName?: string;
}

export interface HorizonResultCodes {
  transaction?: string;
  operations: string[];
}

function codesFromShape(shape: unknown): HorizonResultCodes | null {
  const candidates = [
    (shape as { extras?: { result_codes?: unknown } })?.extras?.result_codes,
    (shape as { response?: { data?: { extras?: { result_codes?: unknown } } } })?.response
      ?.data?.extras?.result_codes,
    (shape as { data?: { extras?: { result_codes?: unknown } } })?.data?.extras
      ?.result_codes,
    (shape as { result_codes?: unknown })?.result_codes,
  ];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;
    const { transaction, operations } = candidate as {
      transaction?: unknown;
      operations?: unknown;
    };
    const valid = (code: unknown): code is string =>
      typeof code === "string" && /^[a-z_]+$/.test(code);
    const ops = Array.isArray(operations) ? operations.filter(valid) : [];
    if (valid(transaction) || ops.length > 0) {
      return {
        transaction: valid(transaction) ? transaction : undefined,
        operations: ops,
      };
    }
  }
  return null;
}

/**
 * Extract Horizon `result_codes` from an error (walking `cause` chains,
 * bounded and cycle-safe). Only the codes are read — never the payload
 * around them, which can carry signed XDR.
 */
export function extractHorizonResultCodes(error: unknown): HorizonResultCodes {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current != null && !seen.has(current); depth += 1) {
    seen.add(current);
    const codes = codesFromShape(current);
    if (codes) return codes;
    current = (current as { cause?: unknown })?.cause;
  }
  return { operations: [] };
}

function horizonStatusOf(error: unknown): number | undefined {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current != null && !seen.has(current); depth += 1) {
    seen.add(current);
    const status =
      (current as { response?: { status?: unknown } })?.response?.status ??
      (current as { status?: unknown })?.status;
    if (typeof status === "number") return status;
    current = (current as { cause?: unknown })?.cause;
  }
  return undefined;
}

function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  const message = (error as { message?: unknown })?.message;
  return typeof message === "string" ? message : "";
}

function startingMinimumCopy(options: LifecycleErrorOptions): string {
  const base = safeStroops(options.baseReserveXlm);
  if (base === null) return "the starting minimum balance (2 × the base reserve)";
  return `at least ${xlm(2n * base, options.estimatedReserve ?? false)} (2 × ${xlm(base, options.estimatedReserve ?? false)})`;
}

function reserveCopy(options: LifecycleErrorOptions): string {
  const parts: string[] = [];
  if (options.minimumBalanceXlm) {
    parts.push(
      `your minimum balance is ${options.minimumBalanceXlm} XLM${options.estimatedReserve ? " (estimated)" : ""}`
    );
  }
  if (options.baseReserveXlm) {
    parts.push(
      `each trustline or other sub-entry reserves ${options.baseReserveXlm} XLM${options.estimatedReserve ? " (estimated)" : ""}`
    );
  }
  return parts.length > 0 ? ` (${parts.join("; ")})` : "";
}

/** Operation-code explanations, in the order they should win. */
const OPERATION_MESSAGES: Array<{
  codes: string[];
  message: (options: LifecycleErrorOptions) => string;
}> = [
  {
    codes: ["op_no_destination", "op_account_not_found"],
    message: (o) =>
      `The destination account does not exist on the ${o.networkName ?? "Stellar"} network yet, ` +
      "so a regular payment cannot reach it. It first has to be created with " +
      `${startingMinimumCopy(o)} in XLM — ask the recipient to fund their account ` +
      "(on testnet, Friendbot can do this), or check the address for a typo and the network you are on.",
  },
  {
    codes: ["op_low_reserve"],
    message: (o) =>
      o.context === "add-trustline"
        ? `Adding this trustline would push the account below its minimum XLM reserve${reserveCopy(o)}. ` +
          "Top up XLM first, or remove an unused trustline or offer to free its reserve, then try again."
        : o.context === "fund"
          ? `That amount is below the starting minimum balance${reserveCopy(o)}. ` +
            `A new account needs ${startingMinimumCopy(o)} to be created.`
          : `This would drop the account below its minimum XLM reserve${reserveCopy(o)}. ` +
            "Send less, top up XLM first, or remove an unused trustline or offer to free its reserve.",
  },
  {
    codes: ["op_underfunded"],
    message: () =>
      "The account does not have enough of this asset available after reserves and open-offer commitments. " +
      "Send less, cancel open offers, or top up first — then refresh and try again.",
  },
  {
    codes: [
      "op_no_trust",
      "op_no_trust_line",
      "op_trustline_missing",
      "op_trust_line_missing",
    ],
    message: (o) =>
      o.context === "remove-trustline"
        ? "That trustline no longer exists on this account, so there is nothing to remove. Refresh your balances."
        : "The recipient does not have a trustline for this asset, so the network cannot deliver it. " +
          "Ask them to add a trustline for this exact asset code and issuer first, then send again.",
  },
  {
    codes: ["op_src_no_trust"],
    message: () =>
      "Your account does not have a trustline for this asset, so it cannot send it. " +
      "Refresh your balances and pick an asset you actually hold.",
  },
  {
    codes: ["op_line_full"],
    message: () =>
      "The recipient's trustline limit for this asset is already full, so this payment would exceed it. " +
      "Ask them to raise the limit or send a smaller amount.",
  },
  {
    codes: ["op_not_authorized", "op_line_not_authorized"],
    message: () =>
      "The asset issuer has not authorized this transfer for the recipient. " +
      "The recipient may need issuer approval (for example after KYC) before they can hold this asset.",
  },
  {
    codes: ["op_src_not_authorized"],
    message: () =>
      "The asset issuer has not authorized your account to send this asset. " +
      "Check with the issuer whether your account needs approval first.",
  },
  {
    codes: ["op_no_issuer"],
    message: () =>
      "The issuer account for this asset does not exist on this network. " +
      "Check the issuer address and the network, then try again.",
  },
  {
    codes: ["op_already_exists", "op_already_exist"],
    message: () =>
      "That account already exists on this network, so it cannot be created again. " +
      "Refresh — if you just funded it, Horizon may have caught up since.",
  },
  {
    codes: ["op_invalid_limit", "op_cannot_delete"],
    message: (o) =>
      o.context === "remove-trustline"
        ? "The network would not delete this trustline. It can only be removed at zero balance with no " +
          "open-offer commitments — clear the balance and cancel offers first, then retry."
        : "The network rejected that trustline limit. Check the asset code and issuer, then try again.",
  },
  {
    codes: ["op_self_not_allowed"],
    message: () =>
      "You cannot add a trustline for an asset you issue yourself — your account already holds its own asset without one.",
  },
  {
    codes: ["op_no_account"],
    message: () =>
      "The destination account for this merge does not exist on this network. " +
      "Check the address and network before trying again.",
  },
  {
    codes: ["op_has_sub_entries"],
    message: () =>
      "This account cannot be merged or closed while it still has trustlines, offers, extra signers, or data entries. " +
      "Remove those sub-entries first.",
  },
  {
    codes: ["op_immutable_set"],
    message: () => "This account is marked immutable, so it cannot be merged or closed.",
  },
  {
    codes: ["op_dest_full"],
    message: () =>
      "The destination account cannot receive this account's full XLM balance, so the merge was rejected.",
  },
  {
    codes: ["op_is_sponsor"],
    message: () =>
      "This account is sponsoring reserves for another account, so it cannot be merged until that sponsorship ends.",
  },
  {
    codes: ["op_too_many_subentries"],
    message: () =>
      "This account has too many sub-entries (trustlines, offers, signers, data) to add another. " +
      "Remove unused ones first.",
  },
  {
    codes: ["op_no_source_account"],
    message: (o) =>
      `The sending account does not exist on the ${o.networkName ?? "Stellar"} network yet. ` +
      `Fund it with ${startingMinimumCopy(o)} first, then try again.`,
  },
  {
    codes: ["op_bad_auth"],
    message: () =>
      "The network rejected the signature for this operation. It is not valid for this account and network — " +
      "check you are on the right network and try again.",
  },
  {
    codes: ["op_malformed"],
    message: () =>
      "The network rejected this operation as malformed, which usually means the details do not fit Stellar's rules " +
      "(amount, asset, or address). Check them and try again; if they look right, this may be a Nyx bug worth reporting.",
  },
];

const TRANSACTION_MESSAGES: Record<string, (options: LifecycleErrorOptions) => string> = {
  tx_no_source_account: (o) =>
    `The sending account does not exist on the ${o.networkName ?? "Stellar"} network yet. ` +
    `Fund it with ${startingMinimumCopy(o)} first, then try again. If you just funded it, Horizon may still be catching up — refresh first.`,
  tx_insufficient_balance: (o) =>
    `Your account does not have enough XLM to cover this plus the network fee and its reserve${reserveCopy(o)}. ` +
    "Top up XLM or reduce the amount, then try again.",
  tx_bad_seq: () =>
    "Your account changed since this was prepared (another transaction went through first). " +
    "Refresh your balances, review, and try again.",
  tx_insufficient_fee: () =>
    "The network fee rose before this was submitted. Review the updated fee and confirm again.",
  tx_too_late: () =>
    "This transaction expired before it reached the network. Prepare it again and confirm.",
  tx_too_early: () =>
    "This transaction was submitted before its valid start time. Wait a moment and try again.",
  tx_bad_auth: () =>
    "The network rejected the signature. This transaction is not valid for this account and network — " +
    "check you are on the right network.",
  tx_bad_auth_extra: () =>
    "The transaction carries an extra signature the network does not accept. Prepare it again and sign once.",
  tx_missing_operation: () =>
    "The transaction contained no operation to apply. Prepare it again; if this repeats, it may be a Nyx bug worth reporting.",
  tx_internal_error: () =>
    "The network hit an internal error applying this transaction. Nothing was applied — refresh and try again in a moment.",
};

/**
 * Known plain-language messages from existing builders/submission
 * (`payments.ts`, `trustlines.ts`, `account.ts`) rewritten with live
 * reserve figures, so display copy never carries stale hard-coded
 * reserve amounts. Returns null when nothing matches.
 */
function describeKnownMessage(
  message: string,
  options: LifecycleErrorOptions
): string | null {
  if (/destination account does not exist/i.test(message)) {
    return OPERATION_MESSAGES[0].message(options);
  }
  if (/below the minimum XLM reserve|insufficient reserve|low reserve/i.test(message)) {
    return OPERATION_MESSAGES[1].message(options);
  }
  if (/only remove a trustline when its balance is zero/i.test(message)) {
    return (
      "This trustline cannot be removed yet because it still holds a balance. " +
      "Send or swap the balance to zero (and cancel any open offers), then remove it to release its reserve."
    );
  }
  if (/recipient does not have a trustline/i.test(message)) {
    return OPERATION_MESSAGES[3].message(options);
  }
  if (/does not exist on the network yet|does not exist on this network/i.test(message)) {
    return TRANSACTION_MESSAGES.tx_no_source_account(options);
  }
  if (/already (funded|exists)/i.test(message) && options.context === "fund") {
    return OPERATION_MESSAGES.find((entry) =>
      entry.codes.includes("op_already_exists")
    )!.message(options);
  }
  return null;
}

/**
 * Turn a Horizon/lifecycle failure into a human, actionable sentence,
 * or null when it is not a lifecycle/Horizon shape (callers then fall
 * back to `friendlyErrorMessage`). Raw result codes are only ever shown
 * after their explanation, as a support reference — never alone.
 */
export function describeLifecycleError(
  error: unknown,
  options: LifecycleErrorOptions = {}
): string | null {
  const { transaction, operations } = extractHorizonResultCodes(error);

  if (transaction && transaction !== "tx_failed" && TRANSACTION_MESSAGES[transaction]) {
    return `${TRANSACTION_MESSAGES[transaction](options)} (network code: ${transaction})`;
  }
  for (const entry of OPERATION_MESSAGES) {
    const code = operations.find((op) => entry.codes.includes(op));
    if (code) return `${entry.message(options)} (network code: ${code})`;
  }
  const unknownOp = operations.find((op) => op !== "op_success");
  if (unknownOp) {
    return (
      "The network rejected this operation for a reason Nyx does not have specific guidance for yet. " +
      "Refresh your balances and check reserves, trustlines, and the destination before retrying — " +
      `do not resubmit blindly. (network code: ${unknownOp})`
    );
  }
  if (transaction === "tx_failed") {
    return (
      "The network rejected this transaction. Refresh your balances and check reserves, " +
      "trustlines, and the destination before trying again. (network code: tx_failed)"
    );
  }
  if (transaction) {
    return (
      "The network rejected this transaction for a reason Nyx does not have specific guidance for yet. " +
      `Refresh and check the details before retrying. (network code: ${transaction})`
    );
  }

  const name = (error as { name?: unknown })?.name;
  if (name === "AccountNotFundedError") {
    return (
      `This account does not exist on the ${options.networkName ?? "Stellar"} network yet. ` +
      `Fund it with ${startingMinimumCopy(options)} first — on testnet, Friendbot can do this. ` +
      "If you just funded it, Horizon may still be catching up; refresh before funding again."
    );
  }

  if (horizonStatusOf(error) === 404) {
    if (options.context === "history" || options.context === "account") {
      return (
        `Horizon has no record of this account on the ${options.networkName ?? "Stellar"} network, ` +
        "so there is nothing to show yet. It may not be funded, may have been merged or closed, " +
        "or Horizon may still be catching up. Refresh after funding before assuming anything is lost."
      );
    }
    if (options.context === "send") {
      return OPERATION_MESSAGES[0].message(options);
    }
  }

  return describeKnownMessage(errorMessageOf(error), options);
}
