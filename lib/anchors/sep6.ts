// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
import { authenticateWithAnchor, isSafeAnchorUrl, safeAnchorText } from "./auth";
import {
  AnchorError,
  savePendingRecord,
  safeAnchorText as safeText,
  validateAnchorConfig,
  type AnchorConfig,
  type AnchorDirection,
  type Sep24Deps,
} from "./sep24";
import { formatRational } from "../stellar/rational";
import { isValidAmount, isValidMemo } from "../stellar/validation";
import { parseDecimal } from "./fees";
import { validateAnchorInstructions, type AnchorInstructionReview } from "./instructions";

/**
 * SEP-6 API deposit/withdraw (issues #59, #61).
 *
 * Non-interactive path for anchors that allowlist TRANSFER_SERVER (SEP-6):
 * the same SEP-10 JWT authenticates the request, Nyx POSTs the transaction
 * fields, and the anchor returns a transaction id and status. Nothing is
 * hosted by Nyx and the transaction id is persisted locally with the same
 * recovery rules as SEP-24, so a reload never loses a transfer in flight.
 */

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export interface Sep6Transaction {
  id: string;
  status: string;
  kind?: string;
  moreInfoUrl?: string;
}

export interface Sep6StartRequest {
  direction: AnchorDirection;
  assetCode: string;
  account: string;
  amount?: string;
  memo?: string;
}

function sep6Base(config: AnchorConfig): URL {
  validateAnchorConfig(config);
  if (!config.sep6TransferServer) {
    throw new AnchorError(
      "sep6_unavailable",
      "This anchor does not offer the SEP-6 API flow in Nyx."
    );
  }
  let url: URL;
  try {
    url = new URL(config.sep6TransferServer);
  } catch {
    throw new AnchorError(
      "invalid_config",
      "The anchor SEP-6 server is not a valid URL."
    );
  }
  if (!isSafeAnchorUrl(url) || url.username || url.password) {
    throw new AnchorError(
      "invalid_config",
      "The anchor SEP-6 server must be an https URL without embedded credentials."
    );
  }
  return url;
}

function parseTransaction(raw: unknown, idHint?: string): Sep6Transaction {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new AnchorError(
      "invalid_response",
      "The anchor returned a response Nyx could not read."
    );
  }
  const body = raw as Record<string, unknown>;
  const tx =
    typeof body.transaction === "object" && body.transaction !== null
      ? (body.transaction as Record<string, unknown>)
      : body;
  const id = typeof tx.id === "string" ? tx.id.trim() : (idHint ?? "");
  if (!SAFE_ID.test(id)) {
    throw new AnchorError(
      "invalid_response",
      "The anchor did not return a valid transaction id."
    );
  }
  const status = typeof tx.status === "string" ? safeText(tx.status, 64) : "";
  if (!status) {
    throw new AnchorError(
      "invalid_response",
      "The anchor did not return a transaction status."
    );
  }
  let moreInfoUrl: string | undefined;
  if (typeof tx.more_info_url === "string") {
    try {
      const candidate = new URL(tx.more_info_url);
      if (candidate.protocol === "https:" && !candidate.username && !candidate.password) {
        moreInfoUrl = tx.more_info_url;
      }
    } catch {
      // Ignore malformed or non-https more_info_url values.
    }
  }
  return {
    id,
    status,
    kind: typeof tx.kind === "string" ? safeAnchorText(tx.kind, 32) : undefined,
    moreInfoUrl,
  };
}

async function sep6Fetch(
  deps: Sep24Deps,
  url: string,
  init: RequestInit,
  unreachable: string
): Promise<Record<string, unknown>> {
  const fetchFn = deps.fetchFn ?? fetch;
  let response: Response;
  try {
    response = await fetchFn(url, { ...init, redirect: "error", signal: deps.signal });
  } catch {
    throw new AnchorError("network", unreachable);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new AnchorError(
      "invalid_response",
      "The anchor returned a response Nyx could not read."
    );
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new AnchorError(
      "invalid_response",
      "The anchor returned a response Nyx could not read."
    );
  }
  const record = body as Record<string, unknown>;
  if (!response.ok) {
    const message = typeof record.error === "string" ? safeAnchorText(record.error) : "";
    throw new AnchorError("anchor_error", message || "The anchor refused the request.");
  }
  return record;
}

