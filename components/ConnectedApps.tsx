"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { Card, CardTitle } from "./ui/Card";
import { useWallet } from "./WalletProvider";
import { stellarConfig } from "../lib/stellar/config";
import {
  browserDappPermissionStorage,
  createDappPermissionStore,
  createDevFixtureGrants,
  isPunycodeOrigin,
  SCOPE_DESCRIPTIONS,
  type DappPermissionGrant,
  type DappPermissionStore,
} from "../lib/dapp/permissions";

export interface ConnectedAppsProps {
  /** Optional custom store (for tests or dev fixtures). */
  store?: DappPermissionStore;
  /** Optional account override (defaults to active unlocked account from useWallet). */
  account?: string | null;
  /** Optional network override (defaults to stellarConfig.name). */
  network?: string;
  /**
   * When true, shows a dev/test-only button to seed sample grants for UI review.
   * Always false by default — no grants are ever seeded automatically.
   */
  allowDevFixtures?: boolean;
  /** Optional clock override for deterministic expiry display in tests. */
  now?: () => number;
}

/** Stable default clock: a fresh arrow per render would recreate the
 * store and re-run the grants effect in an infinite render loop. */
const DEFAULT_NOW = () => Date.now();

function formatExpiry(expiresAt: number, nowMs: number): string {
  const remainingMs = Math.max(0, expiresAt - nowMs);
  const remainingMinutes = Math.ceil(remainingMs / 60_000);
  if (remainingMinutes < 60) {
    return `Expires in ${remainingMinutes}m`;
  }
  const remainingHours = Math.floor(remainingMinutes / 60);
  if (remainingHours < 24) {
    return `Expires in ${remainingHours}h`;
  }
  const remainingDays = Math.floor(remainingHours / 24);
  return `Expires in ${remainingDays}d`;
}

/**
 * Settings UI prototype for inspecting and revoking origin-scoped dApp
 * permissions (issue #66, ADR 0003).
 *
 * No live dApp provider exists yet; this component manages only local grant
 * records and never touches key material or signing.
 */
export function ConnectedApps({
  store: storeProp,
  account: accountProp,
  network: networkProp,
  allowDevFixtures = false,
  now = DEFAULT_NOW,
}: ConnectedAppsProps = {}) {
  const wallet = useWallet();
  const activeAccount = accountProp !== undefined ? accountProp : wallet.publicKey;
  const activeNetwork = networkProp ?? stellarConfig.name;

  const store = useMemo(
    () => storeProp ?? createDappPermissionStore(browserDappPermissionStorage(), { now }),
    [storeProp, now]
  );

  const [grants, setGrants] = useState<DappPermissionGrant[]>([]);
  const [announcement, setAnnouncement] = useState("");

  const refreshGrants = useCallback(() => {
    if (!activeAccount) {
      setGrants([]);
      return;
    }
    setGrants(store.list({ account: activeAccount, network: activeNetwork }));
  }, [store, activeAccount, activeNetwork]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncing local permission store on mount / account change
    refreshGrants();
  }, [refreshGrants]);

  const handleRevoke = (origin: string) => {
    if (!activeAccount) return;
    const removed = store.revoke({
      origin,
      account: activeAccount,
      network: activeNetwork,
    });
    refreshGrants();
    if (removed) {
      setAnnouncement(`Revoked permissions for ${origin}.`);
    }
  };

  const handleRevokeAll = () => {
    if (!activeAccount) return;
    const count = store.revokeAll({
      account: activeAccount,
      network: activeNetwork,
    });
    refreshGrants();
    if (count > 0) {
      setAnnouncement(
        `Revoked all ${count} connected ${count === 1 ? "app" : "apps"} for this account.`
      );
    }
  };

  const handleSeedFixtures = () => {
    if (!allowDevFixtures || !activeAccount) return;
    for (const fixture of createDevFixtureGrants(activeAccount, activeNetwork)) {
      store.grant(fixture);
    }
    refreshGrants();
    setAnnouncement("Loaded sample dev fixture grants.");
  };

  if (!activeAccount) return null;

  const nowMs = now();

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>Connected apps</CardTitle>
        <Badge tone="neutral">Preview · no live provider</Badge>
      </div>
      <p className="mt-1 text-sm text-dim">
        Permissions are bound to this account and network ({activeNetwork}) and expire
        automatically. No dApp can connect to Nyx yet; every future signature will still
        require your explicit approval.
      </p>

      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>

      {grants.length === 0 ? (
        <div className="mt-4 rounded-xl border border-blush-200 bg-blush-50/50 p-4 text-center">
          <p className="text-sm font-medium text-ink">No connected apps</p>
          <p className="mt-1 text-xs text-dim">
            No websites have active permissions for this account on {activeNetwork}.
          </p>
          {allowDevFixtures && (
            <div className="mt-3">
              <Button variant="secondary" type="button" onClick={handleSeedFixtures}>
                Load dev fixtures
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="mt-4 flex flex-col gap-3">
          <ul className="divide-y divide-blush-200 rounded-xl border border-blush-200 bg-white">
            {grants.map((grant) => {
              const punycode = isPunycodeOrigin(grant.origin);
              return (
                <li
                  key={`${grant.origin}|${grant.account}|${grant.network}`}
                  className="flex flex-col gap-3 p-3 sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="break-all font-mono text-sm font-medium text-ink">
                        {grant.origin}
                      </p>
                      {punycode && <Badge tone="danger">Punycode (IDN) origin</Badge>}
                      <Badge tone="neutral">{formatExpiry(grant.expiresAt, nowMs)}</Badge>
                    </div>
                    <ul className="mt-2 flex flex-col gap-1.5">
                      {grant.scopes.map((scope) => {
                        const info = SCOPE_DESCRIPTIONS[scope];
                        return (
                          <li key={scope} className="text-xs">
                            <span className="font-medium text-ink">{info.label}:</span>{" "}
                            <span className="text-dim">{info.summary}</span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>

                  <div className="shrink-0">
                    <Button
                      variant="danger"
                      type="button"
                      aria-label={`Revoke ${grant.origin}`}
                      onClick={() => handleRevoke(grant.origin)}
                    >
                      Revoke
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>

          {grants.length > 1 && (
            <div className="flex justify-end">
              <Button variant="secondary" type="button" onClick={handleRevokeAll}>
                Revoke all
              </Button>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
