// free signals: https://194-242-56-10.sslip.io/m/gh
"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { Card, CardTitle } from "./ui/Card";
import { Button } from "./ui/Button";
import { ExternalLink } from "./ui/ExternalLink";
import { Input } from "./ui/Input";
import { FormErrorSummary } from "./ui/FormErrorSummary";
import { useWallet } from "./WalletProvider";
import { useConnectivity } from "./ConnectivityProvider";
import { connectivityGuidance } from "../lib/connectivity";
import { orderBalances } from "../lib/assets/preferences";
import { useAssetPreferences } from "./useAssetPreferences";
import {
  buildSendTransaction,
  estimateFeeXlm,
  fetchBaseFee,
  SequenceConflictError,
} from "../lib/stellar/payments";
import { getFeeTiers } from "../lib/stellar/fees";
import {
  classifyDestinationInput,
  isValidAddress,
  isValidAmount,
  isValidMemo,
  MAX_MEMO_BYTES,
  memoByteLength,
  isAmountWithinBalance,
  percentageOfSpendable,
  spendableAfterFee,
  subtractAmounts,
  toStroops,
} from "../lib/stellar/validation";
import { recordSubmittedTransaction } from "../lib/stellar/tx-tracker";
import { explorerTxUrl, stellarConfig } from "../lib/stellar/config";
import { MIN_REFRESH_INTERVAL_MS } from "../lib/stellar/client";
import {
  isFederatedAddress,
  isResolutionFresh,
  resolutionChanged,
  resolveFederatedAddress,
  type FederationResolution,
} from "../lib/stellar/federation";
import {
  checkDestinationAccount,
  clearSendDraft,
  hasDraftAssetTrustline,
  isEmptySendDraft,
  loadSendDraft,
  parseSendDraft,
  saveSendDraft,
  SEND_DRAFT_STORAGE_KEY,
  transitionSendFlow,
  type SendFlowEvent,
  type SendFlowPhase,
} from "../lib/stellar/draft";
import { friendlyErrorMessage } from "../lib/errors";
import {
  applyMemoTemplate,
  deleteMemoTemplate,
  getMemoTemplates,
  saveMemoTemplate,
  type MemoTemplate,
} from "../lib/memo-templates";
import { describeLifecycleError } from "../lib/stellar/lifecycle";
import { AddressBook } from "./AddressBook";
import { browserContactStore, type Contact } from "../lib/contacts";
import { AddressFingerprint } from "./AddressFingerprint";
import {
  addressFingerprint,
  copyText,
  DEFAULT_CLIPBOARD_AUTO_CLEAR_MS,
} from "../lib/clipboard";
import { isQrScannerSupported } from "../lib/qr/scanner";
import { QrScannerModal } from "./QrScannerModal";
import { buildPaymentReceiptText } from "../lib/payment-receipt";
import { TxStatusPanel } from "./TxStatusPanel";
import {
  DUPLICATE_PAYMENT_WINDOW_MS,
  findLikelyDuplicate,
} from "../lib/stellar/duplicate-check";
import {
  getRecentHistorySnapshot,
  subscribeRecentHistory,
} from "../lib/stellar/recent-history";

/**
 * Federation lookup state for a `name*domain` destination. A resolution is
 * only ever trusted after the user explicitly confirms the resolved
 * account, and it is re-checked on entering review (and again at confirm
 * if it has expired) so a changed answer blocks submission.
 */
type FederationState =
  | { status: "idle" }
  | { status: "resolving"; address: string }
  | { status: "resolved"; resolution: FederationResolution; confirmed: boolean }
  | { status: "error"; address: string; message: string };

/**
 * Last completed lookup, keyed by the exact input it answered and the
 * destination-edit epoch it answered in. The epoch increments on every
 * destination edit, so editing away and re-typing the identical address
 * cannot resurrect a previous resolution or its confirmation.
 */
type FederationLookup =
  | {
      status: "resolved";
      address: string;
      epoch: number;
      resolution: FederationResolution;
      confirmed: boolean;
    }
  | { status: "error"; address: string; epoch: number; message: string };

type DraftNotice = {
  tone: "restored" | "info" | "warning";
  text: string;
};

/** Pause after typing before a federation lookup fires. */
const FEDERATION_DEBOUNCE_MS = 600;
const NOOP_SUBSCRIBE = () => () => {};

function makeTabId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `tab-${Math.random().toString(36).slice(2, 10)}`;
}

function parseAssetKey(key: string): { assetCode: string; assetIssuer?: string } {
  if (key === "native" || !key.includes(":")) {
    return { assetCode: "native" };
  }
  const idx = key.indexOf(":");
  return {
    assetCode: key.slice(0, idx),
    assetIssuer: key.slice(idx + 1) || undefined,
  };
}

/**
 * Send flow modelled as an explicit state machine:
 * editing -> reviewing -> submitting -> confirmed | failed.
 *
 * Non-secret draft fields persist across navigation, reload, and short lock
 * grace windows; restoring always lands in "editing" (never "reviewing" or
 * "submitting") and re-runs all validation and read-only account/asset
 * checks before review is reachable.
 */
/** Pure field validation for the send form; returns per-field errors. */
function validateSendFields(input: {
  federated: boolean;
  federation: FederationState;
  destination: string;
  assetKey: string;
  balances: Parameters<typeof hasDraftAssetTrustline>[2];
  amount: string;
  spendable: string;
  federationMemo: string | undefined;
  memo: string;
}): Record<string, string> {
  const { federated, federation, destination, assetKey, balances, amount, spendable, federationMemo, memo } = input;
const errs: Record<string, string> = {};
if (federated) {
  // A federated destination is only usable once resolved, confirmed
  // by the user, and still fresh. Never fall back to a raw reading.
  if (federation.status === "resolving") {
    errs.destination = "Wait for the federation lookup to finish.";
  } else if (federation.status === "error") {
    errs.destination = federation.message;
  } else if (federation.status !== "resolved") {
    errs.destination =
      "Enter a federated address as name*domain, or a G… account address.";
  } else if (!federation.confirmed) {
    errs.destination =
      "Confirm the resolved account below before reviewing the payment.";
  }
  // An expired-but-confirmed resolution is not blocked here: both
  // entering review and confirming re-resolve and compare first.
} else if (!isValidAddress(destination)) {
  errs.destination =
    "Enter a valid Stellar account address (starts with G, 56 characters), or a federated name*domain address.";
}

const { assetCode, assetIssuer } = parseAssetKey(assetKey);
if (!hasDraftAssetTrustline(assetCode, assetIssuer, balances)) {
  errs.asset =
    "Selected asset no longer has a trustline or balance on this account. Choose another asset or add the trustline first.";
}

if (!isValidAmount(amount)) {
  errs["amount"] = "Enter a positive amount with at most 7 decimal places.";
} else if (!isAmountWithinBalance(amount, spendable)) {
  errs["amount"] = `Amount exceeds your spendable balance (${spendable} after reserves).`;
}
if (!federationMemo && memo && !isValidMemo(memo)) {
  errs.memo = "Memo must be at most 28 bytes.";
}
  return errs;
}

/** Current time for the post-submit refresh throttle (event handler only). */
function refreshThrottleNow(): number {
  return Date.now();
}