export class Sep6Client {
  private readonly config: AnchorConfig;
  private readonly deps: Sep24Deps;

  constructor(config: AnchorConfig, deps: Sep24Deps = {}) {
    this.config = config;
    this.deps = deps;
  }

  private token(account: string): Promise<string> {
    if (this.deps.getToken) return this.deps.getToken(account);
    return authenticateWithAnchor(this.config, account, {
      fetchFn: this.deps.fetchFn,
      sign: this.deps.sign,
      signal: this.deps.signal,
      confirm: this.deps.confirmAuth,
      now: this.deps.now,
    });
  }

  async start(
    req: Sep6StartRequest
  ): Promise<{ transaction: Sep6Transaction; recordId: string }> {
    const base = sep6Base(this.config);
    if (req.direction !== "deposit" && req.direction !== "withdraw") {
      throw new AnchorError("invalid_request", "Choose deposit or withdraw.");
    }
    if (!this.config.assets.some((a) => a.code === req.assetCode)) {
      throw new AnchorError(
        "invalid_request",
        "That asset is not allowlisted for this anchor in Nyx."
      );
    }
    if (req.amount !== undefined && req.amount !== "" && !isValidAmount(req.amount)) {
      throw new AnchorError(
        "invalid_request",
        "Enter a positive amount with at most 7 decimal places."
      );
    }
    if (req.memo !== undefined && req.memo !== "" && !isValidMemo(req.memo)) {
      throw new AnchorError("invalid_request", "Memo must be at most 28 bytes.");
    }

    const token = await this.token(req.account);
    const form = new URLSearchParams();
    form.set("asset_code", req.assetCode);
    form.set("account", req.account);
    if (req.amount) form.set("amount", req.amount.trim());
    if (req.memo) {
      form.set("memo", req.memo);
      form.set("memo_type", "text");
    }
    const url = `${base.toString().replace(/\/+$/, "")}/transactions/${req.direction}`;
    const body = await sep6Fetch(
      this.deps,
      url,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: form.toString(),
      },
      "Nyx could not reach the anchor to start the transfer. Check your connection and try again."
    );
    const transaction = parseTransaction(body);
    const asset = this.config.assets.find((a) => a.code === req.assetCode);
    const nowMs = this.deps.now?.() ?? Date.now();
    savePendingRecord(
      {
        id: transaction.id,
        anchorId: this.config.id,
        anchorName: this.config.name,
        assetCode: req.assetCode,
        assetIssuer: asset?.issuer,
        direction: req.direction,
        account: req.account,
        amount: req.amount?.trim() ? req.amount.trim() : null,
        memo: req.memo ? req.memo : null,
        createdAt: new Date(nowMs).toISOString(),
        state: "pending",
        protocol: "sep6",
        status: transaction.status,
      },
      [this.config],
      this.deps.storage,
      nowMs
    );
    return { transaction, recordId: transaction.id };
  }

  async transactionStatus(id: string, account: string): Promise<Sep6Transaction> {
    const base = sep6Base(this.config);
    if (!SAFE_ID.test(id)) {
      throw new AnchorError("invalid_request", "That transaction id is not valid.");
    }
    const token = await this.token(account);
    const url = new URL(`${base.toString().replace(/\/+$/, "")}/transaction`);
    url.searchParams.set("id", id);
    const body = await sep6Fetch(
      this.deps,
      url.toString(),
      {
        method: "GET",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      },
      "Nyx could not reach the anchor to check the transaction status."
    );
    return parseTransaction(body, id);
  }

  async info(): Promise<Sep6Result<Sep6Info>> {
    const base = sep6Base(this.config);
    const result = await sep6Http(this.deps, `${trimBase(base)}/info`, null);
    if (isErrorResult(result)) return result;
    if (result.status < 200 || result.status >= 300 || !result.body) {
      return sep6ErrorResult(result.body ?? {}, result.status, base.origin);
    }
    return { kind: "ok", value: parseSep6Info(result.body) };
  }

  async deposit(params: Sep6DepositParams): Promise<Sep6Result<Sep6DepositInstructions>> {
    const config = this.config;
    const base = sep6Base(config);
    if (!config.assets.some((a) => a.code === params.assetCode)) {
      throw new AnchorError(
        "invalid_request",
        "That asset is not allowlisted for this anchor in Nyx."
      );
    }
    if (params.amount && !isValidAmount(params.amount)) {
      throw new AnchorError(
        "invalid_request",
        "Enter a positive amount with at most 7 decimal places."
      );
    }
    const token = await this.token(params.account);
    const url = new URL(`${trimBase(base)}/deposit`);
    url.searchParams.set("asset_code", params.assetCode);
    url.searchParams.set("account", params.account);
    if (params.amount) url.searchParams.set("amount", params.amount.trim());
    if (params.memo) {
      url.searchParams.set("memo", params.memo);
      url.searchParams.set("memo_type", params.memoType ?? "text");
    }
    const result = await sep6Http(this.deps, url.toString(), token);
    if (isErrorResult(result)) return result;
    if (result.status < 200 || result.status >= 300 || !result.body) {
      return sep6ErrorResult(result.body ?? {}, result.status, base.origin);
    }
    return {
      kind: "ok",
      value: {
        how:
          typeof result.body.how === "string"
            ? safeText(result.body.how, 300)
            : undefined,
        ...instructionFields(result.body),
      },
    };
  }

  async withdraw(
    params: Sep6WithdrawParams
  ): Promise<Sep6Result<Sep6WithdrawInstructions>> {
    const config = this.config;
    const base = sep6Base(config);
    const asset = config.assets.find((a) => a.code === params.assetCode);
    if (!asset) {
      throw new AnchorError(
        "invalid_request",
        "That asset is not allowlisted for this anchor in Nyx."
      );
    }
    if (!isValidAmount(params.amount)) {
      throw new AnchorError(
        "invalid_request",
        "Enter a positive amount with at most 7 decimal places."
      );
    }
    const token = await this.token(params.account);
    const url = new URL(`${trimBase(base)}/withdraw`);
    url.searchParams.set("asset_code", params.assetCode);
    url.searchParams.set("account", params.account);
    url.searchParams.set("amount", params.amount.trim());
    if (params.type) url.searchParams.set("type", params.type);
    if (params.dest) url.searchParams.set("dest", params.dest);
    if (params.destExtra) url.searchParams.set("dest_extra", params.destExtra);
    const result = await sep6Http(this.deps, url.toString(), token);
    if (isErrorResult(result)) return result;
    if (result.status < 200 || result.status >= 300 || !result.body) {
      return sep6ErrorResult(result.body ?? {}, result.status, base.origin);
    }
    const fields = instructionFields(result.body);
    const accountId =
      typeof result.body.account_id === "string" ? result.body.account_id : "";
    const memoType =
      typeof result.body.memo_type === "string" ? result.body.memo_type : undefined;
    const memo = typeof result.body.memo === "string" ? result.body.memo : undefined;
    // Validate before display/action: a hostile or buggy anchor must not be
    // able to point the send flow at a wrong destination or memo, and the
    // amount is checked against the limits this very response advertised
    // (limits can change between quote and submit — re-check, don't trust).
    const review = validateAnchorInstructions(
      {
        direction: "withdraw",
        destination: accountId,
        memoType,
        memo,
        amount: params.amount.trim(),
        assetCode: params.assetCode,
        assetIssuer: asset.issuer,
        etaSeconds: fields.etaSeconds,
      },
      {
        selectedAsset: { code: asset.code, issuer: asset.issuer },
        minAmount: fields.minAmount,
        maxAmount: fields.maxAmount,
      }
    );
    return {
      kind: "ok",
      value: {
        accountId,
        memoType,
        memo,
        ...fields,
        review,
        actionable: !review.blocked,
      },
    };
  }

  async transactions(params: {
    assetCode: string;
    account: string;
    kind?: "deposit" | "withdraw";
    limit?: number;
  }): Promise<Sep6Result<Sep6Transaction[]>> {
    const base = sep6Base(this.config);
    const token = await this.token(params.account);
    const url = new URL(`${trimBase(base)}/transactions`);
    url.searchParams.set("asset_code", params.assetCode);
    url.searchParams.set("account", params.account);
    if (params.kind) url.searchParams.set("kind", params.kind);
    if (params.limit !== undefined) {
      url.searchParams.set(
        "limit",
        String(Math.min(Math.max(1, Math.floor(params.limit)), 100))
      );
    }
    const result = await sep6Http(this.deps, url.toString(), token);
    if (isErrorResult(result)) return result;
    if (result.status < 200 || result.status >= 300 || !result.body) {
      return sep6ErrorResult(result.body ?? {}, result.status, base.origin);
    }
    const raw = result.body.transactions;
    if (!Array.isArray(raw)) {
      return {
        kind: "invalid-response",
        message: "The anchor returned a response Nyx could not read.",
        nextAction: "Try again later, or choose a different anchor.",
      };
    }
    const transactions: Sep6Transaction[] = [];
    for (const entry of raw.slice(0, 100)) {
      try {
        transactions.push(parseTransaction({ transaction: entry }));
      } catch {
        // Skip malformed entries rather than failing the whole list.
      }
    }
    return { kind: "ok", value: transactions };
  }
}

