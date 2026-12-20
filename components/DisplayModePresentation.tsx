// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
"use client";

import { useEffect } from "react";
import { observeDisplayMode } from "../lib/display-mode";
import {
  applyThemeToDocument,
  getThemePreferenceSnapshot,
  resolveTheme,
  subscribeToTheme,
} from "../lib/theme";

/** Presentation only: no wallet, route, session or storage writes. */
export function DisplayModePresentation() {
  useEffect(() => {
    const stopDisplay = observeDisplayMode(window, document.documentElement);
    const syncTheme = () =>
      applyThemeToDocument(
        resolveTheme(
          getThemePreferenceSnapshot(),
          typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-color-scheme: dark)").matches
        )
      );
    // The head script handles first paint when metadata is already available.
    // Sync again after hydration, including changes while on public pages.
    syncTheme();
    const stopTheme = subscribeToTheme(syncTheme);
    return () => {
      stopDisplay();
      stopTheme();
    };
  }, []);
  return null;
}