export function SendForm() {
  const {
    publicKey,
    account,
    balances,
    reserve,
    status,
    draftLockExpired,
    clearDraftLockExpired,
    signAndSubmit,
    friendlyError,
    refresh,
  } = useWallet();

  const { prefs: assetPrefs } = useAssetPreferences(publicKey);

  const [destination, setDestination] = useState("");
  // Bumped on every destination edit; lookups only count for their epoch.
  const [destinationEpoch, setDestinationEpoch] = useState(0);
  /**
   * A paste-guard warning to show beneath the destination field. Set when
   * classifyDestinationInput catches a problematic paste (secret key, muxed
   * address, internal whitespace); cleared on the next valid edit.
   * Never contains the original secret value.
   */
  const [destinationPasteWarning, setDestinationPasteWarning] = useState<string | null>(
    null
  );
  const [lookup, setLookup] = useState<FederationLookup | null>(null);
  // Monotonic token so a slow lookup can never overwrite a newer input.
  const federationRequest = useRef(0);
  const [assetKey, setAssetKey] = useState("native");
  const [manualAmount, setManualAmount] = useState("");
  const [selectedPercentage, setSelectedPercentage] = useState<number | null>(null);
  const [memo, setMemo] = useState("");
  const [memoTemplates, setMemoTemplates] = useState<MemoTemplate[]>([]);
  const [selectedTemplate, setSelectedTemplate] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{
    destination: string;
    destinationFingerprint: string;
    assetCode: string;
    assetIssuer?: string;
    amount: string;
    memo?: string;
    feeXlm: string;
    network: string;
    hash: string;
    timestamp: string;
  } | null>(null);
  const [copiedReceipt, setCopiedReceipt] = useState(false);
  const [receiptCopyFallback, setReceiptCopyFallback] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const errorSummaryRef = useRef<HTMLDivElement>(null);
  const setAmount = (value: string) => { setSelectedPercentage(null); setManualAmount(value); };
  const [phase, setPhase] = useState<SendFlowPhase>("editing");
  const phaseRef = useRef<SendFlowPhase>("editing");
  // eslint-disable-next-line react-hooks/refs -- synchronous mirror for guarded transitions
  phaseRef.current = phase;

  const [feeXlm, setFeeXlm] = useState<string | null>(null);
  const [feeStroops, setFeeStroops] = useState<string | null>(null);
  const [feeFreshness, setFeeFreshness] = useState<{
    fresh: boolean;
    stale: boolean;
    freshness: string;
  } | null>(null);
  // Monotonic token so a slow fee_stats response can never overwrite a newer
  // estimate (refresh race protection).
  const feeRequest = useRef(0);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastRefresh, setLastRefresh] = useState(0);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [showAddressBook, setShowAddressBook] = useState(false);
  const [selectedContact, setSelectedContact] = useState<Contact | null>(null);
  const { snapshot } = useConnectivity();
  const guidance = connectivityGuidance(snapshot);
  const submissionBlocked = guidance.level === "block";

  const [draftNotice, setDraftNotice] = useState<DraftNotice | null>(null);
  const [needsRevalidation, setNeedsRevalidation] = useState(false);
  const [revalidating, setRevalidating] = useState(false);
  const [revalidationReady, setRevalidationReady] = useState(true);
  const [missingAssetLabel, setMissingAssetLabel] = useState<string | null>(null);

  const [tabId] = useState(makeTabId);
  const hydratedAccountRef = useRef<string | null>(null);
  const revisionRef = useRef(0);
  const submittingRef = useRef(false);
  const revalidationSeqRef = useRef(0);

  const dispatchPhase = useCallback((event: SendFlowEvent): boolean => {
    const result = transitionSendFlow(phaseRef.current, event);
    if (!result.ok) {
      setError(result.reason);
      return false;
    }
    phaseRef.current = result.next;
    setPhase(result.next);
    return true;
  }, []);
  const [acknowledgedWarningKey, setAcknowledgedWarningKey] = useState<string | null>(
    null
  );
  const recentHistory = useSyncExternalStore(
    subscribeRecentHistory,
    getRecentHistorySnapshot,
    () => null
  );

  const reloadContacts = () => {
    setContacts(browserContactStore()?.list() ?? []);
  };
  const reloadMemoTemplates = () => {
    setMemoTemplates(getMemoTemplates());
  };
  // Contacts and memo templates live in localStorage, so first load
  // happens after mount to keep server and first client render alike.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(reloadContacts, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(reloadMemoTemplates, []);

  // Hydrate persisted draft once per unlocked account (always into "editing").
  useEffect(() => {
    if (!publicKey) {
      hydratedAccountRef.current = null;
      return;
    }
    if (hydratedAccountRef.current === publicKey) return;
    hydratedAccountRef.current = publicKey;

    if (draftLockExpired) {
      clearDraftLockExpired();
      // eslint-disable-next-line react-hooks/set-state-in-effect -- sync lock-expiry notice on mount
      setDraftNotice({
        tone: "info",
        text: "Previous send draft cleared because the wallet remained locked.",
      });
      return;
    }

    const loaded = loadSendDraft({
      network: stellarConfig.name,
      account: publicKey,
    });

    if (loaded.status === "discarded") {
      setDraftNotice({ tone: "info", text: loaded.message });
      return;
    }

    if (loaded.status === "restored") {
      const { draft } = loaded;
      revisionRef.current = draft.revision;
      setDestination(draft.destination);
      setDestinationEpoch((epoch) => epoch + 1);
      setAssetKey(
        draft.assetCode === "native" || !draft.assetIssuer
          ? "native"
          : `${draft.assetCode}:${draft.assetIssuer}`
      );
      setAmount(draft.amount);
      setMemo(draft.memoValue);
      setFieldErrors({});
      setError(null);
      setTxHash(null);
      phaseRef.current = "editing";
      setPhase("editing");
      setNeedsRevalidation(true);
      setRevalidationReady(false);
      setDraftNotice({
        tone: "restored",
        text: "Restored draft — please re-check",
      });
    }
  }, [publicKey, draftLockExpired, clearDraftLockExpired]);

  // Last-writer-wins synchronization when another tab edits or clears the draft.
  useEffect(() => {
    if (typeof window === "undefined" || !publicKey) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== SEND_DRAFT_STORAGE_KEY) return;
      if (phaseRef.current === "submitting" || phaseRef.current === "confirmed") return;

      if (event.newValue === null) {
        setDestination("");
        setDestinationEpoch((epoch) => epoch + 1);
        setAssetKey("native");
        setAmount("");
        setMemo("");
        setSelectedContact(null);
        setLookup(null);
        setFieldErrors({});
        setMissingAssetLabel(null);
        setNeedsRevalidation(false);
        setRevalidationReady(true);
        phaseRef.current = "editing";
        setPhase("editing");
        setDraftNotice({
          tone: "info",
          text: "Draft was cleared or sent in another tab.",
        });
        return;
      }

      const parsed = parseSendDraft(event.newValue, {
        network: stellarConfig.name,
        account: publicKey,
      });
      if (parsed.status !== "restored") {
        if (parsed.status === "discarded") {
          setDraftNotice({ tone: "info", text: parsed.message });
        }
        return;
      }
      if (parsed.draft.tabId && parsed.draft.tabId === tabId) {
        return;
      }
      const { draft } = parsed;
      revisionRef.current = draft.revision;
      setDestination(draft.destination);
      setDestinationEpoch((epoch) => epoch + 1);
      setSelectedContact(null);
      setLookup(null);
      setAssetKey(
        draft.assetCode === "native" || !draft.assetIssuer
          ? "native"
          : `${draft.assetCode}:${draft.assetIssuer}`
      );
      setAmount(draft.amount);
      setMemo(draft.memoValue);
      setFieldErrors({});
      setError(null);
      phaseRef.current = "editing";
      setPhase("editing");
      setNeedsRevalidation(true);
      setRevalidationReady(false);
      setDraftNotice({
        tone: "warning",
        text: "Draft updated in another tab (last change kept) — please re-check.",
      });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [publicKey, tabId]);

  // Picking a contact fills the full address. The nickname is a label
  // only; review still shows the whole destination for checking.
  const pickContact = (contact: Contact) => {
    setSelectedContact(contact);
    setDestination(contact.address);
    setDestinationEpoch((epoch) => epoch + 1);
    setFieldErrors((errs) => ({ ...errs, destination: "" }));
    setNeedsRevalidation(false);
    setRevalidationReady(true);
  };
  const scannerSupported = useSyncExternalStore<boolean | null>(
    NOOP_SUBSCRIBE,
    () => isQrScannerSupported(),
    () => null
  );
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerMessage, setScannerMessage] = useState<string | null>(null);

  const assetOptions = useMemo(
    () =>
      // Ordering only: pinned first, then XLM, then A-Z. Selection and
      // validation are unchanged.
      orderBalances(balances, assetPrefs.pinned).map((b) => ({
        key: b.assetIssuer ? `${b.assetCode}:${b.assetIssuer}` : "native",
        label:
          b.assetCode === "native"
            ? "XLM (lumens)"
            : `${b.assetCode} — ${b.assetIssuer?.slice(0, 8)}…`,
        balance: b,
      })),
    [balances, assetPrefs.pinned]
  );

  const selected = assetOptions.find((o) => o.key === assetKey);
  // Available-to-send from the exact reserves breakdown (#52): XLM is
  // total − minimum balance − selling liabilities; issued assets are
  // balance − selling liabilities. Read-only context; validation below
  // and the builder both enforce it.
  const spendable = selected?.balance.available ?? selected?.balance.total ?? "0";
  const isNativeAsset = !selected || selected.balance.assetCode === "native";
  const percentageShortcuts = [2500, 5000, 7500].map((basisPoints) => ({
    basisPoints,
    label: `${basisPoints / 100}%`,
    calculatedAmount:
      isNativeAsset && !reserve
        ? null
        : percentageOfSpendable(spendable, basisPoints),
  }));
  const maxAmount =
    isNativeAsset && !reserve
      ? null
      : isNativeAsset
        ? spendableAfterFee(spendable, feeXlm ?? "0.0000100")
        : spendable;
  const amount =
    selectedPercentage === null
      ? manualAmount
      : (percentageShortcuts.find(
          (shortcut) => shortcut.basisPoints === selectedPercentage
        )?.calculatedAmount ?? "");

  // Track whether the selected draft asset no longer has a trustline on-chain.
  useEffect(() => {
    if (status !== "ready" || !account) return;
    const { assetCode, assetIssuer } = parseAssetKey(assetKey);
    if (
      assetCode !== "native" &&
      !hasDraftAssetTrustline(assetCode, assetIssuer, balances)
    ) {
      const shortIssuer = assetIssuer ? `${assetIssuer.slice(0, 8)}…` : "unknown issuer";
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reflect removed trustline against loaded balances
      setMissingAssetLabel(`${assetCode} (${shortIssuer})`);
    } else {
      setMissingAssetLabel(null);
    }
  }, [assetKey, balances, status, account]);

  const federated = isFederatedAddress(destination);
  // Derived, not stored: a lookup only counts for the exact input it
  // answered, so editing the destination instantly invalidates any
  // previous resolution and its confirmation.
  const trimmedDestination = destination.trim();
  const federation: FederationState = useMemo(
    () =>
      !federated
        ? { status: "idle" }
        : lookup &&
            lookup.address === trimmedDestination &&
            lookup.epoch === destinationEpoch
          ? lookup.status === "resolved"
            ? {
                status: "resolved",
                resolution: lookup.resolution,
                confirmed: lookup.confirmed,
              }
            : { status: "error", address: lookup.address, message: lookup.message }
          : { status: "resolving", address: trimmedDestination },
    [federated, lookup, trimmedDestination, destinationEpoch]
  );
  const resolution = federation.status === "resolved" ? federation.resolution : null;
  // A memo demanded by federation is applied and locked: dropping it can
  // lose funds at exchanges/anchors, so it cannot be edited away while
  // the federated destination stands. The user's own memo text is kept
  // underneath and comes back if the destination stops being federated.
  const federationMemo = resolution?.memo;
  const effectiveMemo = federationMemo ?? memo;
  // Live UTF-8 byte count for the memo counter (#157), measured with the
  // same helper submit validation uses so the two never disagree. Counts
  // the effective memo, so a federation-locked memo shows its count too.
  const memoBytes = memoByteLength(effectiveMemo);
  const memoOverLimit = memoBytes > MAX_MEMO_BYTES;
  // Approaching the limit: within one 4-byte emoji of it. There is no
  // warning token, so this state is emphasis (ink + semibold) rather
  // than a colour; over the limit is danger plus a textual cue.
  const memoNearLimit = !memoOverLimit && memoBytes >= MAX_MEMO_BYTES - 4;
  const paymentDestination = resolution?.accountId ?? trimmedDestination;
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  const historyIsFresh =
    recentHistory?.account === publicKey &&
    nowMs - recentHistory.fetchedAt <= DUPLICATE_PAYMENT_WINDOW_MS;
  const likelyDuplicate =
    historyIsFresh && recentHistory && selected?.balance
      ? findLikelyDuplicate(
          {
            destination: paymentDestination,
            assetCode: selected.balance.assetCode,
            assetIssuer: selected.balance.assetIssuer,
            amount: amount.trim(),
            memo: effectiveMemo || undefined,
          },
          recentHistory.entries
        )
      : null;
  const isSelfSend = Boolean(publicKey && paymentDestination === publicKey);
  const warningKey = JSON.stringify([
    publicKey,
    paymentDestination,
    selected?.balance.assetCode,
    selected?.balance.assetIssuer,
    amount.trim(),
    effectiveMemo,
  ]);
  const warningAcknowledged = acknowledgedWarningKey === warningKey;
  const hasPaymentWarning = isSelfSend || likelyDuplicate !== null;

  // Debounced federation lookup. Editing is never blocked by a slow
  // server: input stays live, and stale answers are dropped by token.
  useEffect(() => {
    const address = destination.trim();
    if (!isFederatedAddress(address)) {
      federationRequest.current += 1;
      return;
    }
    if (
      lookup?.status === "resolved" &&
      lookup.address === address &&
      lookup.epoch === destinationEpoch &&
      isResolutionFresh(lookup.resolution)
    ) {
      return; // already resolved for exactly this input; keep confirmation
    }
    const epoch = destinationEpoch;
    const request = ++federationRequest.current;
    const timer = setTimeout(() => {
      resolveFederatedAddress(address).then(
        (resolved) => {
          if (federationRequest.current !== request) return;
          setLookup({
            status: "resolved",
            address,
            epoch,
            resolution: resolved,
            confirmed: false,
          });
        },
        (e: unknown) => {
          if (federationRequest.current !== request) return;
          setLookup({
            status: "error",
            address,
            epoch,
            message: friendlyErrorMessage(e),
          });
        }
      );
    }, FEDERATION_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // lookup is read only to avoid re-resolving the same input; depending
    // on it would retrigger the lookup after every state change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [destination]);

  /**
   * Paste guard for the destination field. Runs on both the `onPaste` event
   * (before the value lands in state) and on `onChange` (catches
   * autofill / drag-and-drop that do not fire paste).
   *
   * Contract:
   *  • Secret-shaped input is cleared immediately and never stored, logged,
   *    or echoed back — the warning does not contain the pasted value.
   *  • Muxed addresses are cleared with a specific "unsupported" message.
   *  • Internal whitespace (address split across lines) is cleared with a
   *    prompt to paste the full unbroken address.
   *  • Outer whitespace is silently trimmed so a valid address with trailing
   *    newline from a chat app just works.
   *  • Normal typing and autofill of valid addresses are unaffected.
   *
   * Returns `true` when the caller should allow the value through (possibly
   * normalised); returns `false` when the value was blocked and cleared.
   */
  const applyDestinationPasteGuard = (value: string): boolean => {
    // Run the classifier first — secret-key detection must happen before the
    // federation bypass so that `<secret>*anything` cannot slip through.
    const result = classifyDestinationInput(value);

    if (result.kind === "secret-key") {
      // Clear the field immediately — do not echo the value.
      setDestination("");
      setDestinationEpoch((epoch) => epoch + 1);
      setSelectedContact(null);
      setFieldErrors((errs) => ({ ...errs, destination: "" }));
      setDestinationPasteWarning(
        "That looks like a secret key — never share it. " +
          "If you pasted it anywhere public, move your funds to a new wallet immediately."
      );
      return false;
    }

    if (result.kind === "muxed") {
      setDestination("");
      setDestinationEpoch((epoch) => epoch + 1);
      setSelectedContact(null);
      setFieldErrors((errs) => ({ ...errs, destination: "" }));
      setDestinationPasteWarning(
        "Muxed (M…) addresses are not supported as destinations. " +
          "Ask the recipient for their base G… account address."
      );
      return false;
    }

    if (result.kind === "internal-whitespace") {
      setDestination("");
      setDestinationEpoch((epoch) => epoch + 1);
      setSelectedContact(null);
      setFieldErrors((errs) => ({ ...errs, destination: "" }));
      setDestinationPasteWarning(
        "The pasted address contains spaces or line breaks. " +
          "Copy the full unbroken address and paste it again."
      );
      return false;
    }

    // Federation addresses (`name*domain`) bypass the classifier — only once
    // we know the value is not secret-shaped. A bare `*` or a string that
    // starts or ends with `*` is not a valid fed address and falls through to
    // normal validation rather than bypassing.
    const isFed =
      value.includes("*") &&
      value.indexOf("*") > 0 &&
      value.indexOf("*") < value.length - 1;
    if (isFed) {
      setDestinationPasteWarning(null);
      return true;
    }

    // "ok": store the trimmed, normalised address so a space-padded paste
    // lands clean without a spurious validation error.
    if (result.kind === "ok") {
      setDestinationPasteWarning(null);
      return true;
    }

    // "invalid": let the value through; field-level validation will explain.
    setDestinationPasteWarning(null);
    return true;
  };

  const validateFields = (): boolean => {
    const errs = validateSendFields({
      federated,
      federation,
      destination,
      assetKey,
      balances,
      amount,
      spendable,
      federationMemo,
      memo,
    });
    setFieldErrors(errs);
    return Object.keys(errs).length === 0;
  };
  // Latest validator for the restore effect, without re-running it per render.
  const validateFieldsRef = useRef(validateFields);
  // eslint-disable-next-line react-hooks/refs -- synchronous mirror for the restore effect
  validateFieldsRef.current = validateFields;

  // On restore, automatically re-run validation and read-only account/asset
  // checks before enabling review.
  useEffect(() => {
    if (!needsRevalidation || status !== "ready" || !account) return;
    const seq = ++revalidationSeqRef.current;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mark revalidation in progress
    setRevalidating(true);
    setRevalidationReady(false);

    const fieldsOk = validateFieldsRef.current();
    const trimmed = destination.trim();
    const shouldCheckAccount = !isFederatedAddress(trimmed) && isValidAddress(trimmed);

    if (!shouldCheckAccount) {
      setRevalidating(false);
      setRevalidationReady(fieldsOk);
      setNeedsRevalidation(false);
      return;
    }

    void checkDestinationAccount(trimmed).then((check) => {
      if (revalidationSeqRef.current !== seq) return;
      if (check.status !== "exists") {
        setFieldErrors((prev) => ({ ...prev, destination: check.message }));
        setRevalidationReady(false);
      } else {
        setRevalidationReady(fieldsOk);
      }
      setRevalidating(false);
      setNeedsRevalidation(false);
    });
  }, [needsRevalidation, status, account, destination]);

  // Persist non-secret draft fields while editing.
  useEffect(() => {
    if (!publicKey || hydratedAccountRef.current !== publicKey) return;
    if (phase !== "editing") return;

    const { assetCode, assetIssuer } = parseAssetKey(assetKey);
    if (isEmptySendDraft({ destination, assetCode, amount, memoValue: memo })) {
      clearSendDraft();
      return;
    }

    const nextRevision = revisionRef.current + 1;
    revisionRef.current = nextRevision;
    const saved = saveSendDraft(
      {
        network: stellarConfig.name,
        account: publicKey,
        destination,
        assetCode,
        assetIssuer,
        amount,
        memoType: memo.length > 0 ? "text" : "none",
        memoValue: memo,
        tabId,
      },
      { revision: nextRevision }
    );
    if (!saved.ok && saved.reason === "secret-rejected") {
      setDraftNotice({
        tone: "warning",
        text: saved.message,
      });
    }
  }, [publicKey, phase, destination, assetKey, amount, memo, tabId]);

  /**
   * Re-resolve a confirmed federated destination and compare against what
   * the user confirmed. Returns false (with state and message already set)
   * when submission must block: lookup failed, or the answer changed.
   */
  const recheckFederation = async (): Promise<boolean> => {
    if (!federated || federation.status !== "resolved") return true;
    const confirmed = federation.resolution;
    const address = trimmedDestination;
    federationRequest.current += 1;
    let fresh: FederationResolution;
    try {
      fresh = await resolveFederatedAddress(confirmed.federatedAddress, {
        forceRefresh: true,
      });
    } catch (e) {
      setLookup({
        status: "error",
        address,
        epoch: destinationEpoch,
        message: friendlyErrorMessage(e),
      });
      setError(
        "The federation lookup could not be re-checked, so this payment is blocked until it succeeds."
      );
      dispatchPhase({ type: "VALIDATION_FAILED" });
      return false;
    }
    if (resolutionChanged(confirmed, fresh)) {
      setLookup({
        status: "resolved",
        address,
        epoch: destinationEpoch,
        resolution: fresh,
        confirmed: false,
      });
      setError(
        `The account for ${fresh.federatedAddress} changed since you confirmed it. Check the new account carefully and confirm again before sending.`
      );
      dispatchPhase({ type: "VALIDATION_FAILED" });
      return false;
    }
    setLookup({
      status: "resolved",
      address,
      epoch: destinationEpoch,
      resolution: fresh,
      confirmed: true,
    });
    return true;
  };

  const goToReview = async () => {
    setError(null);
    if (submissionBlocked) {
      setError(guidance.message);
      return;
    }
    if (!validateFields()) {
      setTimeout(() => errorSummaryRef.current?.focus(), 0);
      return;
    }
    // Freshness is enforced here, not just at typing time: re-resolve on
    // entering review and block if the answer moved since confirmation.
    if (revalidating || !revalidationReady) return;
    if (!(await recheckFederation())) return;
    const request = ++feeRequest.current;

    const resolvedDest = resolution ? resolution.accountId : destination.trim();
    const destCheck = await checkDestinationAccount(resolvedDest);
    if (destCheck.status !== "exists") {
      setFieldErrors((prev) => ({ ...prev, destination: destCheck.message }));
      return;
    }

    if (!dispatchPhase({ type: "ENTER_REVIEW", canEnterReview: true })) return;
    try {
      const { tiers, fresh, stale, freshness, error } = await getFeeTiers();
      // Drop stale responses so an old estimate can't overwrite a newer one.
      if (feeRequest.current !== request) return;
      if (error) {
        setFeeXlm(null);
        setError("Could not estimate the network fee. You can still continue.");
      } else {
        // Show the selected tier (standard) with freshness info.
        const standard = tiers.find((t) => t.label === "standard");
        setFeeXlm(standard ? standard.xlm : null);
        setFeeStroops(standard ? standard.stroops.toString() : null);
        setFeeFreshness({ fresh, stale, freshness });
      }
    } catch (e) {
      if (feeRequest.current !== request) return;
      console.error(friendlyErrorMessage(e));
      setFeeXlm(null);
      setError("Could not estimate the network fee. You can still continue.");
    }
  };

  const confirmSend = async () => {
    if (!account || !publicKey || submittingRef.current) return;
    if (submissionBlocked) {
      setError(guidance.message);
      return;
    }
    if (!account || !publicKey) return;
    if (hasPaymentWarning && !warningAcknowledged) return;
    if (!validateFields()) {
      dispatchPhase({ type: "VALIDATION_FAILED" });
      return;
    }
    // Cache expiry forces re-resolution rather than indefinite trust: if
    // the confirmed lookup aged out on the review screen, re-check it
    // (and block on any change) before anything is signed.
    if (
      federated &&
      federation.status === "resolved" &&
      !isResolutionFresh(federation.resolution) &&
      !(await recheckFederation())
    ) {
      return;
    }
    if (phaseRef.current === "failed") {
      if (!dispatchPhase({ type: "RETRY_REVIEW" })) return;
    }
    if (
      !dispatchPhase({ type: "START_SUBMIT", canSubmit: Boolean(account && publicKey) })
    ) {
      return;
    }
    submittingRef.current = true;
    setError(null);
    try {
      const asset = selected?.balance;
      if (!asset) throw new Error("Select an asset to send.");

      // Re-read the base fee: testnet fees move, and a stale fee is rejected
      // by the network after the user has already approved a different one.
      let baseFee: bigint | undefined;
      try {
        baseFee = await fetchBaseFee();
      } catch (e) {
        console.error(friendlyErrorMessage(e));
      }
      const liveFee = baseFee !== undefined ? estimateFeeXlm(1, baseFee) : null;
      if (liveFee && feeXlm && liveFee !== feeXlm) {
        setFeeXlm(liveFee);
        setError(
          `The network fee changed to ${liveFee} XLM. Review the new fee and confirm again.`
        );
        dispatchPhase({ type: "SUBMIT_FAILED" });
        return;
      }

      const tx = buildSendTransaction({
        source: publicKey,
        sequence: account.sequence,
        // Federated destinations pay the confirmed resolved account,
        // never the name*domain text itself.
        destination: paymentDestination,
        assetCode: asset.assetCode,
        assetIssuer: asset.assetIssuer,
        amount: amount.trim(),
        memo: effectiveMemo || undefined,
        spendable,
        baseFee: baseFee?.toString(),
      });
      const hash = await signAndSubmit(tx);
      const fingerprint = (
        resolution ? resolution.accountId : destination.trim()
      ).replace(/^(.{6}).*(.{6})$/, "$1…$2");
      setReceipt({
        destination: resolution ? resolution.accountId : destination.trim(),
        destinationFingerprint: fingerprint,
        assetCode: asset.assetCode,
        assetIssuer: asset.assetIssuer,
        amount: amount.trim(),
        memo: effectiveMemo || undefined,
        feeXlm: (feeXlm ?? liveFee) ? `${feeXlm ?? liveFee} XLM` : "unknown",
        network: stellarConfig.name,
        hash,
        timestamp: new Date().toISOString(),
      });
      // Record the public hash and payment intent so the tracker can follow it
      // across reloads; never stores XDR, keys, or session data.
      try {
        recordSubmittedTransaction({
          hash,
          network: stellarConfig.name,
          account: publicKey,
          destination: resolution ? resolution.accountId : destination.trim(),
          assetCode: asset.assetCode,
          assetIssuer: asset.assetIssuer,
          amountStroops: toStroops(amount.trim()).toString(),
        });
      } catch {
        // Tracking is best-effort and must never fail a submitted payment.
      }
      clearSendDraft();
      setDraftNotice(null);
      setTxHash(hash);
      dispatchPhase({ type: "SUBMIT_SUCCEEDED" });
      // Rate-limited balance refresh (never faster than 10s).
      const now = refreshThrottleNow();
      if (now - lastRefresh > MIN_REFRESH_INTERVAL_MS) {
        setLastRefresh(now);
        void refresh();
      }
    } catch (e) {
      console.error(friendlyErrorMessage(e));
      // A sequence conflict means the account changed under this form (another
      // tab or a payment that landed first). Re-read it so the retry works.
      if (e instanceof SequenceConflictError) void refresh();
      // Lifecycle mapping first: Horizon codes / known submission
      // messages become actionable copy with live reserve figures,
      // never raw codes or stale hard-coded reserve amounts.
      setError(
        describeLifecycleError(e, {
          context: "send",
          baseReserveXlm: reserve?.perEntryReserveXlm,
          minimumBalanceXlm: reserve?.totalReserved,
          estimatedReserve: reserve?.estimated,
          networkName: stellarConfig.name,
        }) ?? friendlyError(e)
      );
      setError(friendlyError(e));
      dispatchPhase({ type: "SUBMIT_FAILED" });
    } finally {
      submittingRef.current = false;
    }
  };

  const reset = () => {
    clearSendDraft();
    setDestination("");
    setSelectedContact(null);
    setDestinationPasteWarning(null);
    federationRequest.current += 1;
    setLookup(null);
    setManualAmount("");
    setSelectedPercentage(null);
    setMemo("");
    setAssetKey("native");
    setFieldErrors({});
    setMissingAssetLabel(null);
    setNeedsRevalidation(false);
    setRevalidationReady(true);
    setDraftNotice(null);
    setTxHash(null);
    setReceipt(null);
    setCopiedReceipt(false);
    setReceiptCopyFallback(null);
    setError(null);
    setScannerOpen(false);
    setScannerMessage(null);
    dispatchPhase({ type: "RESET" });
  };

  const discardDraft = () => { reset(); };

  if (phase === "confirmed" && txHash) {
    const r = receipt;
    const copyReceipt = async () => {
      const text = buildPaymentReceiptText(
        r,
        txHash,
        explorerTxUrl(txHash),
        stellarConfig.name
      );
      const result = await copyText(text, {
        autoClearMs: DEFAULT_CLIPBOARD_AUTO_CLEAR_MS,
      });
      if (result.status === "copied") {
        setCopiedReceipt(true);
        setReceiptCopyFallback(null);
        setTimeout(() => setCopiedReceipt(false), 2000);
      } else {
        setReceiptCopyFallback(text);
      }
    };
    return (
      <Card className="mx-auto max-w-md">
        <CardTitle>Payment sent</CardTitle>
        <p className="text-sm text-success dark:text-success-dark">The network accepted your transaction.</p>
        <dl className="mt-3 space-y-2 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-dim">Network</dt>
            <dd className="text-ink">{r?.network ?? stellarConfig.name}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-dim">To</dt>
            <dd className="break-all text-right font-mono text-xs text-ink">
              {r?.destination ?? ""}
            </dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-dim">Destination fingerprint</dt>
            <dd className="text-ink">{r?.destinationFingerprint ?? ""}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-dim">Asset</dt>
            <dd className="break-all text-right text-ink">
              {r?.assetCode === "native" ? "XLM" : r?.assetCode}
              {r?.assetIssuer ? ` (${r.assetIssuer})` : ""}
            </dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-dim">Amount</dt>
            <dd className="font-medium text-ink">{r?.amount ?? ""}</dd>
          </div>
          {r?.memo && (
            <div className="flex justify-between gap-4">
              <dt className="text-dim">Memo</dt>
              <dd className="break-all text-right text-ink">{r.memo}</dd>
            </div>
          )}
          <div className="flex justify-between gap-4">
            <dt className="text-dim">Fee quoted</dt>
            <dd className="text-ink">{r?.feeXlm ?? "unknown"}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-dim">Hash</dt>
            <dd className="break-all font-mono text-xs text-ink">{txHash}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-dim">Time</dt>
            <dd className="text-ink">
              {r?.timestamp ? new Date(r.timestamp).toLocaleString() : ""}
            </dd>
          </div>
        </dl>
        <p className="mt-3 break-all font-mono text-xs text-dim">{txHash}</p>
        <div className="text-left">
          <TxStatusPanel hash={txHash} />
        </div>
        <div className="mt-4 flex justify-center gap-3">
          <ExternalLink
            href={explorerTxUrl(txHash)}
            className="text-sm font-medium text-blush-500 hover:text-blush-600"
          >
            View in explorer →
          </ExternalLink>
        </div>
        <div className="mt-4 flex justify-center gap-3">
          <Button variant="secondary" onClick={() => void copyReceipt()}>
            {copiedReceipt ? "Copied!" : "Copy receipt"}
          </Button>
          <Button variant="secondary" onClick={reset}>
            Send another
          </Button>
        </div>
        {receiptCopyFallback && (
          <div className="mt-3 space-y-2" role="alert">
            <p className="text-sm text-danger">
              Clipboard access failed. Select and copy the receipt text below.
            </p>
            <textarea
              aria-label="Payment receipt text to copy manually"
              readOnly
              value={receiptCopyFallback}
              className="w-full rounded-lg border border-blush-200 bg-white p-2 text-xs text-ink"
              rows={8}
              onFocus={(event) => event.currentTarget.select()}
            />
          </div>
        )}
        <p className="mt-3 text-xs text-dim">
          Finality is determined by the explorer and your history, not by this card. No
          receipt data is stored or added to the URL.
        </p>
      </Card>
    );
  }

  if (phase === "reviewing" || phase === "submitting" || phase === "failed") {
    return (
      <Card className="mx-auto max-w-md">
        <CardTitle>Review payment on {stellarConfig.name}</CardTitle>
        <dl className="space-y-2 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-dim dark:text-dim-dark">To</dt>
            <dd className="min-w-0 max-w-[70%] text-right">
              {resolution ? (
                <>
                  <span className="font-sans text-sm">{resolution.federatedAddress}</span>
                  <br />
                  <AddressFingerprint
                    address={resolution.accountId}
                    className="text-right"
                  />
                  <br />
                  <span className="font-sans text-dim dark:text-dim-dark">
                    resolved via {resolution.domain}
                  </span>
                </>
              ) : selectedContact && selectedContact.address === destination.trim() ? (
                <>
                  <span className="font-sans text-sm">{selectedContact.nickname}</span>
                  <br />
                  <AddressFingerprint
                    address={destination.trim()}
                    className="text-right"
                  />
                </>
              ) : (
                <AddressFingerprint address={destination.trim()} className="text-right" />
              )}
            </dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-dim dark:text-dim-dark">Asset</dt>
            <dd className="text-ink dark:text-ink-dark">{selected?.label ?? assetKey}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-dim dark:text-dim-dark">Amount</dt>
            <dd className="font-medium text-ink dark:text-ink-dark">{amount.trim()}</dd>
          </div>
          {effectiveMemo && (
            <div className="flex justify-between gap-4">
              <dt className="text-dim dark:text-dim-dark">Memo</dt>
              <dd className="text-right text-ink dark:text-ink-dark">
                {effectiveMemo}
                {federationMemo && resolution && (
                  <span className="block text-xs text-dim dark:text-dim-dark">
                    required by {resolution.domain} — locked
                  </span>
                )}
              </dd>
            </div>
          )}
          <div className="flex justify-between">
            <dt className="text-dim dark:text-dim-dark">Estimated network fee</dt>
            <dd className="text-ink dark:text-ink-dark">
              {feeXlm
                ? `${feeXlm} XLM (${feeFreshness?.stale ? "stale" : "live"})`
                : "unknown"}
              {feeXlm && feeStroops && (
                <span className="block text-xs text-dim dark:text-dim-dark">{feeStroops} stroops</span>
              )}
              {feeFreshness && (
                <span className="block text-xs text-dim dark:text-dim-dark">
                  {feeFreshness.freshness}
                  {feeFreshness.stale ? " (stale data, showing fallback)" : ""}
                </span>
              )}
            </dd>
          </div>
        </dl>
        {guidance.message && (
          <p
            role="status"
            aria-live="polite"
            className={`mt-3 text-sm ${submissionBlocked ? "text-danger" : "text-dim"}`}
          >
            {guidance.message}
          </p>
        )}
        {error && <p role="alert" className="mt-3 text-sm text-danger dark:text-danger-dark">{error}</p>}
        {isSelfSend && (
          <p className="mt-4 rounded-xl border border-blush-200 bg-blush-50 p-3 text-sm text-ink" role="alert">
            This payment is going to your own wallet address. Check the destination
            carefully; self-sends cannot be reversed.
          </p>
        )}
        {likelyDuplicate && (
          <p className="mt-3 rounded-xl border border-blush-200 bg-blush-50 p-3 text-sm text-ink" role="alert">
            A matching successful payment was found at{" "}
            {new Date(likelyDuplicate.createdAt).toLocaleString()}.{" "}
            <ExternalLink
              href={explorerTxUrl(likelyDuplicate.hash)}
              className="font-medium text-blush-700 underline"
            >
              Review the prior transaction
            </ExternalLink>
            .
          </p>
        )}
        {!historyIsFresh && (
          <p className="mt-3 text-sm text-dim" role="status">
            Recent payment history is unavailable or stale, so duplicate payments could
            not be checked.
          </p>
        )}
        {hasPaymentWarning && (
          <label className="mt-3 flex items-start gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={warningAcknowledged}
              onChange={(event) =>
                setAcknowledgedWarningKey(event.target.checked ? warningKey : null)
              }
              className="mt-0.5 accent-blush-500"
            />
            I understand this may be a self-send or duplicate and want to continue.
          </label>
        )}
        <div className="mt-5 flex gap-3">
          <Button
            variant="secondary"
            onClick={() => dispatchPhase({ type: "BACK_TO_EDIT" })}
            disabled={phase === "submitting"}
          >
            Back
          </Button>
          <Button
            onClick={() => void confirmSend()}
            disabled={phase === "submitting" || submissionBlocked || (hasPaymentWarning && !warningAcknowledged)}
          >
            {phase === "submitting"
              ? "Signing and submitting…"
              : `Confirm and send on ${stellarConfig.name}`}
          </Button>
        </div>
        <p className="mt-3 text-xs text-dim dark:text-dim-dark">
          Nyx signs with the key stored in this browser only after you confirm here. If
          the recipient has no trustline for this asset, the network will reject the
          payment and Nyx will explain why.
        </p>
      </Card>
    );
  }

  const hasAnyInput = !isEmptySendDraft({
    destination,
    assetCode: parseAssetKey(assetKey).assetCode,
    amount,
    memoValue: memo,
  });

  return (
    <Card>
      <CardTitle>Send on {stellarConfig.name}</CardTitle>
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void goToReview();
        }}
      >
        <FormErrorSummary
          ref={errorSummaryRef}
          errors={Object.entries(fieldErrors)
            .filter(([, message]) => Boolean(message))
            .map(([field, message]) => ({ fieldId: `send-${field}`, message }))}
        />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        {hasAnyInput && (
          <Button variant="ghost" onClick={discardDraft}>
            Discard draft
          </Button>
        )}
      </div>

      {draftNotice && (
        <div
          role="status"
          aria-live="polite"
          className={`mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-sm ${
            draftNotice.tone === "restored"
              ? "border-blush-300 bg-blush-100 text-ink"
              : draftNotice.tone === "warning"
                ? "border-danger/30 bg-danger/5 text-danger"
                : "border-blush-200 bg-blush-50 text-dim"
          }`}
        >
          <span>{draftNotice.text}</span>
          <button
            type="button"
            onClick={() => setDraftNotice(null)}
            className="text-xs font-medium text-blush-600 hover:text-blush-700"
          >
            Dismiss
          </button>
        </div>
      )}

        <Input
          id="send-destination"
          label="Destination address"
          required
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="G… or name*domain"
          value={destination}
          list="nyx-contact-addresses"
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text");
            if (!applyDestinationPasteGuard(pasted)) {
              e.preventDefault();
            }
          }}
          onChange={(e) => {
            const value = e.target.value;
            // Guard runs on every change to also catch autofill / drag-drop.
            // If blocked the guard already called setDestination("") itself,
            // so we return without updating state again.
            if (!applyDestinationPasteGuard(value)) return;
            // Use the classifier's trimmed address when available so a
            // space-padded paste lands clean without a spurious error.
            const classified = classifyDestinationInput(value);
            const normalised = classified.kind === "ok" ? classified.address : value;
            setDestination(normalised);
            setDestinationEpoch((epoch) => epoch + 1);
            setFieldErrors((errs) => ({ ...errs, destination: "" }));
            setNeedsRevalidation(false);
            setRevalidationReady(true);
            if (selectedContact && normalised.trim() !== selectedContact.address) {
              setSelectedContact(null);
            }
          }}
          error={fieldErrors.destination}
          hint="A G… account address, a federated name*domain address, or a saved contact."
        />
        <datalist id="nyx-contact-addresses">
          {contacts.map((c) => (
            <option key={c.id} value={c.address} label={c.nickname} />
          ))}
        </datalist>
        <div className="flex flex-wrap items-center gap-2">
          {contacts.length > 0 && (
            <>
            <label htmlFor="send-saved-contact" className="sr-only">Saved contacts</label>
            <select
              id="send-saved-contact"
              aria-label="Saved contacts"
              value={selectedContact?.id ?? ""}
              onChange={(e) => {
                const contact = contacts.find((c) => c.id === e.target.value);
                if (contact) pickContact(contact);
              }}
              className="rounded-xl border border-blush-200 bg-white px-3 py-2 text-sm text-ink outline-none focus:ring-2 focus:ring-blush-400"
            >
              <option value="">Pick a saved contact</option>
              {contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nickname}
                </option>
              ))}
            </select>
            </>
          )}
          <Button type="button" variant="secondary" onClick={() => setShowAddressBook((open) => !open)}>
            {showAddressBook ? "Close address book" : "Address book"}
          </Button>
          {scannerSupported === true && (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setScannerMessage(null);
                setScannerOpen(true);
              }}
              aria-label="Scan QR code for destination address"
            >
              Scan QR
            </Button>
          )}
          {selectedContact && selectedContact.address === destination.trim() && (
            <span className="text-sm text-dim dark:text-dim-dark">
              Saved as {selectedContact.nickname}. Check the full address above.
            </span>
          )}
        </div>
        {scannerSupported === true && scannerMessage && (
          <p role="alert" className="text-xs text-danger dark:text-danger-dark">
            {scannerMessage}
          </p>
        )}
        {scannerSupported === false && (
          <p className="text-xs text-dim dark:text-dim-dark" role="status">
            QR camera scan is not supported in this browser — paste the destination
            address above.
          </p>
        )}
        {showAddressBook && (
          <AddressBook onSelect={pickContact} onChanged={reloadContacts} />
        )}
        {destinationPasteWarning && (
          <p className="text-sm text-danger" role="alert">
            {destinationPasteWarning}
          </p>
        )}
        {!federated && isValidAddress(destination.trim()) && (
          <p
            className="rounded-xl border border-blush-200 bg-blush-50 px-3 py-2 text-xs text-dim dark:border-blush-800 dark:bg-blush-900 dark:text-dim-dark"
            role="status"
          >
            Destination fingerprint{" "}
            <span className="font-mono font-semibold text-ink dark:text-ink-dark">
              {addressFingerprint(destination.trim())}
            </span>
            . If you pasted this address, verify the fingerprint matches the
            recipient&apos;s before sending — especially for large sends.
            Clipboard-swapping malware changes the middle, so check the first
            and last characters against a trusted source. This is a warning,
            not a blocker.
          </p>
        )}
        {federation.status === "resolving" && (
          <p className="text-sm text-dim dark:text-dim-dark" role="status">
            Looking up {federation.address}…
          </p>
        )}
        {federation.status === "error" && (
          <p className="text-sm text-danger dark:text-danger-dark" role="alert">
            {federation.message}
          </p>
        )}
        {federation.status === "resolved" && (
          <div className="rounded-xl border border-blush-200 bg-blush-50 dark:border-blush-800 dark:bg-blush-900 px-3 py-3">
            <p className="text-sm font-medium text-ink dark:text-ink-dark">
              {federation.resolution.federatedAddress} resolves to:
            </p>
            <AddressFingerprint
              address={federation.resolution.accountId}
              className="mt-1"
            />
            <p className="mt-1 text-xs text-dim dark:text-dim-dark">
              Fingerprint{" "}
              <span className="font-mono font-semibold text-ink dark:text-ink-dark">
                {addressFingerprint(federation.resolution.accountId)}
              </span>{" "}
              — verify it matches the account you mean to pay.
            </p>
            <dl className="mt-2 space-y-1 text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-dim dark:text-dim-dark">Domain</dt>
                <dd className="font-medium text-ink dark:text-ink-dark">{federation.resolution.domain}</dd>
              </div>
              {federation.resolution.memo && (
                <div className="flex justify-between gap-4">
                  <dt className="text-dim dark:text-dim-dark">Required memo</dt>
                  <dd className="text-ink dark:text-ink-dark">{federation.resolution.memo}</dd>
                </div>
              )}
            </dl>
            <p className="mt-2 text-xs text-dim dark:text-dim-dark">
              Whoever controls {federation.resolution.domain} controls where this name
              points. Check the domain spelling and the full account id against who you
              mean to pay — a lookalike domain resolves to someone else&apos;s account.
            </p>
            <label htmlFor="send-federation-confirmed" className="mt-3 flex items-start gap-2 text-sm text-ink dark:text-ink-dark">
              <input
                id="send-federation-confirmed"
                type="checkbox"
                checked={federation.confirmed}
                onChange={(e) =>
                  setLookup({
                    status: "resolved",
                    address: trimmedDestination,
                    epoch: destinationEpoch,
                    resolution: federation.resolution,
                    confirmed: e.target.checked,
                  })
                }
                className="mt-0.5 accent-blush-500"
              />
              I checked — this is the right account for{" "}
              {federation.resolution.federatedAddress}.
            </label>
          </div>
        )}
        <div className="flex flex-col gap-1">
          <label htmlFor="send-asset" className="text-sm font-medium text-ink dark:text-ink-dark">
            Asset
          </label>
          <select
            id="send-asset"
            value={assetKey}
            onChange={(e) => {
              setAssetKey(e.target.value);
              setFieldErrors((errs) => ({ ...errs, asset: "" }));
              setNeedsRevalidation(false);
              setRevalidationReady(true);
            }}
            className="rounded-xl border border-blush-200 bg-white px-3 py-2 text-sm text-ink outline-none focus:ring-2 focus:ring-blush-400"
          >
            {assetOptions.length === 0 && <option value="native">XLM (lumens)</option>}
            {missingAssetLabel && (
              <option value={assetKey}>{missingAssetLabel} — missing trustline</option>
            )}
            {assetOptions.map((o) => (
              <option key={o.key} value={o.key}>
                {o.label} ({o.balance.total})
              </option>
            ))}
          </select>
          {fieldErrors.asset && (
            <p role="alert" className="text-xs text-danger">
              {fieldErrors.asset}
            </p>
          )}
        </div>
        <Input
          id="send-amount"
          label="Amount"
          required
          autoComplete="off"
          placeholder="0.0000000"
          inputMode="decimal"
          value={amount}
          onChange={(e) => {
            setSelectedPercentage(null);
            setManualAmount(e.target.value);
            setAmount(e.target.value);
            setFieldErrors((errs) => ({ ...errs, amount: "" }));
            setNeedsRevalidation(false);
            setRevalidationReady(true);
          }}
          error={fieldErrors.amount}
          hint={`Positive amount, at most 7 decimal places. Available to send: ${spendable} of ${selected?.balance.total ?? "0"} total${selected?.balance.assetCode === "native" && reserve ? ` (${reserve.totalReserved} XLM minimum balance${reserve.estimated ? ", estimated" : ""} plus offer commitments are not sendable)` : selected?.balance.sellingLiabilities && selected.balance.sellingLiabilities !== "0" ? ` (${selected.balance.sellingLiabilities} committed to open offers)` : ""}`}
        />
        {!federationMemo && (
          <div className="space-y-2">
            <label htmlFor="memo-template" className="text-sm font-medium text-ink dark:text-ink-dark">
              Saved memo templates · local only
            </label>
            <div className="flex gap-2">
              <select
                id="memo-template"
                className="min-w-0 flex-1 rounded-xl border border-blush-200 bg-white px-3 py-2 text-sm"
                value={selectedTemplate}
                onChange={(e) => {
                  const name = e.target.value;
                  setSelectedTemplate(name);
                  const template = memoTemplates.find((t) => t.name === name);
                  if (!template) return;
                  try {
                    setMemo(applyMemoTemplate(template));
                    setTemplateError(null);
                  } catch (err) {
                    setTemplateError(friendlyErrorMessage(err));
                  }
                }}
              >
                <option value="">Choose a template</option>
                {memoTemplates.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                variant="ghost"
                disabled={!selectedTemplate}
                onClick={() => {
                  try {
                    setMemoTemplates(deleteMemoTemplate(selectedTemplate));
                    setSelectedTemplate("");
                    setTemplateError(null);
                  } catch (err) {
                    setTemplateError(friendlyErrorMessage(err));
                  }
                }}
              >
                Delete
              </Button>
            </div>
            <div className="flex gap-2">
              <label htmlFor="send-template-name" className="sr-only">Template name</label>
              <input
                id="send-template-name"
                aria-label="Template name"
                value={templateName}
                onChange={(e) => setTemplateName(e.target.value)}
                placeholder="Template name"
                className="min-w-0 flex-1 rounded-xl border border-blush-200 px-3 py-2 text-sm"
              />
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  try {
                    setMemoTemplates(saveMemoTemplate(templateName, memo));
                    setTemplateName("");
                    setTemplateError(null);
                  } catch (err) {
                    setTemplateError(friendlyErrorMessage(err));
                  }
                }}
              >
                Save
              </Button>
            </div>
            {templateError && (
              <p role="alert" className="text-xs text-danger dark:text-danger-dark">
                {templateError}
              </p>
            )}
          </div>
        )}
        <div>
          <div
            role="group"
            aria-label="Percentage amount shortcuts"
            className="flex flex-wrap gap-2"
          >
            {percentageShortcuts.map((shortcut) => (
              <Button
                key={shortcut.basisPoints}
                type="button"
                variant={
                  selectedPercentage === shortcut.basisPoints ? "primary" : "secondary"
                }
                disabled={shortcut.calculatedAmount === null}
                aria-pressed={selectedPercentage === shortcut.basisPoints}
                aria-label={
                  shortcut.calculatedAmount === null
                    ? `${shortcut.label} rounds down to zero stroops`
                    : `${shortcut.label} of ${spendable} is ${shortcut.calculatedAmount}`
                }
                onClick={() => setSelectedPercentage(shortcut.basisPoints)}
              >
                {shortcut.label}
              </Button>
            ))}
            <Button
              type="button"
              variant="secondary"
              disabled={maxAmount === null || maxAmount === "0"}
              aria-label={
                maxAmount === null
                  ? "Max amount unavailable until reserve data loads"
                  : `Max sendable amount after fee is ${maxAmount}`
              }
              onClick={() => {
                if (maxAmount) {
                  setSelectedPercentage(null);
                  setManualAmount(maxAmount);
                }
              }}
            >
              Max
            </Button>
          </div>
          {isNativeAsset && !reserve ? (
            <p className="mt-1 text-xs text-dim dark:text-dim-dark">
              XLM reserve data is needed to calculate its spendable balance.
            </p>
          ) : (
            percentageShortcuts.some(
              (shortcut) => shortcut.calculatedAmount === null
            ) && (
              <p className="mt-1 text-xs text-dim dark:text-dim-dark">
                A disabled percentage would round down to less than one stroop.
              </p>
            )
          )}
        </div>
        <div>
          <Input
            id="send-memo"
            label={federationMemo ? "Memo (required by federation)" : "Memo (optional)"}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Up to 28 bytes"
            value={effectiveMemo}
            onChange={(e) => {
              setMemo(e.target.value);
              setFieldErrors((errs) => ({ ...errs, memo: "" }));
              setNeedsRevalidation(false);
              setRevalidationReady(true);
            }}
            error={fieldErrors.memo}
            disabled={Boolean(federationMemo)}
            aria-describedby="send-memo-counter"
            hint={
              federationMemo && resolution
                ? `Set by ${resolution.domain} and locked while this destination stands — sending without it could lose the funds.`
                : "Optional. At most 28 bytes; it is public on the ledger."
            }
          />
          {/* Live byte counter (#157). Always rendered (neutral 0/28 when
              empty) with a reserved line height and tabular, fixed-width
              count, so typing never shifts the layout. Associated via
              aria-describedby above; deliberately no live region, so it
              does not announce every keystroke. The n/28 text itself —
              plus "over the limit" past 28 — carries the state, never
              colour alone. */}
          <p
            id="send-memo-counter"
            className={`mt-1 min-h-4 text-right text-xs tabular-nums ${
              memoOverLimit
                ? "font-semibold text-danger dark:text-danger-dark"
                : memoNearLimit
                  ? "font-semibold text-ink dark:text-ink-dark"
                  : "text-dim dark:text-dim-dark"
            }`}
          >
            <span className="inline-block min-w-[2ch] text-right">{memoBytes}</span>
            {`/${MAX_MEMO_BYTES} bytes`}
            {memoOverLimit ? " — over the limit" : ""}
          </p>
        </div>
        {guidance.message && (
          <p
            role="status"
            aria-live="polite"
            className={`text-sm ${submissionBlocked ? "text-danger" : "text-dim"}`}
          >
            {guidance.message}
          </p>
        )}
        {error && phase === "editing" && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            disabled={
              status === "loading" || !account || revalidating || !revalidationReady
            }
          >
            {revalidating ? "Checking draft…" : "Review payment"}
          </Button>
          {!revalidating && !revalidationReady && status === "ready" && (
            <Button variant="secondary" onClick={() => setNeedsRevalidation(true)}>
              Re-check draft
            </Button>
          )}
        </div>
      </form>
      {scannerOpen && (
        <QrScannerModal
          onDetected={(address) => {
            setDestination(address);
            setDestinationEpoch((epoch) => epoch + 1);
            if (selectedContact && address !== selectedContact.address) {
              setSelectedContact(null);
            }
            setFieldErrors((prev) => {
              if (!prev.destination) return prev;
              const next = { ...prev };
              delete next.destination;
              return next;
            });
            setScannerMessage(null);
            setScannerOpen(false);
          }}
          onClose={() => setScannerOpen(false)}
          onCameraError={(message) => setScannerMessage(message)}
        />
      )}
    </Card>
  );
}
