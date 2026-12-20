// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
"use client";

import Link from "next/link";

import { ExternalLink } from "./ui/ExternalLink";

import { stellarConfig } from "../lib/stellar/config";
import { describeConnectivity } from "../lib/connectivity";
import { useConnectivity } from "./ConnectivityProvider";
import { SiteOrigin } from "./VerifySite";

/**
 * Always-visible network banner.
 *
 * A public testnet wallet gets opened by people who paste real secret keys and
 * expect real balances, so the network is stated on every screen — including
 * `/create` and `/unlock`, which is where the wrong key gets imported. This is
 * deliberately outside `WalletGate` so it also renders while locked.
 *
 * Connectivity state is announced politely (aria-live) without taking focus.
 * Probes pause while locked, so the banner says so instead of guessing.
 */
export function NetworkBanner() {
  const isTestnet = stellarConfig.name === "testnet";
  const { snapshot, active, checkNow } = useConnectivity();
  const stateLabel = describeConnectivity(snapshot);
  const stateTone =
    snapshot.state === "online"
      ? "text-success"
      : snapshot.state === "offline"
        ? "text-danger"
        : "text-ink";

  return (
    <div
      role="region"
      aria-label="Network notice"
      className={`border-b px-4 py-1.5 text-center text-xs ${
        isTestnet
          ? "border-blush-200 bg-blush-100 text-ink dark:text-ink-dark"
          : "border-danger/30 bg-danger/10 text-danger dark:text-danger-dark"
      }`}
    >
      <span className="font-semibold uppercase tracking-wide">{stellarConfig.name}</span>
      <span className="mx-2 text-dim dark:text-dim-dark" aria-hidden="true">
        ·
      </span>
      {isTestnet ? (
        <span>
          Funds here have no value. Never import a secret key that holds real assets.
        </span>
      ) : (
        <span>
          Real funds. Transactions are irreversible — double-check every address.
        </span>
      )}
      <span className="mx-2 text-dim dark:text-dim-dark" aria-hidden="true">
        ·
      </span>
      <SiteOrigin />
      <span className="mx-2 text-dim dark:text-dim-dark" aria-hidden="true">
        ·
      </span>
      <span
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={`font-semibold ${active ? stateTone : "text-dim"}`}
      >
        {active
          ? snapshot.probing
            ? "Checking…"
            : stateLabel
          : "Connectivity paused while locked"}
      </span>
      {active && (
        <>
          <span className="mx-2 text-dim" aria-hidden="true">
            ·
          </span>
          <button
            type="button"
            onClick={checkNow}
            disabled={snapshot.probing}
            className="font-medium text-blush-500 hover:text-blush-600 disabled:opacity-50"
          >
            {snapshot.probing ? "Checking…" : "Check again"}
          </button>
        </>
      )}
      <span className="mx-2 text-dim" aria-hidden="true">
        ·
      </span>
      <ExternalLink
        className="font-medium text-blush-500 hover:text-blush-600"
        href={stellarConfig.explorerBaseUrl}
      >
        Explorer
      </ExternalLink>
      {stellarConfig.friendbotUrl && (
        <>
          <span className="mx-2 text-dim dark:text-dim-dark" aria-hidden="true">
            ·
          </span>
          <ExternalLink
            className="font-medium text-blush-500 hover:text-blush-600"
            href={stellarConfig.friendbotUrl}
          >
            Friendbot
          </ExternalLink>
        </>
      )}
      <span className="mx-2 text-dim dark:text-dim-dark" aria-hidden="true">
        ·
      </span>
      <Link
        className="font-medium text-blush-700 underline underline-offset-2 hover:text-blush-600"
        href="/status"
      >
        Status
      </Link>
    </div>
  );
}