/* ------------------------------------------------------------------ */
/* Typed SEP-6 client: /info, /deposit, /withdraw, /transactions (#59) */
/* ------------------------------------------------------------------ */

/**
 * Every documented SEP-6 error shape as a discriminated result with safe
 * user copy and a next action, instead of a thrown string. Anchor text is
 * sanitised (`safeAnchorText`) and only ever rendered as text.
 */
export type Sep6ErrorResult =
  | {
      kind: "customer-info-status";
      status: "pending" | "denied";
      moreInfoUrl?: string;
      message: string;
      nextAction: string;
    }
  | {
      kind: "interactive-customer-info-needed";
      /** Anchor-hosted KYC URL, origin-checked against the SEP-6 server. */
      url: string;
      id?: string;
      message: string;
      nextAction: string;
    }
  | {
      kind: "non-interactive-customer-info-needed";
      /** Field names the anchor wants; Nyx does not collect them. */
      fields: string[];
      message: string;
      nextAction: string;
    }
  | {
      kind: "transaction-requiring-fee-update";
      feeFixed?: string;
      feePercent?: string;
      message: string;
      nextAction: string;
    }
  | { kind: "authentication-required"; message: string; nextAction: string }
  | {
      kind: "anchor-error";
      httpStatus: number;
      message: string;
      nextAction: string;
    }
  | { kind: "invalid-response"; message: string; nextAction: string }
  | { kind: "network"; message: string; nextAction: string };

