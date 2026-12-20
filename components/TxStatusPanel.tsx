// free signals: https://194-242-56-10.sslip.io/m/gh
"use client";

import { Badge } from "./ui/Badge";
import { ExternalLink } from "./ui/ExternalLink";
import { useTxTracker } from "./useTxTracker";
import { explorerTxUrl } from "../lib/stellar/config";
import { translateTxFailure, type TrackedTransaction } from "../lib/stellar/tx-tracker";
import { stroopsToAmount } from "../lib/stellar/validation";

/**
 * Tracked-submission status UI (issue #74), grafted onto the existing
 * durable tracker (`lib/stellar/tx-tracker.ts` + `useTxTracker`, #44):
 * one storage key, one poller, no second tracker module. Polling stops on
 * unmount and when the wallet locks; only hash-level status is ever stored
 * or shown. Nothing here resubmits anything.
 */

const STATUS_LABEL: Record<TrackedTransaction["status"], string> = {
  pending: "pending",
  success: "confirmed",
  failed: "failed",
  unknown: "unknown — check explorer",
};

const STATUS_TONE = {
  pending: "neutral",
  success: "success",
  failed: "danger",
  unknown: "danger",
} as const;

function entryLabel(entry: TrackedTransaction): string {
  const asset = entry.assetCode === "native" ? "XLM" : entry.assetCode;
  const counterparty = entry.destination
    ? ` · ${entry.destination.slice(0, 6)}…${entry.destination.slice(-4)}`
    : "";
  if (entry.kind === "trustline-add") return `Add trustline ${asset}${counterparty}`;
  if (entry.kind === "trustline-remove")
    return `Remove trustline ${asset}${counterparty}`;
  let amount = "";
  try {
    amount = ` of ${stroopsToAmount(BigInt(entry.amountStroops))} ${asset}`;
  } catch {
    amount = ` ${asset}`;
  }
  return `Payment${amount}${counterparty}`;
}

/** Status rows for tracked submissions, newest first. */
export function TxStatusList({ entries }: { entries: TrackedTransaction[] }) {
  if (entries.length === 0) return null;
  const ordered = [...entries].sort((a, b) => b.submittedAt - a.submittedAt);
  return (
    <div className="mt-3">
      <p className="text-sm font-medium text-ink dark:text-ink-dark">
        Submitted transactions
      </p>
      <ul className="divide-y divide-blush-200 dark:divide-blush-800">
        {ordered.map((entry) => {
          const failure =
            entry.status === "failed" && entry.resultCodes
              ? translateTxFailure(entry.resultCodes)
              : null;
          return (
            <li key={entry.hash} className="py-3">
              <div className="flex items-center justify-between gap-3">
                <p className="min-w-0 truncate text-sm text-ink dark:text-ink-dark">
                  {entryLabel(entry)}
                </p>
                <Badge tone={STATUS_TONE[entry.status]}>
                  {STATUS_LABEL[entry.status]}
                </Badge>
              </div>
              <p className="mt-1 break-all font-mono text-xs text-dim dark:text-dim-dark">
                {entry.hash}
              </p>
              {entry.status === "pending" && (
                <p
                  className="mt-1 text-xs text-dim dark:text-dim-dark"
                  aria-live="polite"
                >
                  Waiting for the network to confirm. This survives a reload; do not send
                  again while it is pending.
                </p>
              )}
              {failure && (
                <p
                  className="mt-1 text-xs text-danger dark:text-danger-dark"
                  aria-live="polite"
                >
                  {failure.summary} Next step: {failure.nextStep}
                </p>
              )}
              <ExternalLink
                href={explorerTxUrl(entry.hash)}
                className="mt-1 inline-block text-xs font-medium text-blush-500 hover:text-blush-600"
              >
                view in explorer
              </ExternalLink>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Status panel for one hash (send/trustline confirmation screens). */
export function TxStatusPanel({ hash }: { hash: string }) {
  const { entries } = useTxTracker();
  const entry = entries.find((e) => e.hash === hash.toLowerCase());
  if (!entry) return null;
  return <TxStatusList entries={[entry]} />;
}
