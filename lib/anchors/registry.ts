// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
import {
  ANCHOR_ALLOWLIST,
  anchorsForNetwork,
  validateAnchorConfig,
  type AnchorAsset,
  type AnchorConfig,
  type AnchorDirection,
  type PendingAnchorRecord,
} from "./sep24";
import { Networks } from "@stellar/stellar-sdk";

import { fetchAnchorToml, type AnchorToml } from "./toml";
import { UNLIMITED_LIMIT } from "../stellar/trustlines";
import type { Balance, ReserveInfo } from "../stellar/account";
import { compareAmounts, subtractAmounts } from "../stellar/validation";

/**
 * Neutral anchor registry and flow helpers (issues #55, #61).
 *
 * The reviewed allowlist is the trust root. A runtime stellar.toml (see
 * `./toml`) is advertising only: {@link capabilityMatrix} intersects what
 * the toml claims with what the allowlist already permits, so a stale or
 * compromised toml can remove capabilities but never add an endpoint, a
 * signing key, or an asset. Allowlist entries are validated at startup
 * ({@link validateAllowlist}); a bad entry is disabled with a visible
 * reason instead of crashing the wallet. The flow's pre-checks,
 * duplicate-start guard, and announcement throttling stay pure functions
 * so they can be tested directly.
 */