export type Sep6Result<T> = { kind: "ok"; value: T } | Sep6ErrorResult;

/** One asset's advertised SEP-6 terms. Amounts are decimal strings. */
export interface Sep6AssetInfo {
  enabled: boolean;
  authenticationRequired: boolean;
  minAmount?: string;
  maxAmount?: string;
  feeFixed?: string;
  /** Percentage points, as a decimal string (never a float). */
  feePercent?: string;
  /** Extra fields the anchor may ask for, by name. */
  fields: Record<
    string,
    { description?: string; optional?: boolean; choices?: string[] }
  >;
}

export interface Sep6Info {
  deposit: Record<string, Sep6AssetInfo>;
  withdraw: Record<string, Sep6AssetInfo>;
  feeEnabled: boolean;
  transactionsEnabled: boolean;
  transactionEnabled: boolean;
}

export interface Sep6DepositInstructions {
  /** How to pay the anchor (e.g. bank reference), sanitised for display. */
  how?: string;
  id?: string;
  etaSeconds?: number;
  minAmount?: string;
  maxAmount?: string;
  feeFixed?: string;
  feePercent?: string;
  extraInfoMessage?: string;
}

export interface Sep6WithdrawInstructions {
  /** Destination account the anchor says to pay. */
  accountId: string;
  memoType?: string;
  memo?: string;
  id?: string;
  etaSeconds?: number;
  minAmount?: string;
  maxAmount?: string;
  feeFixed?: string;
  feePercent?: string;
  extraInfoMessage?: string;
  /**
   * Validation of the payment instructions against the selected asset and
   * advertised limits. `actionable` is false when any block finding
   * exists (bad destination, bad memo, amount out of bounds, …): such
   * instructions are shown as a warning, never as something to act on,
   * and nothing is ever auto-sent — a valid set still goes through the
   * existing review-then-sign send UI.
   */
  review: AnchorInstructionReview;
  actionable: boolean;
}

