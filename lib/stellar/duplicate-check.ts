// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
import type { HistoryEntry } from "./payments";
import { isValidAmount, toStroops } from "./validation";

export const DUPLICATE_PAYMENT_WINDOW_MS = 5 * 60 * 1000;
const MAX_HISTORY_CLOCK_SKEW_MS = 60 * 1000;

export interface PendingPayment {
  destination: string;
  assetCode: string;
  assetIssuer?: string;
  amount: string;
  memo?: string;
}

/** Find a successful matching outgoing payment from the last five minutes. */
export function findLikelyDuplicate(
  pending: PendingPayment,
  history: HistoryEntry[],
  now = Date.now()
): HistoryEntry | null {
  if (!isValidAmount(pending.amount)) return null;
  const amountStroops = toStroops(pending.amount);

  return (
    history.find((entry) => {
      const age = now - Date.parse(entry.createdAt);
      return (
        entry.successful &&
        entry.direction === "sent" &&
        age >= -MAX_HISTORY_CLOCK_SKEW_MS &&
        age <= DUPLICATE_PAYMENT_WINDOW_MS &&
        entry.counterparty === pending.destination &&
        entry.assetCode === pending.assetCode &&
        entry.assetIssuer === pending.assetIssuer &&
        isValidAmount(entry.amount) &&
        toStroops(entry.amount) === amountStroops &&
        (entry.memo ?? "") === (pending.memo ?? "")
      );
    }) ?? null
  );
}
