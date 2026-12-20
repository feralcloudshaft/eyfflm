// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
"use client";

import type { AnchorConfig } from "../lib/anchors/sep24";
import {
  capabilityMatrix,
  validateAllowlist,
  type AnchorDirectoryRow,
} from "../lib/anchors/registry";
import { stellarConfig } from "../lib/stellar/config";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";

export interface AnchorDirectoryProps {
  anchors: readonly AnchorConfig[];
  selectedId: string;
  onSelect: (id: string) => void;
  disabled?: boolean;
  /**
   * Directory rows with toml-merged capabilities (see
   * `loadAnchorDirectory`). When omitted, rows are derived from the
   * allowlist alone and marked unverified.
   */
  rows?: readonly AnchorDirectoryRow[];
  /** Directory load state; per-anchor toml errors ride on each row. */
  state?: "loading" | "ready" | "error";
  errorMessage?: string;
}

/**
 * Neutral anchor directory/chooser (issue #55). Nyx does not rank,
 * promote, or name partners: every entry comes from the reviewed
 * allowlist, ordering is neutral, and each listed capability traces to
 * allowlist + stellar.toml data. SEP-38 is labelled draft/indicative
 * wherever it appears. Broken or disabled anchors degrade individually
 * with a visible reason; loading, empty, and error states are distinct.
 */
export function AnchorDirectory({
  anchors,
  selectedId,
  onSelect,
  disabled = false,
  rows,
  state = "ready",
  errorMessage,
}: AnchorDirectoryProps) {
  if (state === "loading") {
    return (
      <div className="mb-4" role="status" aria-label="Loading anchors">
        <p className="text-sm text-dim">Loading anchors…</p>
      </div>
    );
  }
  if (state === "error") {
    return (
      <div className="mb-4" role="alert">
        <p className="text-sm text-danger">
          {errorMessage ?? "The anchor directory could not be loaded."}
        </p>
      </div>
    );
  }

  const directoryRows: readonly AnchorDirectoryRow[] =
    rows ??
    validateAllowlist(anchors, stellarConfig.name).map((validation) => ({
      anchor: validation.anchor,
      enabled: validation.enabled,
      reasons: validation.reasons,
      matrix: capabilityMatrix(validation.anchor),
      tomlState: "not-fetched" as const,
    }));

  if (directoryRows.length === 0) {
    return (
      <div className="mb-4">
        <p className="text-sm text-ink">No anchors are configured in Nyx yet.</p>
        <p className="mt-1 text-xs text-dim">
          Nyx only talks to anchors on a reviewed allowlist, and none is enabled on this
          network.
        </p>
      </div>
    );
  }

  return (
    <div role="group" aria-label="Choose an anchor" className="mb-4 flex flex-col gap-2">
      {directoryRows.map((row) => {
        const { anchor, matrix } = row;
        const selected = anchor.id === selectedId;
        const usable = row.enabled && !disabled;
        return (
          <div
            key={anchor.id}
            className={`min-w-0 rounded-xl border p-3 ${
              selected ? "border-blush-400 bg-blush-50" : "border-blush-200"
            } ${row.enabled ? "" : "opacity-70"}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="break-words text-sm font-medium text-ink">{anchor.name}</p>
                <p className="mt-0.5 break-all text-xs text-dim">{anchor.homeDomain}</p>
              </div>
              <Button
                variant={selected ? "primary" : "secondary"}
                aria-pressed={selected}
                onClick={() => onSelect(anchor.id)}
                disabled={!usable}
              >
                {selected ? "Selected" : "Choose"}
              </Button>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-2">
              {anchor.practice && <Badge tone="blush">Practice anchor</Badge>}
              {anchor.network === "testnet" && <Badge tone="neutral">Testnet only</Badge>}
              {matrix.sep24 && <Badge tone="neutral">SEP-24 interactive</Badge>}
              {matrix.sep6 && <Badge tone="neutral">SEP-6 API</Badge>}
              {matrix.sep38.available && (
                <Badge tone="neutral">SEP-38 quotes (draft — indicative only)</Badge>
              )}
              {matrix.kycAdvertised && (
                <Badge tone="neutral">Identity checks advertised</Badge>
              )}
              {row.tomlState === "unavailable" && (
                <Badge tone="danger">stellar.toml unavailable</Badge>
              )}
            </div>

            <ul className="mt-2 flex flex-col gap-1 text-xs text-dim">
              {matrix.assets.map((asset) => (
                <li
                  key={`${asset.code}:${asset.issuer ?? "native"}`}
                  className="break-words"
                >
                  <span className="font-medium text-ink">{asset.code}</span>
                  {": "}
                  {asset.deposit && asset.withdraw
                    ? "deposit + withdraw"
                    : asset.deposit
                      ? "deposit only"
                      : asset.withdraw
                        ? "withdraw only"
                        : "not currently offered"}
                  {asset.kycRequired === true
                    ? " · identity checks required"
                    : " · identity checks may apply"}
                  {asset.status && asset.status !== "live"
                    ? ` · status: ${asset.status}`
                    : ""}
                </li>
              ))}
            </ul>

            {row.reasons.map((reason) => (
              <p
                key={reason}
                role="note"
                className="mt-2 break-words text-xs text-danger"
              >
                {reason}
              </p>
            ))}
          </div>
        );
      })}
      <p className="text-xs text-dim">
        Anchors are listed without ranking or endorsement. Nyx never holds your funds or
        runs an anchor; each anchor runs its own site and handles its own identity checks.
      </p>
    </div>
  );
}