function decimalString(raw: unknown, decimals = 7): string | undefined {
  const parsed = parseDecimal(raw);
  return parsed ? formatRational(parsed, decimals) : undefined;
}

function safeHttpsUrl(raw: unknown, origin?: string): string | undefined {
  if (typeof raw !== "string") return undefined;
  try {
    const url = new URL(raw);
    if (!isSafeAnchorUrl(url) || url.username || url.password) return undefined;
    if (origin && url.origin !== origin) return undefined;
    return raw;
  } catch {
    return undefined;
  }
}

function parseAssetInfo(raw: unknown): Sep6AssetInfo | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  const fields: Sep6AssetInfo["fields"] = {};
  const rawFields =
    typeof body.fields === "object" && body.fields !== null
      ? (body.fields as Record<string, unknown>)
      : {};
  for (const [name, spec] of Object.entries(rawFields).slice(0, 32)) {
    const s =
      typeof spec === "object" && spec !== null ? (spec as Record<string, unknown>) : {};
    fields[safeText(name, 64)] = {
      description:
        typeof s.description === "string" ? safeText(s.description, 200) : undefined,
      optional: typeof s.optional === "boolean" ? s.optional : undefined,
      choices: Array.isArray(s.choices)
        ? s.choices
            .filter((c): c is string => typeof c === "string")
            .slice(0, 16)
            .map((c) => safeText(c, 64))
        : undefined,
    };
  }
  return {
    enabled: body.enabled === true,
    authenticationRequired: body.authentication_required === true,
    minAmount: decimalString(body.min_amount),
    maxAmount: decimalString(body.max_amount),
    feeFixed: decimalString(body.fee_fixed),
    feePercent: decimalString(body.fee_percent, 10),
    fields,
  };
}

function parseInfoSection(raw: unknown): Record<string, Sep6AssetInfo> {
  const out: Record<string, Sep6AssetInfo> = {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return out;
  for (const [code, spec] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9]{1,12}$/.test(code)) continue;
    const parsed = parseAssetInfo(spec);
    if (parsed) out[code] = parsed;
  }
  return out;
}

function parseSep6Info(body: Record<string, unknown>): Sep6Info {
  const flag = (raw: unknown): boolean =>
    typeof raw === "object" &&
    raw !== null &&
    (raw as Record<string, unknown>).enabled === true;
  return {
    deposit: parseInfoSection(body.deposit),
    withdraw: parseInfoSection(body.withdraw),
    feeEnabled: flag(body.fee),
    transactionsEnabled: flag(body.transactions),
    transactionEnabled: flag(body.transaction),
  };
}

