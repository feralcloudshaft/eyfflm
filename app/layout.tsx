// free signals: https://194-242-56-10.sslip.io/m/gh
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Inter } from "next/font/google";

import "./globals.css";
import { BottomNav } from "../components/BottomNav";
import { ConnectivityProvider } from "../components/ConnectivityProvider";
import { AutoLockWarning } from "../components/AutoLockWarning";
import { Header } from "../components/Header";
import { LocaleProvider } from "../components/LocaleProvider";
import { InstallPrompt } from "../components/InstallPrompt";
import { NetworkBanner } from "../components/NetworkBanner";
import { WalletGate } from "../components/WalletGate";
import { WalletProvider } from "../components/WalletProvider";
import { DISPLAY_PREFERENCES_SCRIPT } from "../lib/display-preferences";
import { LOCALE_PREFERENCE_SCRIPT } from "../lib/i18n/messages";
import { LIGHT_PAGE_BG, THEME_INIT_SCRIPT } from "../lib/theme";
import { DisplayModePresentation } from "../components/DisplayModePresentation";

// Fill the installed viewport; CSS reserves the device safe areas.
export const viewport: Viewport = {
  viewportFit: "cover",
  // The theme bootstrap and client theme preference keep this token in sync.
  // The manifest theme_color remains the blush-500 brand accent (#76).
  themeColor: LIGHT_PAGE_BG,
};

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });

/**
 * The commit this build came from. Read as a literal so Next inlines it into
 * the bundle; set by the Netlify build command, "local" elsewhere.
 */
const BUILD_COMMIT = process.env.NEXT_PUBLIC_COMMIT_SHA ?? "local";

export const metadata: Metadata = {
  title: "Nyx — Stellar wallet",
  description:
    "A soft, clean Stellar wallet: send and receive XLM and custom assets on testnet.",
  applicationName: "Nyx",
  // Installable PWA (#76): static manifest + icons in public/. No service
  // worker is registered, so nothing is cached for offline use and an
  // installed launch lands on "/" behind the normal WalletGate.
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "Nyx",
    statusBarStyle: "default",
  },
  icons: {
    icon: [
      { url: "/icons/icon-192.svg", sizes: "192x192", type: "image/svg+xml" },
      { url: "/icons/icon-512.svg", sizes: "512x512", type: "image/svg+xml" },
    ],
    apple: [
      {
        url: "/icons/apple-touch-icon.svg",
        sizes: "180x180",
        type: "image/svg+xml",
      },
    ],
  },
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" className={inter.variable} suppressHydrationWarning>
      <head>
        {/* Applies saved text size/density and locale/dir before first paint. */}
        <script dangerouslySetInnerHTML={{ __html: DISPLAY_PREFERENCES_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: LOCALE_PREFERENCE_SCRIPT }} />
      </head>
      <body className="nyx-viewport flex min-h-screen flex-col font-sans">
        <DisplayModePresentation />
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 nyx-skip-link focus:z-50 focus:rounded-xl focus:bg-blush-600 focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-white"
        >
          Skip to main content
        </a>
        <LocaleProvider>
        <WalletProvider>
          <ConnectivityProvider>
            {/* Outside the gate: the network must be visible even while locked
              and on /create, where a key gets imported. */}
            <NetworkBanner />
            <AutoLockWarning />
            {/* Captures beforeinstallprompt wherever it fires; only ever
              shown on the unlocked dashboard, never on create/unlock/send. */}
            <InstallPrompt />
            <WalletGate>
              <Header />
              <main
                id="main-content"
                tabIndex={-1}
                className="nyx-main mx-auto w-full min-w-0 max-w-3xl px-4 pt-8 focus:outline-none"
              >
                {children}
              </main>
              <BottomNav />
            </WalletGate>
          </ConnectivityProvider>
        </WalletProvider>
        </LocaleProvider>
        <footer className="nyx-footer mx-auto mt-auto w-full max-w-3xl px-4 text-center text-xs text-dim">
          Nyx · {process.env.NEXT_PUBLIC_STELLAR_NETWORK ?? "testnet"} · build{" "}
          <span className="font-mono">{BUILD_COMMIT}</span> ·{" "}
          <a className="underline hover:text-ink" href="/status">
            status
          </a>
        </footer>
      </body>
    </html>
  );
}