/** True when `raw` is a well-formed https URL (no credentials). */
function isHttpsEndpoint(raw: string | undefined): boolean {
  if (!raw) return false;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

/**
 * True when the toml-advertised endpoint is on the same origin as the
 * allowlisted endpoint. A toml that moves an endpoint to another origin
 * drops the capability rather than redirecting Nyx somewhere unreviewed.
 */
function tomlEndpointMatches(
  advertised: string | undefined,
  allowlisted: string | undefined
): boolean {
  if (!advertised || !allowlisted) return false;
  try {
    return new URL(advertised).origin === new URL(allowlisted).origin;
  } catch {
    return false;
  }
}

/** Minimum spendable XLM kept for network fees before a flow is warned. */
export const ANCHOR_FLOW_MIN_FEE_XLM = "0.01";

/** Minimum gap between status-poll announcements to screen readers. */
export const STATUS_ANNOUNCE_MIN_INTERVAL_MS = 5_000;

export interface AnchorCapabilities {
  /** SEP-24 interactive deposit/withdraw. */
  sep24: boolean;
  /** SEP-6 API deposit/withdraw. */
  sep6: boolean;
  /** SEP-38 indicative quotes. */
  sep38: boolean;
}

export interface AnchorDirectoryEntry {
  anchor: AnchorConfig;
  capabilities: AnchorCapabilities;
  /** Short neutral summary; no partner or endorsement implied. */
  summary: string;
}

export function anchorCapabilities(anchor: AnchorConfig): AnchorCapabilities {
  return {
    sep24: Boolean(anchor.transferServerSep24),
    sep6: Boolean(anchor.sep6TransferServer),
    sep38: Boolean(anchor.quoteServer),
  };
}

/** Whether the anchor flow feature flag is on. It defaults off until maintainers enable it. */
export function isAnchorFlowFlagEnabled(flag: string | undefined): boolean {
  if (flag === undefined) return false;
  const value = flag.trim().toLowerCase();
  return value === "on" || value === "true" || value === "1" || value === "yes";
}

/** Read the public feature flag; Next inlines the literal member expression. */
export function anchorFlowEnabled(): boolean {
  return isAnchorFlowFlagEnabled(process.env.NEXT_PUBLIC_ANCHOR_FLOW);
}

export function anchorSummary(anchor: AnchorConfig): string {
  const caps = anchorCapabilities(anchor);
  const parts: string[] = [];
  if (caps.sep24) parts.push("Interactive (SEP-24)");
  if (caps.sep6) parts.push("API (SEP-6)");
  if (!parts.length) parts.push("No deposit/withdraw path configured");
  const assets = anchor.assets.map((a) => a.code).join(", ");
  return `${parts.join(" · ")} · Assets: ${assets || "none"}`;
}

/** Neutral directory for a network: allowlisted anchors plus capabilities. */
export function anchorDirectory(
  network: "testnet" | "mainnet",
  anchors: readonly AnchorConfig[] = ANCHOR_ALLOWLIST
): AnchorDirectoryEntry[] {
  return anchorsForNetwork(network, anchors).map((anchor) => ({
    anchor,
    capabilities: anchorCapabilities(anchor),
    summary: anchorSummary(anchor),
  }));
}

/** Protocol choices available for an anchor. */
export type AnchorProtocol = "sep24" | "sep6";

export function anchorProtocols(anchor: AnchorConfig): AnchorProtocol[] {
  const caps = anchorCapabilities(anchor);
  const protocols: AnchorProtocol[] = [];
  if (caps.sep24) protocols.push("sep24");
  if (caps.sep6) protocols.push("sep6");
  return protocols;
}

export interface PendingMatchQuery {
  anchorId: string;
  assetCode: string;
  direction: AnchorDirection;
  account: string;
}

/**
 * Duplicate-start guard: an existing non-terminal record for the same
 * anchor + asset + direction + account. While one exists, the flow must not
 * create a second session; it offers resume, status, or dismiss instead.
 */
export function findPendingMatch(
  records: readonly PendingAnchorRecord[],
  query: PendingMatchQuery
): PendingAnchorRecord | undefined {
  return records.find(
    (r) =>
      r.state === "pending" &&
      r.anchorId === query.anchorId &&
      r.assetCode === query.assetCode &&
      r.direction === query.direction &&
      r.account === query.account
  );
}

/** Records are tied to the account that started them; never resume another's. */
export function pendingBelongsToAccount(
  record: PendingAnchorRecord,
  account: string | null | undefined
): boolean {
  return Boolean(account) && record.account === account;
}

export type PreconditionCode = "unfunded" | "trustline-missing" | "reserve-low";

export interface PreconditionIssue {
  code: PreconditionCode;
  message: string;
  /** Link to a page that resolves the issue, when one exists. */
  action?: "fund" | "trustlines" | "receive";
  actionLabel?: string;
}

export interface AnchorPreconditionInput {
  asset: AnchorAsset | undefined;
  direction: AnchorDirection;
  balances: readonly Balance[];
  reserve: ReserveInfo | null;
  notFunded: boolean;
  accountReady: boolean;
}

/**
 * Trustline and reserve pre-checks shown before authentication is requested.
 * They use the same allowance/trustline data as the trustlines screen:
 * native XLM needs no trustline, an issued asset must be trusted with the
 * exact code AND issuer (unlimited limit as Nyx adds it), and the account
 * must keep a little spendable XLM for network fees after reserves.
 */
export function checkAnchorPreconditions(
  input: AnchorPreconditionInput
): PreconditionIssue[] {
  const issues: PreconditionIssue[] = [];
  if (!input.accountReady) return issues;
  if (input.notFunded) {
    issues.push({
      code: "unfunded",
      message:
        "This account does not exist on the network yet, so an anchor cannot deposit to it. Fund it first, then come back.",
      action: "fund",
      actionLabel: "Fund this account",
    });
    return issues;
  }
  const asset = input.asset;
  if (asset?.issuer) {
    const matching = input.balances.find(
      (b) => b.assetCode === asset.code && b.assetIssuer === asset.issuer
    );
    if (!matching) {
      issues.push({
        code: "trustline-missing",
        message: `You do not have a trustline for ${asset.code} from this issuer yet, so your account cannot receive or hold it. Add the trustline first (limit ${UNLIMITED_LIMIT} XLM/reserve rules apply), then start the ${input.direction}.`,
        action: "trustlines",
        actionLabel: "Add a trustline",
      });
    }
  }
  const native = input.balances.find((b) => b.assetCode === "native");
  if (native && input.reserve) {
    const spendable = subtractAmounts(native.total, input.reserve.totalReserved);
    if (compareAmounts(spendable, ANCHOR_FLOW_MIN_FEE_XLM) < 0) {
      issues.push({
        code: "reserve-low",
        message: `You have only ${spendable} XLM spendable after reserves. Keep at least ${ANCHOR_FLOW_MIN_FEE_XLM} XLM free for network fees, or the ${input.direction} may fail.`,
        action: "receive",
        actionLabel: "Receive XLM",
      });
    }
  }
  return issues;
}

export interface AnnouncementState {
  text: string;
  lastAt: number;
}

export interface AnnouncementUpdate extends AnnouncementState {
  changed: boolean;
}

/**
 * Throttle screen-reader announcements. Stage changes pass `force = true`;
 * repeated status-poll updates go through the throttle so polling cannot
 * flood the live region. A dropped candidate is announced later once the
 * interval has passed, since it still differs from `state.text`.
 */
export function nextAnnouncement(
  state: AnnouncementState,
  candidate: string,
  now: number,
  force = false,
  minIntervalMs: number = STATUS_ANNOUNCE_MIN_INTERVAL_MS
): AnnouncementUpdate {
  const text = candidate.trim();
  if (!text || text === state.text) return { ...state, changed: false };
  if (!force && state.lastAt > 0 && now - state.lastAt < minIntervalMs) {
    return { ...state, changed: false };
  }
  return { text, lastAt: now, changed: true };
}

/** Human-readable step labels for the flow's step indicator. */
export const ANCHOR_FLOW_STEPS = [
  "Details & quote",
  "Authenticate & start",
  "Open anchor / submit",
  "Track status",
] as const;

/* ------------------------------------------------------------------ */
/* Allowlist validation + capability matrix + directory (issue #55)    */
/* ------------------------------------------------------------------ */

/** One allowlist entry after startup validation. */
export interface AnchorValidation {
  anchor: AnchorConfig;
  /** False when the entry must not be offered for a flow. */
  enabled: boolean;
  /** Human-readable reasons the entry is disabled; empty when enabled. */
  reasons: string[];
}

/**
 * Validate the allowlist for `network`. Duplicate ids, non-https
 * endpoints, wrong-network pins, and structurally invalid entries are
 * disabled with a reason — never thrown — so one bad entry cannot crash
 * the wallet or hide the healthy anchors. Order is preserved here;
 * {@link loadAnchorDirectory} applies the neutral display ordering.
 *
 * Note: validation cannot detect a lookalike domain that is otherwise
 * well-formed. Allowlist edits are maintainer-reviewed for exactly that
 * reason; this check only enforces shape, uniqueness, and network.
 */
export function validateAllowlist(
  anchors: readonly AnchorConfig[],
  network: "testnet" | "mainnet"
): AnchorValidation[] {
  const seen = new Set<string>();
  return anchors.map((anchor) => {
    const reasons: string[] = [];
    if (seen.has(anchor.id)) {
      reasons.push(`Duplicate anchor id "${anchor.id}" in the allowlist.`);
    }
    seen.add(anchor.id);
    if (anchor.network !== undefined && anchor.network !== network) {
      reasons.push(
        `Allowlisted for ${anchor.network} only; this wallet is on ${network}.`
      );
    }
    try {
      validateAnchorConfig(anchor);
    } catch (e) {
      reasons.push(e instanceof Error ? e.message : "The allowlist entry is not valid.");
    }
    if (anchor.sep6TransferServer && !isHttpsEndpoint(anchor.sep6TransferServer)) {
      reasons.push("The SEP-6 server must be an https URL.");
    }
    if (anchor.quoteServer && !isHttpsEndpoint(anchor.quoteServer)) {
      reasons.push("The SEP-38 quote server must be an https URL.");
    }
    if (anchor.assets.length === 0) {
      reasons.push("No assets are allowlisted for this anchor.");
    }
    return { anchor, enabled: reasons.length === 0, reasons };
  });
}

/** Per-asset capability, traced to allowlist + toml data. */
export interface AssetCapability {
  code: string;
  issuer?: string;
  deposit: boolean;
  withdraw: boolean;
  /**
   * Whether identity checks are advertised for this anchor. `true` when
   * the toml advertises a KYC_SERVER; `"unknown"` otherwise — absence of
   * a KYC server does not prove no checks happen (SEP-24 anchors run
   * them hosted), so Nyx never claims `false` from silence.
   */
  kycRequired: boolean | "unknown";
  /** SEP-1 currency status when the toml advertised one. */
  status?: string;
}

export interface CapabilityMatrix {
  sep6: boolean;
  sep24: boolean;
  /** SEP-38 is a draft standard; quotes are indicative only, everywhere. */
  sep38: { available: boolean; draft: true; indicativeOnly: true };
  assets: AssetCapability[];
  /** True when the toml advertises a SEP-12 KYC_SERVER. */
  kycAdvertised: boolean;
  /** True when a toml was merged in; false = allowlist data only. */
  tomlVerified: boolean;
}

function sameAsset(
  a: { code: string; issuer?: string },
  b: { code: string; issuer?: string }
): boolean {
  return a.code === b.code && (a.issuer ?? undefined) === (b.issuer ?? undefined);
}

/**
 * Derive what an anchor can do. Without a toml this reflects the reviewed
 * allowlist alone. With a toml, every capability must be claimed by BOTH:
 * an endpoint the toml moved to another origin, or an asset the toml no
 * longer lists (or lists as `dead`), drops out — stale capabilities must
 * not start a flow. Nothing the toml adds beyond the allowlist appears.
 */
export function capabilityMatrix(
  anchor: AnchorConfig,
  toml?: AnchorToml
): CapabilityMatrix {
  const sep24 = toml
    ? Boolean(anchor.transferServerSep24) &&
      tomlEndpointMatches(toml.transferServerSep24, anchor.transferServerSep24)
    : Boolean(anchor.transferServerSep24);
  const sep6 = toml
    ? Boolean(anchor.sep6TransferServer) &&
      tomlEndpointMatches(toml.transferServer, anchor.sep6TransferServer)
    : Boolean(anchor.sep6TransferServer);
  const sep38Available = toml
    ? Boolean(anchor.quoteServer) &&
      tomlEndpointMatches(toml.anchorQuoteServer, anchor.quoteServer)
    : Boolean(anchor.quoteServer);
  const kycAdvertised = Boolean(toml?.kycServer);
  const anyFlow = sep6 || sep24;

  const assets: AssetCapability[] = anchor.assets.map((asset) => {
    const listed = toml?.currencies.find((c) => sameAsset(c, asset));
    const stillListed = !toml || Boolean(listed);
    const live = listed?.status !== "dead";
    const usable = anyFlow && stillListed && live;
    return {
      code: asset.code,
      issuer: asset.issuer,
      deposit: usable,
      withdraw: usable,
      kycRequired: kycAdvertised ? true : "unknown",
      status: listed?.status,
    };
  });

  return {
    sep6,
    sep24,
    sep38: { available: sep38Available, draft: true, indicativeOnly: true },
    assets,
    kycAdvertised,
    tomlVerified: Boolean(toml),
  };
}

/** One directory row: validation, capabilities, and toml load state. */
export interface AnchorDirectoryRow {
  anchor: AnchorConfig;
  enabled: boolean;
  /** Why the anchor is disabled/unavailable, when it is. */
  reasons: string[];
  matrix: CapabilityMatrix;
  tomlState: "loaded" | "unavailable" | "not-fetched";
}

export interface LoadDirectoryDeps {
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
  /** Set false to skip toml fetches (allowlist-only directory). */
  fetchToml?: boolean;
}

/**
 * Build the anchor directory for `network`: validate the allowlist, then
 * merge each enabled anchor's stellar.toml. Anchors degrade individually —
 * an unreachable toml marks that row `unavailable` with a reason while
 * the others load — and the result is ordered neutrally by name, then id
 * (no ranking, no endorsement, no paid placement).
 */
export async function loadAnchorDirectory(
  network: "testnet" | "mainnet",
  anchors: readonly AnchorConfig[] = ANCHOR_ALLOWLIST,
  deps: LoadDirectoryDeps = {}
): Promise<AnchorDirectoryRow[]> {
  const validations = validateAllowlist(anchors, network);
  const rows = await Promise.all(
    validations.map(async (validation): Promise<AnchorDirectoryRow> => {
      const { anchor } = validation;
      if (!validation.enabled || deps.fetchToml === false) {
        return {
          anchor,
          enabled: validation.enabled,
          reasons: validation.reasons,
          matrix: capabilityMatrix(anchor),
          tomlState: "not-fetched",
        };
      }
      const result = await fetchAnchorToml(
        { homeDomain: anchor.homeDomain },
        {
          fetchFn: deps.fetchFn,
          signal: deps.signal,
          // The reviewed registry allowlist is the membership list for
          // discovery: only enabled entries may be fetched.
          allowlist: validations
            .filter((v) => v.enabled)
            .map((v) => ({ homeDomain: v.anchor.homeDomain })),
          networkPassphrase: network === "mainnet" ? Networks.PUBLIC : Networks.TESTNET,
        }
      );
      if (result.ok) {
        return {
          anchor,
          enabled: true,
          reasons: [],
          matrix: capabilityMatrix(anchor, result.toml),
          tomlState: "loaded",
        };
      }
      return {
        anchor,
        enabled: true,
        reasons: [
          "Could not load this anchor's stellar.toml, so its capabilities are shown from the reviewed allowlist only and are not re-verified.",
        ],
        matrix: capabilityMatrix(anchor),
        tomlState: "unavailable",
      };
    })
  );
  return rows.sort(
    (a, b) =>
      a.anchor.name.localeCompare(b.anchor.name) || a.anchor.id.localeCompare(b.anchor.id)
  );
}