/** Map an anchor error body to the SEP-6 taxonomy. Pure; exported for tests. */
export function sep6ErrorResult(
  body: Record<string, unknown>,
  httpStatus: number,
  sep6Origin: string
): Sep6ErrorResult {
  const type = typeof body.type === "string" ? body.type : "";
  const anchorMessage = typeof body.error === "string" ? safeAnchorText(body.error) : "";
  switch (type) {
    case "customer_info_status": {
      const status = body.status === "denied" ? "denied" : "pending";
      return {
        kind: "customer-info-status",
        status,
        moreInfoUrl: safeHttpsUrl(body.more_info_url),
        message:
          status === "denied"
            ? "The anchor could not verify your identity, so this transfer cannot continue."
            : "The anchor is still checking your identity information.",
        nextAction:
          status === "denied"
            ? "Contact the anchor for help, or choose a different anchor. Nyx does not collect identity documents."
            : "Wait for the anchor to finish, then try again.",
      };
    }
    case "interactive_customer_info_needed": {
      const url = safeHttpsUrl(body.url, sep6Origin);
      if (!url) {
        return {
          kind: "invalid-response",
          message:
            "The anchor asked Nyx to open an identity-check page on an origin that is not allowlisted, so it was blocked.",
          nextAction:
            "Do not continue with this anchor; try again later or pick another.",
        };
      }
      return {
        kind: "interactive-customer-info-needed",
        url,
        id: typeof body.id === "string" && SAFE_ID.test(body.id) ? body.id : undefined,
        message:
          "The anchor needs identity information before this transfer can continue.",
        nextAction:
          "Continue on the anchor's own site to provide it. Nyx never collects or stores identity documents.",
      };
    }
    case "non_interactive_customer_info_needed": {
      const fields = Array.isArray(body.fields)
        ? body.fields
            .filter((f): f is string => typeof f === "string")
            .slice(0, 32)
            .map((f) => safeText(f, 64))
        : [];
      return {
        kind: "non-interactive-customer-info-needed",
        fields,
        message:
          "The anchor needs information Nyx does not collect" +
          (fields.length ? ` (${fields.join(", ")})` : "") +
          ".",
        nextAction:
          "Use the anchor's own site or an interactive (SEP-24) flow instead. Do not enter identity or bank details into Nyx.",
      };
    }
    case "transaction_requiring_fee_update":
      return {
        kind: "transaction-requiring-fee-update",
        feeFixed: decimalString(body.fee_fixed),
        feePercent: decimalString(body.fee_percent, 10),
        message:
          anchorMessage ||
          "The anchor's fee for this transfer has changed since it was quoted.",
        nextAction: "Review the updated fee and confirm again before anything is sent.",
      };
    case "authentication_required":
      return {
        kind: "authentication-required",
        message: "The anchor needs you to authenticate again.",
        nextAction: "Sign in to the anchor again, then retry.",
      };
    default:
      return {
        kind: "anchor-error",
        httpStatus,
        message: anchorMessage || "The anchor refused the request.",
        nextAction: "Check the details and try again, or choose a different anchor.",
      };
  }
}

interface Sep6HttpResult {
  status: number;
  body: Record<string, unknown> | null;
}

async function sep6Http(
  deps: Sep24Deps,
  url: string,
  token: string | null
): Promise<Sep6HttpResult | Sep6ErrorResult> {
  const fetchFn = deps.fetchFn ?? fetch;
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      redirect: "error",
      signal: deps.signal,
    });
  } catch {
    return {
      kind: "network",
      message: "Nyx could not reach the anchor. Check your connection and try again.",
      nextAction: "Retry when you are back online.",
    };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    // Anchors sometimes return HTML error pages; that is not JSON Nyx can
    // act on, and the markup is never rendered.
    return {
      kind: "invalid-response",
      message: "The anchor returned a response Nyx could not read.",
      nextAction: "Try again later, or choose a different anchor.",
    };
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return {
      kind: "invalid-response",
      message: "The anchor returned a response Nyx could not read.",
      nextAction: "Try again later, or choose a different anchor.",
    };
  }
  return { status: response.status, body: body as Record<string, unknown> };
}

function isErrorResult(
  result: Sep6HttpResult | Sep6ErrorResult
): result is Sep6ErrorResult {
  return "kind" in result;
}

export interface Sep6DepositParams {
  assetCode: string;
  account: string;
  amount?: string;
  memo?: string;
  memoType?: "text" | "id" | "hash";
}

export interface Sep6WithdrawParams {
  assetCode: string;
  account: string;
  /** Decimal-string amount the user intends to withdraw. */
  amount: string;
  type?: string;
  /**
   * Destination reference the anchor requires (e.g. bank account id).
   * Nyx's UI does not collect bank details; this is a pass-through for a
   * caller that already holds the value from the anchor's own flow.
   */
  dest?: string;
  destExtra?: string;
}

function trimBase(base: URL): string {
  return base.toString().replace(/\/+$/, "");
}

function instructionFields(body: Record<string, unknown>) {
  const extra =
    typeof body.extra_info === "object" && body.extra_info !== null
      ? (body.extra_info as Record<string, unknown>)
      : {};
  return {
    id: typeof body.id === "string" && SAFE_ID.test(body.id) ? body.id : undefined,
    etaSeconds:
      typeof body.eta === "number" && Number.isFinite(body.eta) && body.eta >= 0
        ? Math.floor(body.eta)
        : undefined,
    minAmount: decimalString(body.min_amount),
    maxAmount: decimalString(body.max_amount),
    feeFixed: decimalString(body.fee_fixed),
    feePercent: decimalString(body.fee_percent, 10),
    extraInfoMessage:
      typeof extra.message === "string" ? safeText(extra.message, 300) : undefined,
  };
}
