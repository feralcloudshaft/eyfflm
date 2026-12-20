"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Card, CardTitle } from "./ui/Card";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";
import { Input } from "./ui/Input";
import { ExternalLink } from "./ui/ExternalLink";
import { HistoryDetail, formatOperationTypeLabel } from "./HistoryDetail";
import { useWallet } from "./WalletProvider";
import { explorerTxUrl, stellarConfig } from "../lib/stellar/config";
import {
  appendHistoryPage,
  fetchAccountHistoryPage,
  reconcileHistoryRefresh,
  type HistoryOperationEntry,
} from "../lib/stellar/history";
import type { HistoryEntry } from "../lib/stellar/payments";
import {
  browserHistoryNotesStore,
  HistoryNoteError,
  MAX_NOTE_LENGTH,
  MAX_TAGS,
  type HistoryNote,
} from "../lib/history-notes";
import { useConnectivity } from "./ConnectivityProvider";
import { friendlyErrorMessage } from "../lib/errors";
import {
  mergeTrackedIntoHistory,
  retireReconciledTransactions,
} from "../lib/stellar/tx-tracker";
import { useTxTracker } from "./useTxTracker";
import { formatHistoryReceipt } from "../lib/history/receipt";
import { copyText, DEFAULT_CLIPBOARD_AUTO_CLEAR_MS } from "../lib/clipboard";
import {
  formatAbsoluteHistoryTime,
  formatRelativeHistoryTime,
  groupHistoryEntries,
} from "../lib/history/grouping";
import {
  DEFAULT_HISTORY_FILTER,
  filterHistoryEntries,
  getAvailableHistoryAssets,
  hasActiveHistoryFilters,
  type HistoryFilter,
  type HistoryFilterDirection,
  type HistoryFilterType,
} from "../lib/history/filter";
import {
  buildHistoryExportFilename,
  formatHistoryCsv,
  formatHistoryJson,
} from "../lib/history/export";
import { deriveAccountLifecycle, describeLifecycleError } from "../lib/stellar/lifecycle";
import {
  anchorsForNetwork,
  loadPendingRecords,
  updatePendingStatus,
  type AnchorConfig,
  type AnchorStorage,
  type PendingAnchorRecord,
} from "../lib/anchors/sep24";
import {
  AnchorStatusPoller,
  type AnchorStatusPollerDeps,
  type TrackedAnchorStatus,
} from "../lib/anchors/status";
import {
  buildAnchorHistoryEntries,
  confirmAnchorTransactionOnHorizon,
  mergeHistoryRows,
  type AnchorHistoryEntry,
} from "../lib/anchors/history";
import {
  formatAssetLabel,
  formatStroops,
  summariseHistory,
  type HistorySummary,
} from "../lib/history/summary";

type FormError = { field: "note" | "tags" | "form"; message: string } | null;

