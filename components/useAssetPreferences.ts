// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
import { useCallback, useMemo, useSyncExternalStore } from "react";

import { stellarConfig } from "../lib/stellar/config";
import {
  assetPreferenceStore,
  DEFAULT_ASSET_PREFERENCES,
  type AssetPreferences,
} from "../lib/assets/preferences";

/**
 * Asset display preferences for the current account and network. With no
 * account (locked) it returns defaults and ignores writes, so nothing is
 * ever stored under a missing or wrong key.
 */
export function useAssetPreferences(publicKey: string | null) {
  const ctx = useMemo(
    () => (publicKey ? { network: stellarConfig.name, publicKey } : null),
    [publicKey]
  );
  const prefs: AssetPreferences = useSyncExternalStore(
    assetPreferenceStore.subscribe,
    () => (ctx ? assetPreferenceStore.get(ctx) : DEFAULT_ASSET_PREFERENCES),
    () => DEFAULT_ASSET_PREFERENCES
  );
  const togglePin = useCallback(
    (assetKey: string) => {
      if (ctx) assetPreferenceStore.togglePin(ctx, assetKey);
    },
    [ctx]
  );
  const setHideZero = useCallback(
    (value: boolean) => {
      if (ctx) assetPreferenceStore.setHideZero(ctx, value);
    },
    [ctx]
  );
  return { prefs, togglePin, setHideZero };
}