function toFormError(e: unknown): FormError {
  if (!(e instanceof HistoryNoteError)) {
    return {
      field: "form",
      message: e instanceof Error ? e.message : "Your note could not be saved.",
    };
  }
  if (e.code === "note-too-long") return { field: "note", message: e.message };
  if (e.code === "too-many-tags" || e.code === "tag-too-long") {
    return { field: "tags", message: e.message };
  }
  return { field: "form", message: e.message };
}
import { TxStatusList } from "./TxStatusPanel";
import { trackedHistoryBadge } from "../lib/stellar/tx-tracker";
function downloadTextFile(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
import { publishRecentHistory } from "../lib/stellar/recent-history";

function formatRowHeadline(entry: HistoryOperationEntry): string {
  const asset = entry.assetCode === "native" ? "XLM" : entry.assetCode;
  if (entry.operationType === "change_trust") {
    const removed = entry.trustlineLimit === "0" || entry.trustlineLimit === "0.0000000";
    return removed ? `Removed ${asset} trustline` : `Trustline ${asset}`;
  }
  if (entry.operationType === "account_merge") {
    return "Account merge";
  }
  if (
    entry.operationType &&
    entry.operationType !== "payment" &&
    entry.operationType !== "create_account" &&
    entry.operationType !== "path_payment_strict_receive" &&
    entry.operationType !== "path_payment_strict_send"
  ) {
    return formatOperationTypeLabel(entry.operationType);
  }
  const sign =
    entry.direction === "received" ? "+" : entry.direction === "sent" ? "−" : "";
  return `${sign}${entry.amount} ${asset}`;
}

function formatRowSubline(entry: HistoryOperationEntry): string {
  const parts: string[] = [];
  if (entry.isFeePayerOnly) {
    parts.push("Fee payer / indirect");
  } else if (entry.operationType === "change_trust") {
    if (entry.assetIssuer) {
      parts.push(
        `issuer ${entry.assetIssuer.slice(0, 6)}…${entry.assetIssuer.slice(-4)}`
      );
    }
  } else if (entry.counterparty) {
    const prefix =
      entry.direction === "self"
        ? "self"
        : entry.direction === "received"
          ? "from"
          : entry.direction === "sent"
            ? "to"
            : "with";
    parts.push(
      `${prefix} ${entry.counterparty.slice(0, 6)}…${entry.counterparty.slice(-4)}`
    );
  }
  if (entry.memo) {
    parts.push(entry.memo);
  }
  return parts.join(" · ");
}

function toReceiptEntry(entry: HistoryOperationEntry): HistoryEntry {
  return {
    id: entry.id,
    hash: entry.hash,
    direction: entry.direction === "received" ? "received" : "sent",
    assetCode: entry.assetCode,
    assetIssuer: entry.assetIssuer,
    amount: entry.amount,
    counterparty: entry.counterparty,
    createdAt: entry.createdAt,
    memo: entry.memo,
    successful: entry.successful,
    resultCode: entry.resultCode,
    feeCharged: entry.feeCharged,
  };
}

/** Injected anchor wiring for tests; production defaults are the browser's. */
export interface HistoryListAnchorDeps {
  anchors?: readonly AnchorConfig[];
  storage?: AnchorStorage | null;
  pollerDeps?: AnchorStatusPollerDeps;
  confirmHash?: (hash: string) => Promise<boolean>;
}

/**
 * One anchor-reported row (statusSource: "anchor"). Visually and
 * textually distinct from Horizon rows: an "Anchor" badge, the status
 * labelled anchor-reported, and an explorer link only when Horizon has
 * confirmed the claimed hash (`entry.explorerHash`). Anchor status
 * alone never renders as on-chain complete.
 */
function AnchorHistoryRowView({ entry }: { entry: AnchorHistoryEntry }) {
  const statusTone =
    entry.status.tone === "success" && !entry.completeOnChain
      ? "neutral"
      : entry.status.tone === "pending"
        ? "blush"
        : entry.status.tone;
  return (
    <li className="py-3" data-status-source="anchor">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="break-words text-sm font-medium text-ink dark:text-ink-dark">
              {entry.headline}
            </p>
            <Badge tone="blush">Anchor</Badge>
            <Badge tone={statusTone}>{entry.status.label}</Badge>
            {entry.completeOnChain && <Badge tone="success">On-chain confirmed</Badge>}
          </div>
          <p className="mt-0.5 break-words text-xs text-dim dark:text-dim-dark">
            {entry.subline}
          </p>
          {entry.status.status === null && (
            <p className="mt-0.5 break-words text-xs text-dim dark:text-dim-dark">
              {entry.status.description}
            </p>
          )}
          <p className="mt-0.5 break-words text-xs text-dim dark:text-dim-dark">
            {entry.confirmationNote}
          </p>
          {entry.statusRegressed && (
            <p className="mt-0.5 break-words text-xs text-dim dark:text-dim-dark">
              The anchor&apos;s status moved backwards
              {entry.previousRawStatus ? ` from ${entry.previousRawStatus}` : ""}; it may
              be catching up. Showing its latest report.
            </p>
          )}
          {entry.lastError && !entry.status.terminal && (
            <p className="mt-0.5 break-words text-xs text-danger dark:text-danger-dark">
              Could not refresh anchor status ({entry.lastError}) Showing the last known
              status; Nyx will retry automatically.
            </p>
          )}
          <p className="mt-0.5 break-all font-mono text-xs text-dim dark:text-dim-dark">
            Anchor transaction {entry.transactionId}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <time
            dateTime={entry.createdAt}
            tabIndex={0}
            title={formatAbsoluteHistoryTime(entry.createdAt)}
            aria-label={formatAbsoluteHistoryTime(entry.createdAt)}
            className="text-xs text-dim dark:text-dim-dark"
          >
            {formatRelativeHistoryTime(entry.createdAt)}
          </time>
          {entry.explorerHash && (
            <ExternalLink
              href={explorerTxUrl(entry.explorerHash)}
              className="text-xs font-medium text-blush-700 underline underline-offset-2 hover:text-blush-600"
            >
              Explorer
            </ExternalLink>
          )}
        </div>
      </div>
    </li>
  );
}

export function HistoryList({
  previouslyFunded: previouslyFundedProp,
  refreshSignal,
  anchorHistory,
}: {
  /** Dashboard-coordinated "was funded this view" (merged detection). */
  previouslyFunded?: boolean;
  /** Optional counter incremented by the dashboard when a refresh is requested. */
  refreshSignal?: number;
  /** Anchor polling/history wiring; defaults to the allowlisted anchors. */
  anchorHistory?: HistoryListAnchorDeps;
} = {}) {
  const {
    publicKey,
    walletStatus,
    status,
    friendlyError,
    notFunded,
    balances,
    reserve,
    refresh,
    liveEvents,
  } = useWallet();
  // Defensive: older test doubles may omit liveEvents.
  const liveEventCount = liveEvents?.length ?? 0;
  const { snapshot, checkNow } = useConnectivity();
  const connectivityBlocked =
    snapshot.state === "offline" ||
    (snapshot.state === "degraded" && snapshot.reason !== "slow");
  // Merged-while-viewing detection for this view (see lifecycle.ts).
  const [wasFunded, setWasFunded] = useState(false);
  const [entries, setEntries] = useState<HistoryOperationEntry[]>([]);
  const { entries: tracked, refresh: refreshTracked } = useTxTracker();
  const [entriesAccount, setEntriesAccount] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [loadingInitial, setLoadingInitial] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [initialError, setInitialError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [failedCursor, setFailedCursor] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<string[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [fallback, setFallback] = useState<{ id: string; text: string } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const network = stellarConfig.name;
  const store = useMemo(() => browserHistoryNotesStore(), []);
  const [notes, setNotes] = useState<Record<string, HistoryNote>>({});
  const [hasAnyNotes, setHasAnyNotes] = useState(false);
  const [notesUnreadable, setNotesUnreadable] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [editing, setEditing] = useState<HistoryOperationEntry | null>(null);
  const [draftNote, setDraftNote] = useState("");
  const [draftTags, setDraftTags] = useState("");
  const [formError, setFormError] = useState<FormError>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [lastSession, setLastSession] = useState(`${publicKey ?? ""}:${network}`);
  const session = `${publicKey ?? ""}:${network}`;
  if (session !== lastSession) {
    setLastSession(session);
    setEditing(null);
    setConfirmClear(false);
    setStatusMessage("");
  }
  const reloadNotes = useCallback(
    (account: string) => {
      if (!store) return;
      setNotes(store.list(account, network));
      setHasAnyNotes(store.hasAny());
      setNotesUnreadable(store.status() === "unreadable");
    },
    [store, network]
  );

  // Load this account + network's notes whenever the session changes.
  useEffect(() => {
    if (publicKey && store) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reading notes from localStorage (external system) on account change
      setNotes(store.list(publicKey, network));
      setHasAnyNotes(store.hasAny());
      setNotesUnreadable(store.status() === "unreadable");
    } else {
      setNotes({});
      setHasAnyNotes(false);
      setNotesUnreadable(false);
    }
  }, [publicKey, network, store]);

  const closeEditor = useCallback(() => {
    setEditing(null);
    setFormError(null);
  }, []);

  const closeClearConfirm = useCallback(() => {
    setConfirmClear(false);
  }, []);

  const openEditor = (entry: HistoryOperationEntry) => {
    const existing = notes[entry.hash];
    setDraftNote(existing?.note ?? "");
    setDraftTags(existing?.tags.join(", ") ?? "");
    setFormError(null);
    setEditing(entry);
  };

  const saveNote = () => {
    if (!store || !publicKey || !editing) return;
    try {
      const hadUnreadable = store.status() === "unreadable";
      store.save(
        { account: publicKey, network, hash: editing.hash },
        { note: draftNote, tags: draftTags.split(",") }
      );
      reloadNotes(publicKey);
      setStatusMessage(
        hadUnreadable
          ? "Private note saved in this browser. Unreadable old notes were kept in a backup."
          : "Private note saved in this browser."
      );
      closeEditor();
    } catch (e) {
      setFormError(toFormError(e));
    }
  };

  const deleteNote = () => {
    if (!store || !publicKey || !editing) return;
    try {
      const hadUnreadable = store.status() === "unreadable";
      store.remove({ account: publicKey, network, hash: editing.hash });
      reloadNotes(publicKey);
      setStatusMessage(
        hadUnreadable
          ? "Private note deleted. Unreadable old notes were kept in a backup."
          : "Private note deleted."
      );
      closeEditor();
    } catch (e) {
      setFormError(toFormError(e));
    }
  };

  const clearAllNotes = () => {
    if (!store || !publicKey) return;
    try {
      store.clearAll();
      reloadNotes(publicKey);
      setConfirmClear(false);
      setStatusMessage("All private notes cleared from this browser.");
    } catch (e) {
      setConfirmClear(false);
      setStatusMessage(e instanceof Error ? e.message : "Notes could not be cleared.");
    }
  };

  const editingNote = editing ? notes[editing.hash] : undefined;

  // Tracked submissions (main tracker, #44/#74) reconcile against loaded
  // history rows for the tracked badge/highlight below.
  const trackedByHash = new Map(tracked.map((t) => [t.hash, t]));
  const [filter, setFilter] = useState<HistoryFilter>(DEFAULT_HISTORY_FILTER);
  // Anchor-reported rows (statusSource: "anchor"), polled at the SEP-24
  // >=10s cadence while unlocked and visible; see lib/anchors/status.ts.
  const [anchorRecords, setAnchorRecords] = useState<PendingAnchorRecord[]>([]);
  const [anchorTracked, setAnchorTracked] = useState<TrackedAnchorStatus[]>([]);
  const [confirmedHashes, setConfirmedHashes] = useState<string[]>([]);
  const anchorPollerRef = useRef<AnchorStatusPoller | null>(null);
  const anchorDepsRef = useRef(anchorHistory);
  // eslint-disable-next-line react-hooks/refs -- latest injected deps for the poller effect
  anchorDepsRef.current = anchorHistory;
  const walletLockedRef = useRef(walletStatus !== "unlocked");
  // eslint-disable-next-line react-hooks/refs -- mirror for poller construction
  walletLockedRef.current = walletStatus !== "unlocked";
  const writtenAnchorStatusRef = useRef(new Map<string, string>());
  const announcedTerminalRef = useRef(new Set<string>());
  const confirmCheckedRef = useRef(new Map<string, number>());

  const activeAccountRef = useRef<string | null>(publicKey);
  const initialRequestId = useRef(0);
  const loadMoreRequestId = useRef(0);
  const refreshRequestId = useRef(0);
  const entriesLengthRef = useRef(0);

  useEffect(() => {
    activeAccountRef.current = publicKey;
  }, [publicKey]);

  useEffect(() => {
    entriesLengthRef.current = entries.length;
  }, [entries.length]);

  const formatError = useCallback(
    (e: unknown) =>
      describeLifecycleError(e, {
        context: "history",
        networkName: stellarConfig.name,
      }) ?? friendlyError(e),
    [friendlyError]
  );

  const loadInitial = useCallback(async () => {
    if (!publicKey || notFunded) return;
    const id = ++initialRequestId.current;
    setLoadingInitial(true);
    setInitialError(null);
    setLoadMoreError(null);
    setFailedCursor(null);
    try {
      const page = await fetchAccountHistoryPage(publicKey);
      if (id !== initialRequestId.current || activeAccountRef.current !== publicKey) {
        return;
      }
      setEntries(page.entries);
      setEntriesAccount(publicKey);
      setNextCursor(page.nextCursor);
      setHasLoadedOnce(true);
    } catch (e) {
      if (id !== initialRequestId.current || activeAccountRef.current !== publicKey) {
        return;
      }
      console.error(friendlyErrorMessage(e));
      setInitialError(formatError(e));
    } finally {
      if (id === initialRequestId.current) setLoadingInitial(false);
    }
  }, [publicKey, notFunded, formatError]);

  const loadMore = useCallback(
    async (cursorOverride?: string) => {
      const targetCursor = cursorOverride ?? nextCursor;
      if (!publicKey || notFunded || !targetCursor || loadingMore) return;
      const id = ++loadMoreRequestId.current;
      setLoadingMore(true);
      setLoadMoreError(null);
      setFailedCursor(null);
      try {
        const page = await fetchAccountHistoryPage(publicKey, targetCursor);
        if (id !== loadMoreRequestId.current || activeAccountRef.current !== publicKey) {
          return;
        }
        setEntries((prev) => appendHistoryPage(prev, page.entries));
        setEntriesAccount(publicKey);
        setNextCursor(page.nextCursor);
        setAnnouncement(
          page.entries.length > 0
            ? `Loaded ${page.entries.length} older ${
                page.entries.length === 1 ? "entry" : "entries"
              }.`
            : "Reached the beginning of account history."
        );
      } catch (e) {
        if (id !== loadMoreRequestId.current || activeAccountRef.current !== publicKey) {
          return;
        }
        console.error(friendlyErrorMessage(e));
        setLoadMoreError(formatError(e));
        setFailedCursor(targetCursor);
        setAnnouncement("Failed to load older activity. Loaded entries remain visible.");
      } finally {
        if (id === loadMoreRequestId.current) setLoadingMore(false);
      }
    },
    [publicKey, notFunded, nextCursor, loadingMore, formatError]
  );

  /**
   * Reconcile newly arrived head items without dropping already-loaded pages
   * or resetting scroll position.
   */
  const refreshHead = useCallback(async () => {
    if (!publicKey || notFunded || refreshing) return;
    if (entriesLengthRef.current === 0) {
      await loadInitial();
      return;
    }
    const id = ++refreshRequestId.current;
    setRefreshing(true);
    setInitialError(null);
    try {
      const page = await fetchAccountHistoryPage(publicKey);
      if (id !== refreshRequestId.current || activeAccountRef.current !== publicKey) {
        return;
      }
      let added = 0;
      setEntries((prev) => {
        const reconciled = reconcileHistoryRefresh(prev, page.entries);
        added = reconciled.addedCount;
        return reconciled.entries;
      });
      if (
        retireReconciledTransactions(
          page.entries.map((e) => e.hash),
          { network: stellarConfig.name, account: publicKey }
        ).length > 0
      )
        refreshTracked();
      setAnnouncement(
        added > 0
          ? `Activity refreshed. ${added} new ${added === 1 ? "entry" : "entries"} added.`
          : "Activity is up to date."
      );
    } catch (e) {
      if (id !== refreshRequestId.current || activeAccountRef.current !== publicKey) {
        return;
      }
      console.error(friendlyErrorMessage(e));
      setInitialError(formatError(e));
    } finally {
      if (id === refreshRequestId.current) setRefreshing(false);
    }
  }, [publicKey, notFunded, refreshing, loadInitial, formatError, refreshTracked]);

  useEffect(() => {
    if (!notFunded && (reserve !== null || balances.length > 0)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- recording observed funded state for merged detection
      setWasFunded(true);
    }
  }, [notFunded, reserve, balances.length]);

  useEffect(() => {
    if (publicKey && !notFunded) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch history when the connected account changes
      void loadInitial();
    } else if (!publicKey) {
      setEntries([]);
      setEntriesAccount(null);
      setNextCursor(null);
      setHasLoadedOnce(false);
      setInitialError(null);
      setLoadMoreError(null);
      setFailedCursor(null);
      setFilter(DEFAULT_HISTORY_FILTER);
    }
  }, [publicKey, loadInitial, notFunded]);

  const lastRefreshSignal = useRef(refreshSignal);
  useEffect(() => {
    if (
      refreshSignal !== undefined &&
      refreshSignal !== lastRefreshSignal.current &&
      publicKey &&
      !notFunded
    ) {
      lastRefreshSignal.current = refreshSignal;
      void refreshHead();
    }
  }, [refreshSignal, publicKey, notFunded, refreshHead]);

  const lastLiveCount = useRef(0);
  useEffect(() => {
    if (liveEventCount > lastLiveCount.current && publicKey && !notFunded) {
      lastLiveCount.current = liveEventCount;
      void refreshHead();
    }
  }, [liveEventCount, publicKey, notFunded, refreshHead]);

  // Anchor status polling for this account's pending sessions. Lock
  // state comes from useWallet() (the WalletProvider seam); the poller
  // itself never touches session internals. Tab visibility is tracked
  // inside the poller. Polling pauses while locked or hidden and never
  // exceeds one /transaction request per 10s per transaction.
  useEffect(() => {
    if (!publicKey) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clearing anchor rows when the account goes away
      setAnchorRecords([]);
      setAnchorTracked([]);
      return;
    }
    const deps = anchorDepsRef.current;
    const anchors = deps?.anchors ?? anchorsForNetwork(stellarConfig.name);
    const storage = deps?.storage;
    const records = loadPendingRecords(anchors, storage).filter(
      (r) => r.account === publicKey
    );
    setAnchorRecords(records);
    const poller = new AnchorStatusPoller({
      ...deps?.pollerDeps,
      storage: deps?.pollerDeps?.storage ?? storage,
      resolveAnchor: (anchorId) => anchors.find((a) => a.id === anchorId),
      onUpdate: (tracked) => {
        setAnchorTracked(poller.list());
        const raw = tracked.status?.rawStatus;
        if (raw && writtenAnchorStatusRef.current.get(tracked.key) !== raw) {
          writtenAnchorStatusRef.current.set(tracked.key, raw);
          setAnchorRecords(
            updatePendingStatus(tracked.transactionId, raw, anchors, storage).filter(
              (r) => r.account === publicKey
            )
          );
        }
        if (tracked.terminal && !announcedTerminalRef.current.has(tracked.key)) {
          announcedTerminalRef.current.add(tracked.key);
          setAnnouncement(
            `${tracked.anchorName} reports: ${tracked.status?.label ?? "finished"}. Anchor status is advisory until Horizon confirms settlement.`
          );
        }
      },
    });
    anchorPollerRef.current = poller;
    poller.restore({ account: publicKey });
    poller.trackPendingRecords(records, anchors);
    setAnchorTracked(poller.list());
    poller.setWalletLocked(walletLockedRef.current);
    poller.start();
    return () => {
      poller.stop();
      if (anchorPollerRef.current === poller) anchorPollerRef.current = null;
    };
  }, [publicKey]);

  useEffect(() => {
    anchorPollerRef.current?.setWalletLocked(walletStatus !== "unlocked");
  }, [walletStatus]);

  // Anchor rows: merged from local records + tracked statuses. A hash
  // counts as confirmed only via Horizon — already-loaded successful
  // history rows, or an explicit Horizon lookup below.
  const anchorEntries = useMemo(() => {
    const confirmed = new Set(confirmedHashes);
    for (const entry of entries) {
      if (entry.successful && entry.hash) confirmed.add(entry.hash.toLowerCase());
    }
    return buildAnchorHistoryEntries({
      records: anchorRecords,
      tracked: anchorTracked,
      confirmedHashes: confirmed,
    });
  }, [anchorRecords, anchorTracked, confirmedHashes, entries]);

  const hashesToConfirm = anchorEntries
    .filter((e) => e.stellarTransactionId && !e.horizonConfirmed)
    .map((e) => e.stellarTransactionId as string)
    .join(",");
  useEffect(() => {
    if (!hashesToConfirm) return;
    let cancelled = false;
    const confirmHash =
      anchorDepsRef.current?.confirmHash ?? confirmAnchorTransactionOnHorizon;
    for (const hash of hashesToConfirm.split(",")) {
      const checkedAt = confirmCheckedRef.current.get(hash) ?? 0;
      if (Date.now() - checkedAt < 60_000) continue;
      confirmCheckedRef.current.set(hash, Date.now());
      confirmHash(hash)
        .then((confirmed) => {
          if (!cancelled && confirmed) {
            setConfirmedHashes((prev) => (prev.includes(hash) ? prev : [...prev, hash]));
          }
        })
        .catch(() => {
          // Transient Horizon failure: no link is shown (the safe
          // default) and a later status update retries the check.
        });
    }
    return () => {
      cancelled = true;
    };
  }, [hashesToConfirm]);

  useEffect(() => {
    if (publicKey && entriesAccount === publicKey && hasLoadedOnce && !initialError) {
      publishRecentHistory(
        publicKey,
        entries
          .filter((entry) => entry.operationType === "payment")
          .map(toReceiptEntry)
      );
    }
  }, [publicKey, entriesAccount, entries, hasLoadedOnce, initialError]);

  const copyReceipt = async (entry: HistoryOperationEntry) => {
    const text = formatHistoryReceipt(toReceiptEntry(entry), {
      accountAddress: publicKey ?? undefined,
    });
    const result = await copyText(text, {
      autoClearMs: DEFAULT_CLIPBOARD_AUTO_CLEAR_MS,
    });
    if (result.status === "copied") {
      setCopiedId(entry.id);
      setFallback(null);
      setAnnouncement("Receipt copied.");
    } else {
      setCopiedId(null);
      setFallback({ id: entry.id, text });
      setAnnouncement("Copy failed. Select the receipt text to copy it.");
    }
  };

  const toggleDetail = (entryId: string) => {
    setExpandedIds((current) =>
      current.includes(entryId)
        ? current.filter((id) => id !== entryId)
        : [...current, entryId]
    );
  };

  // Recomputed only when a page lands or the account changes, so hundreds of
  // loaded rows don't re-summarise on every render.
  const shownEntries: HistoryOperationEntry[] = mergeTrackedIntoHistory(
    entries as HistoryEntry[],
    tracked,
    publicKey ?? ""
  ).map((entry) =>
    "operationType" in entry
      ? (entry as HistoryOperationEntry)
      : { ...entry, operationType: "payment" }
  );
  const rows = mergeHistoryRows(shownEntries, anchorEntries);
  const summary = useMemo(
    () => summariseHistory(entries, { accountId: publicKey ?? undefined }),
    [entries, publicKey]
  );

  const availableAssets = useMemo(() => getAvailableHistoryAssets(shownEntries), [shownEntries]);

  const filtersActive = hasActiveHistoryFilters(filter);

  const filteredEntries = useMemo(
    () => filterHistoryEntries(shownEntries, filter),
    [shownEntries, filter]
  );

  const filteredRows = useMemo(() => {
    if (!filtersActive) return rows;
    const kept = new Set(filteredEntries.map((e) => e.id));
    return rows.filter((row) => row.kind === "on-chain" && kept.has(row.id));
  }, [rows, filteredEntries, filtersActive]);

  const groups = useMemo(() => groupHistoryEntries(filteredRows), [filteredRows]);

  const updateFilter = useCallback((patch: Partial<HistoryFilter>) => {
    setFilter((prev) => ({ ...prev, ...patch }));
  }, []);

  const clearFilters = useCallback(() => {
    setFilter(DEFAULT_HISTORY_FILTER);
    setAnnouncement("Cleared all activity filters.");
  }, []);

  const handleExport = useCallback(
    (format: "csv" | "json") => {
      if (filteredEntries.length === 0) return;
      const scope = filtersActive ? "filtered" : "all-loaded";
      const filename = buildHistoryExportFilename(format, stellarConfig.name);
      if (format === "csv") {
        const csv = formatHistoryCsv(filteredEntries);
        downloadTextFile(csv, filename, "text/csv;charset=utf-8");
      } else {
        const json = formatHistoryJson(filteredEntries, {
          network: stellarConfig.name,
          scope,
          loadedCount: entries.length,
        });
        downloadTextFile(json, filename, "application/json;charset=utf-8");
      }
      setAnnouncement(
        `Exported ${plural(filteredEntries.length, "entry", "entries")} as ${format.toUpperCase()}.`
      );
    },
    [filteredEntries, filtersActive, entries.length]
  );

  if (!publicKey) return null;

  const lifecycle = deriveAccountLifecycle({
    notFunded,
    accountKnown: reserve !== null || balances.length > 0,
    previouslyFunded: previouslyFundedProp ?? wasFunded,
    balances,
    reserve,
    networkName: stellarConfig.name,
    friendbotAvailable: Boolean(stellarConfig.friendbotUrl),
  });

  const atEndOfHistory =
    hasLoadedOnce &&
    entries.length > 0 &&
    nextCursor === null &&
    !loadingMore &&
    !loadMoreError;

  return (
    <Card>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <CardTitle>Activity</CardTitle>
        {!notFunded && (
          <Button
            variant="ghost"
            type="button"
            disabled={loadingInitial || refreshing}
            aria-label="Refresh activity"
            onClick={() => void refreshHead()}
          >
            {refreshing ? "Refreshing…" : "Refresh activity"}
          </Button>
        )}
      </div>
      {(initialError || connectivityBlocked) && (
        <div
          role="status"
          aria-live="polite"
          className="mb-3 rounded-xl border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger dark:text-danger-dark"
        >
          <p>
            {initialError
              ? `Could not load activity. ${initialError}`
              : "You are offline or Stellar is unreachable. Activity may be out of date."}
          </p>
          <div className="mt-2">
            <Button
              variant="secondary"
              onClick={() => {
                if (snapshot.state !== "online") checkNow();
                void refreshHead();
              }}
              disabled={refreshing}
            >
              {refreshing ? "Retrying…" : "Retry"}
            </Button>
          </div>
        </div>
      )}
      {!initialError && !connectivityBlocked && snapshot.state === "degraded" && (
        <p
          role="status"
          aria-live="polite"
          className="mb-3 text-sm text-dim dark:text-dim-dark"
        >
          Your connection to Stellar is slow. Activity may take longer to load.
        </p>
      )}
      <p className="mb-3 text-xs text-dim dark:text-dim-dark">
        Private notes and tags are stored as plain text in this browser only. Anyone with
        access to this browser profile can read them. They stay after you lock or log out,
        and are never sent to the network.
      </p>
      {store && (
        <div className="mb-3">
          <Button
            variant="ghost"
            type="button"
            onClick={() => setConfirmClear(true)}
            disabled={!hasAnyNotes}
          >
            Clear all notes
          </Button>
        </div>
      )}
      {store && notesUnreadable && (
        <p role="alert" className="mb-3 text-xs text-danger dark:text-danger-dark">
          Stored notes in this browser could not be read (corrupt data or an unknown
          version). They are not shown. A backup is kept before new notes replace them.
        </p>
      )}
      {!store && (
        <p className="mb-3 text-xs text-dim dark:text-dim-dark">
          Browser storage is unavailable, so private notes cannot be kept on this device.
        </p>
      )}
      <p
        role="status"
        aria-live="polite"
        className={
          statusMessage ? "mb-3 text-sm text-success dark:text-success-dark" : "sr-only"
        }
      >
        {statusMessage}
      </p>
      <p className="mb-3 text-xs text-dim dark:text-dim-dark">
        Copy receipt shares that one payment&apos;s amount and counterparty with whoever
        you send it to. It does not include your balance or other activity.
      </p>
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>

      {notFunded && (
        <div
          className="mb-3 rounded-xl border border-blush-200 bg-blush-50 dark:border-blush-800 dark:bg-blush-900 px-3 py-2"
          role={lifecycle.state === "merged-closed" ? "alert" : "status"}
        >
          <p className="text-sm font-medium text-ink dark:text-ink-dark">
            {lifecycle.headline}
          </p>
          <p className="mt-1 text-sm text-dim dark:text-dim-dark">
            {entries.length > 0
              ? "The activity below is the last history loaded from Horizon before the account disappeared; it may no longer be current. Nyx will not invent newer rows."
              : "There is no Horizon history to show for an account that does not exist on this network yet. If you just funded it, Horizon may still be catching up."}
          </p>
          <button
            type="button"
            disabled={status === "loading"}
            onClick={() => void refresh()}
            className="mt-2 inline-flex min-h-[var(--nyx-control-min-height)] items-center text-sm font-medium text-blush-700 underline underline-offset-2 hover:text-blush-600 disabled:opacity-50"
          >
            Refresh
          </button>
        </div>
      )}

      <TxStatusList entries={tracked} />

      {initialError && !notFunded && (
        <div
          role="alert"
          className="mb-3 rounded-xl border border-danger/30 bg-danger/5 p-3"
        >
          <p className="text-sm text-danger dark:text-danger-dark">{initialError}</p>
          <div className="mt-2">
            <Button
              variant="secondary"
              type="button"
              onClick={() => void (entries.length > 0 ? refreshHead() : loadInitial())}
            >
              Retry
            </Button>
          </div>
        </div>
      )}

      {loadingInitial && entries.length === 0 && !notFunded && (
        <p className="mt-2 text-center text-xs text-dim dark:text-dim-dark" role="status">
          Loading activity…
        </p>
      )}

      {entries.length > 0 && (
        <HistorySummaryView summary={summary} hasMore={nextCursor !== null} />
      )}

      {anchorEntries.length > 0 && (
        <p className="mb-3 text-xs text-dim dark:text-dim-dark">
          Rows marked Anchor are reported by the anchor, not by Horizon. They are not
          included in the monthly summary, and Nyx only links them to the explorer once
          Horizon confirms the on-chain transaction.
        </p>
      )}

      {rows.length > 0 && (
        <section
          aria-label="Search, filter, and export activity"
          className="mb-4 rounded-2xl border border-blush-200 bg-blush-50/50 p-3"
        >
          <div className="flex flex-col gap-3">
            <Input
              id="history-search"
              label="Search activity"
              type="search"
              value={filter.query}
              onChange={(e) => updateFilter({ query: e.target.value })}
              placeholder="Counterparty, asset, memo, or hash…"
            />

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="history-filter-direction"
                  className="text-xs font-medium text-ink"
                >
                  Direction
                </label>
                <select
                  id="history-filter-direction"
                  value={filter.direction}
                  onChange={(e) =>
                    updateFilter({
                      direction: e.target.value as HistoryFilterDirection,
                    })
                  }
                  className="min-h-[var(--nyx-control-min-height)] rounded-xl border border-blush-200 bg-white px-2.5 py-1.5 text-sm text-ink outline-none focus:ring-2 focus:ring-blush-400"
                >
                  <option value="all">All directions</option>
                  <option value="received">Received (In)</option>
                  <option value="sent">Sent (Out)</option>
                  <option value="self">Self</option>
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="history-filter-type"
                  className="text-xs font-medium text-ink"
                >
                  Type
                </label>
                <select
                  id="history-filter-type"
                  value={filter.type}
                  onChange={(e) =>
                    updateFilter({
                      type: e.target.value as HistoryFilterType,
                    })
                  }
                  className="min-h-[var(--nyx-control-min-height)] rounded-xl border border-blush-200 bg-white px-2.5 py-1.5 text-sm text-ink outline-none focus:ring-2 focus:ring-blush-400"
                >
                  <option value="all">All types</option>
                  <option value="payment">Payment</option>
                  <option value="trustline">Trustline</option>
                  <option value="account">Account</option>
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="history-filter-asset"
                  className="text-xs font-medium text-ink"
                >
                  Asset
                </label>
                <select
                  id="history-filter-asset"
                  value={filter.asset}
                  onChange={(e) => updateFilter({ asset: e.target.value })}
                  className="min-h-[var(--nyx-control-min-height)] rounded-xl border border-blush-200 bg-white px-2.5 py-1.5 text-sm text-ink outline-none focus:ring-2 focus:ring-blush-400"
                >
                  <option value="all">All assets</option>
                  {availableAssets.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="history-filter-date-from"
                  className="text-xs font-medium text-ink"
                >
                  From date
                </label>
                <input
                  id="history-filter-date-from"
                  type="date"
                  value={filter.dateFrom}
                  onChange={(e) => updateFilter({ dateFrom: e.target.value })}
                  className="min-h-[var(--nyx-control-min-height)] rounded-xl border border-blush-200 bg-white px-2.5 py-1.5 text-sm text-ink outline-none focus:ring-2 focus:ring-blush-400"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="history-filter-date-to"
                  className="text-xs font-medium text-ink"
                >
                  To date
                </label>
                <input
                  id="history-filter-date-to"
                  type="date"
                  value={filter.dateTo}
                  onChange={(e) => updateFilter({ dateTo: e.target.value })}
                  className="min-h-[var(--nyx-control-min-height)] rounded-xl border border-blush-200 bg-white px-2.5 py-1.5 text-sm text-ink outline-none focus:ring-2 focus:ring-blush-400"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-blush-200/70 pt-2">
              <p className="text-xs text-dim" role="status" aria-live="polite">
                {filtersActive
                  ? `Showing ${filteredEntries.length} of ${plural(shownEntries.length, "loaded entry", "loaded entries")}`
                  : `Searching ${plural(shownEntries.length, "loaded entry", "loaded entries")}`}
                {nextCursor !== null
                  ? " — load more to search older activity."
                  : " (all loaded history)."}
              </p>

              <div className="flex flex-wrap items-center gap-2">
                {filtersActive && (
                  <Button variant="ghost" type="button" onClick={clearFilters}>
                    Clear filters
                  </Button>
                )}
                <Button
                  variant="secondary"
                  type="button"
                  disabled={filteredEntries.length === 0}
                  onClick={() => handleExport("csv")}
                >
                  Export CSV
                </Button>
                <Button
                  variant="secondary"
                  type="button"
                  disabled={filteredEntries.length === 0}
                  onClick={() => handleExport("json")}
                >
                  Export JSON
                </Button>
              </div>
            </div>
          </div>
        </section>
      )}

      {rows.length === 0 && !loadingInitial && !initialError && !notFunded ? (
        <p className="text-sm text-dim dark:text-dim-dark">No transactions yet on this account.</p>
      ) : rows.length === 0 ? null : filteredRows.length === 0 ? (
        <div
          role="status"
          className="rounded-xl border border-blush-200 bg-blush-50/50 p-4 text-center"
        >
          <p className="text-sm font-medium text-ink">
            No loaded entries match your current search or filters.
          </p>
          <p className="mt-1 text-xs text-dim">
            {nextCursor !== null
              ? "Try adjusting your filters or load more to search older activity."
              : "Try adjusting or clearing your filters to see all loaded entries."}
          </p>
          <div className="mt-3">
            <Button variant="secondary" type="button" onClick={clearFilters}>
              Clear filters
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          {groups.map((group) => (
            <section key={group.key} aria-labelledby={`history-group-${group.key}`}>
              <h3
                id={`history-group-${group.key}`}
                className="mb-1 text-xs font-semibold uppercase tracking-wide text-dim dark:text-dim-dark"
              >
                {group.label}
              </h3>
              <ul className="divide-y divide-blush-200 dark:divide-blush-800">
                {group.entries.map((row) => {
                  if (row.kind === "anchor") {
                    return <AnchorHistoryRowView key={row.id} entry={row.entry} />;
                  }
                  const entry = row.entry;
                  const expanded = expandedIds.includes(entry.id);
                  const headline = formatRowHeadline(entry);
                  const subline = formatRowSubline(entry);
                  const directionBadge = !entry.successful
                    ? "Failed"
                    : entry.isFeePayerOnly
                      ? "Indirect"
                      : entry.direction === "received"
                        ? "Received"
                        : entry.direction === "sent"
                          ? "Sent"
                          : entry.direction === "self"
                            ? "Self"
                            : formatOperationTypeLabel(entry.operationType);
                  return (
                    <li
                      key={entry.id}
                      className={`py-3 ${trackedByHash.has(entry.hash) ? "rounded-xl bg-blush-50 px-2" : ""}`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p
                              className={`break-words text-sm font-medium ${
                                !entry.successful
                                  ? "text-danger dark:text-danger-dark"
                                  : entry.direction === "received"
                                    ? "text-success dark:text-success-dark"
                                    : "text-ink dark:text-ink-dark"
                              }`}
                            >
                              {headline}
                            </p>
                            <Badge
                              tone={
                                !entry.successful
                                  ? "danger"
                                  : entry.direction === "received"
                                    ? "success"
                                    : "neutral"
                              }
                            >
                              {directionBadge}
                            </Badge>
                            {(() => {
                              const badge = trackedHistoryBadge(
                                entry.successful,
                                trackedByHash.get(entry.hash)?.status
                              );
                              return badge ? (
                                <Badge tone={badge.tone}>{badge.label}</Badge>
                              ) : null;
                            })()}
                          </div>
                          {subline && (
                            <p className="mt-0.5 break-words text-xs text-dim dark:text-dim-dark">
                              {subline}
                            </p>
                          )}
                          {notes[entry.hash] && (
                            <div className="mt-1.5 flex flex-col gap-1">
                              {notes[entry.hash].note && (
                                <p className="whitespace-pre-wrap break-words text-xs text-ink dark:text-ink-dark">
                                  {notes[entry.hash].note}
                                </p>
                              )}
                              {notes[entry.hash].tags.length > 0 && (
                                <div className="flex flex-wrap gap-1">
                                  {notes[entry.hash].tags.map((tag) => (
                                    <Badge key={tag} tone="blush">
                                      #{tag}
                                    </Badge>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <time
                            dateTime={entry.createdAt}
                            tabIndex={0}
                            title={formatAbsoluteHistoryTime(entry.createdAt)}
                            aria-label={formatAbsoluteHistoryTime(entry.createdAt)}
                            className="text-xs text-dim dark:text-dim-dark"
                          >
                            {formatRelativeHistoryTime(entry.createdAt)}
                          </time>
                          <div className="flex flex-wrap items-center justify-end gap-2">
                            <button
                              type="button"
                              aria-expanded={expanded}
                              aria-controls={`history-detail-${entry.id}`}
                              onClick={() => toggleDetail(entry.id)}
                              className={`inline-flex min-h-[2rem] items-center rounded-lg px-1.5 text-xs font-medium underline underline-offset-2 ${
                                !entry.successful
                                  ? "text-danger hover:bg-danger/10"
                                  : "text-blush-700 hover:bg-blush-100"
                              }`}
                            >
                              {!entry.successful
                                ? expanded
                                  ? "failed · hide details"
                                  : "failed · details"
                                : expanded
                                  ? "Hide details"
                                  : "Details"}
                            </button>
                            {entry.successful && entry.hash && (
                              <ExternalLink
                                href={explorerTxUrl(entry.hash)}
                                className="text-xs font-medium text-blush-700 underline underline-offset-2 hover:text-blush-600"
                              >
                                Explorer
                              </ExternalLink>
                            )}
                            <button
                              type="button"
                              onClick={() => void copyReceipt(entry)}
                              className="inline-flex min-h-[2rem] items-center rounded-lg px-1.5 text-xs font-medium text-blush-700 hover:bg-blush-100"
                            >
                              {copiedId === entry.id ? "Copied" : "Copy receipt"}
                            </button>
                            {store && entry.hash && (
                              <button
                                type="button"
                                onClick={() => openEditor(entry)}
                                aria-label={
                                  notes[entry.hash]
                                    ? `Edit private note for transaction ${entry.hash.slice(0, 8)}…`
                                    : `Add private note for transaction ${entry.hash.slice(0, 8)}…`
                                }
                                className="inline-flex min-h-[2rem] items-center rounded-lg px-1.5 text-xs font-medium text-blush-700 underline underline-offset-2 hover:bg-blush-100"
                              >
                                {notes[entry.hash] ? "Edit note" : "Add note"}
                              </button>
                            )}
                          </div>
                        </div>
                      </div>

                      {expanded && (
                        <HistoryDetail
                          entry={entry}
                          activeAccount={publicKey}
                          onAnnounce={setAnnouncement}
                        />
                      )}

                      {fallback?.id === entry.id && (
                        <div className="mt-2 w-full">
                          <label
                            htmlFor={`receipt-${entry.id}`}
                            className="text-xs text-dim dark:text-dim-dark"
                          >
                            Receipt text. Select it and copy:
                          </label>
                          <textarea
                            id={`receipt-${entry.id}`}
                            readOnly
                            value={fallback.text}
                            rows={10}
                            autoFocus
                            onFocus={(e) => e.currentTarget.select()}
                            className="mt-1 w-full rounded-xl border border-blush-200 bg-white p-2 font-mono text-xs text-ink dark:text-ink-dark"
                          />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}

      {loadMoreError && failedCursor && !notFunded && (
        <div
          role="alert"
          className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-danger/30 bg-danger/5 p-3"
        >
          <p className="text-xs text-danger dark:text-danger-dark">
            Could not load older activity: {loadMoreError}
          </p>
          <Button
            variant="secondary"
            type="button"
            disabled={loadingMore}
            onClick={() => void loadMore(failedCursor)}
          >
            {loadingMore ? "Retrying…" : "Retry page"}
          </Button>
        </div>
      )}

      {nextCursor && !loadMoreError && !notFunded && (
        <div className="mt-4 text-center">
          <Button
            variant="secondary"
            type="button"
            onClick={() => void loadMore()}
            disabled={loadingMore}
          >
            {loadingMore ? "Loading more…" : "Load more"}
          </Button>
        </div>
      )}

      {atEndOfHistory && !notFunded && (
        <p className="mt-4 text-center text-xs text-dim dark:text-dim-dark" role="status">
          You&apos;ve reached the beginning of this account&apos;s history.
        </p>
      )}
      <Dialog
        open={editing !== null}
        onClose={closeEditor}
        labelledBy="history-note-dialog-title"
        describedBy="history-note-dialog-summary"
      >
        <h2 id="history-note-dialog-title" className="text-base font-semibold text-ink">
          {editingNote ? "Edit private note" : "Add private note"}
        </h2>
        <p id="history-note-dialog-summary" className="mt-1 text-xs text-dim">
          This note and its tags are stored as plain text in this browser only, and stay
          after lock or logout. Anyone with this browser profile can read them. They are
          never sent to Horizon or any network. Transaction{" "}
          <span className="font-mono">{editing?.hash.slice(0, 8)}…</span>
        </p>
        <form
          className="mt-4 flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            saveNote();
          }}
        >
          <div className="flex flex-col gap-1">
            <label htmlFor="history-note-text" className="text-sm font-medium text-ink">
              Private note
            </label>
            <textarea
              id="history-note-text"
              rows={3}
              value={draftNote}
              onChange={(e) => setDraftNote(e.target.value)}
              aria-invalid={formError?.field === "note" ? true : undefined}
              aria-describedby={
                formError?.field === "note"
                  ? "history-note-text-error"
                  : "history-note-hint"
              }
              placeholder="e.g. rent test"
              className={`rounded-xl border bg-white px-3 py-2 text-sm text-ink outline-none transition-colors placeholder:text-dim/60 focus:ring-2 focus:ring-blush-400 ${
                formError?.field === "note" ? "border-danger" : "border-blush-200"
              }`}
            />
            <p id="history-note-hint" className="text-xs text-dim">
              {draftNote.trim().length}/{MAX_NOTE_LENGTH} characters. Saved as plain text
              in this browser only.
            </p>
            {formError?.field === "note" && (
              <p
                id="history-note-text-error"
                role="alert"
                className="text-xs text-danger"
              >
                {formError.message}
              </p>
            )}
          </div>
          <Input
            id="history-note-tags"
            label="Tags"
            placeholder="rent, test"
            value={draftTags}
            onChange={(e) => setDraftTags(e.target.value)}
            hint={`Up to ${MAX_TAGS} tags, separated by commas.`}
            error={formError?.field === "tags" ? formError.message : undefined}
          />
          {formError?.field === "form" && (
            <p role="alert" className="text-xs text-danger">
              {formError.message}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {editingNote && (
              <Button
                type="button"
                variant="ghost"
                className="text-danger"
                onClick={deleteNote}
              >
                Delete note
              </Button>
            )}
            <Button type="button" variant="secondary" onClick={closeEditor}>
              Cancel
            </Button>
            <Button type="submit">Save note</Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={confirmClear}
        onClose={closeClearConfirm}
        labelledBy="clear-notes-dialog-title"
        describedBy="clear-notes-dialog-summary"
      >
        <h2 id="clear-notes-dialog-title" className="text-base font-semibold text-ink">
          Clear all private notes?
        </h2>
        <p id="clear-notes-dialog-summary" className="mt-2 text-sm text-ink">
          This removes every private note and tag stored in this browser for all accounts,
          networks, and history entries. Your wallet, keys, and funds are not affected.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={closeClearConfirm}>
            Cancel
          </Button>
          <Button variant="danger" onClick={clearAllNotes}>
            Clear all notes
          </Button>
        </div>
      </Dialog>
    </Card>
  );
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * Monthly in/out/net per asset over the loaded rows only. Amounts are in
 * each asset's own units; nothing here is a price or fiat value.
 */
function HistorySummaryView({
  summary,
  hasMore,
}: {
  summary: HistorySummary;
  hasMore: boolean;
}) {
  const { months, totalEntries, skippedCount } = summary;
  return (
    <section aria-labelledby="history-summary-title" className="mb-5">
      <h3
        id="history-summary-title"
        className="mb-1 text-xs font-semibold uppercase tracking-wide text-dim dark:text-dim-dark"
      >
        Monthly summary
      </h3>
      <p className="mb-3 text-xs text-dim dark:text-dim-dark" aria-live="polite">
        Covers {plural(totalEntries, "loaded entry", "loaded entries")} across{" "}
        {plural(months.length, "month", "months")}.{" "}
        {hasMore
          ? "Older activity isn't included yet; Load more extends the summary."
          : "This is all the payment history for this account."}{" "}
        Totals are in each asset&apos;s own units, not a currency value.
        {skippedCount > 0
          ? ` ${plural(skippedCount, "entry", "entries")} could not be read and ${skippedCount === 1 ? "is" : "are"} left out.`
          : ""}
      </p>
      <div className="flex flex-col gap-4">
        {months.map((month) => (
          <div key={month.key}>
            <table className="w-full text-left text-sm">
              <caption className="mb-1 text-left text-sm font-medium text-ink dark:text-ink-dark">
                {month.label}
              </caption>
              <thead>
                <tr className="text-xs text-dim dark:text-dim-dark">
                  <th scope="col" className="py-1 font-medium">
                    Asset
                  </th>
                  <th scope="col" className="py-1 text-right font-medium">
                    Received
                  </th>
                  <th scope="col" className="py-1 text-right font-medium">
                    Sent
                  </th>
                  <th scope="col" className="py-1 text-right font-medium">
                    Net
                  </th>
                  <th scope="col" className="py-1 text-right font-medium">
                    Entries
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-blush-200 dark:divide-blush-800">
                {month.assets.map((asset) => (
                  <tr key={asset.key}>
                    <th
                      scope="row"
                      className="py-1 font-medium text-ink dark:text-ink-dark"
                    >
                      <span title={asset.assetIssuer}>{formatAssetLabel(asset)}</span>
                    </th>
                    <td className="py-1 text-right text-success dark:text-success-dark">
                      {formatStroops(asset.receivedStroops)}
                    </td>
                    <td className="py-1 text-right text-ink dark:text-ink-dark">
                      {formatStroops(asset.sentStroops)}
                    </td>
                    <td className="py-1 text-right text-ink dark:text-ink-dark">
                      {asset.netStroops > 0n ? "+" : ""}
                      {formatStroops(asset.netStroops)}
                    </td>
                    <td className="py-1 text-right text-dim dark:text-dim-dark">
                      {asset.entryCount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {(month.selfPaymentCount > 0 || month.failedCount > 0) && (
              <ul className="mt-1 text-xs text-dim dark:text-dim-dark">
                {month.assets
                  .filter((asset) => asset.selfPaymentCount > 0)
                  .map((asset) => (
                    <li key={`self-${asset.key}`}>
                      Self-payments, not counted as received or sent:{" "}
                      {plural(asset.selfPaymentCount, "entry", "entries")} moving{" "}
                      {formatStroops(asset.selfPaymentStroops)} {formatAssetLabel(asset)}
                    </li>
                  ))}
                {month.failedCount > 0 && (
                  <li>
                    Failed, excluded from totals:{" "}
                    {plural(month.failedCount, "entry", "entries")}
                  </li>
                )}
              </ul>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
