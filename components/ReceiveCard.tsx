// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { QRCodeSVG } from "qrcode.react";

import { Card, CardTitle } from "./ui/Card";
import { Button } from "./ui/Button";
import { CopyButton } from "./ui/CopyButton";
import { ExternalLink } from "./ui/ExternalLink";
import { useLocale } from "./LocaleProvider";
import { useWallet } from "./WalletProvider";
import { AddressFingerprint } from "./AddressFingerprint";
import { useConnectivity } from "./ConnectivityProvider";
import { stellarConfig, explorerAccountUrl } from "../lib/stellar/config";
import { BRAND_ROSE, SURFACE_WHITE } from "../lib/theme";
import { addressFingerprint, copyText } from "../lib/clipboard";
import { friendlyErrorMessage } from "../lib/errors";
import { deriveAccountLifecycle } from "../lib/stellar/lifecycle";
import { ESTIMATED_BASE_RESERVE_STROOPS } from "../lib/stellar/reserves";

/**
 * Receive screen: public key, copy button, and a QR code in the brand rose
 * on white. Only Stellar-network assets should ever be sent to this address.
 */
export function ReceiveCard() {
  const { t, dir, formatAmount } = useLocale();
  const { publicKey, accountLabel, notFunded, balances, reserve, refresh, status } =
    useWallet();
  const { snapshot } = useConnectivity();
  const [copied, setCopied] = useState(false);
  const [canShare, setCanShare] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const qrContainer = useRef<HTMLDivElement>(null);
  // Merged-while-viewing detection for this view (see lifecycle.ts).
  const [wasFunded, setWasFunded] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initialize browser-only share capability after hydration
    setCanShare(typeof navigator.share === "function");
  }, []);

  useEffect(() => {
    if (!notFunded && (reserve !== null || balances.length > 0)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- recording observed funded state for merged detection
      setWasFunded(true);
    }
  }, [notFunded, reserve, balances.length]);

  if (!publicKey) return null; // pre-unlock render; the gate routes locked sessions away

  const lifecycle = deriveAccountLifecycle({
    notFunded,
    accountKnown: reserve !== null || balances.length > 0,
    previouslyFunded: wasFunded,
    balances,
    reserve,
    baseReserveStroops:
      reserve?.breakdown?.baseReserveStroops ?? ESTIMATED_BASE_RESERVE_STROOPS,
    baseReserveEstimated: reserve ? reserve.estimated : true,
    networkName: stellarConfig.name,
    friendbotAvailable: Boolean(stellarConfig.friendbotUrl),
  });
  const showLifecycle =
    lifecycle.state === "unfunded" || lifecycle.state === "merged-closed";

  const copy = async () => {
    setCopyError(null);
    try {
      const result = await copyText(publicKey);
      if (result.status !== "copied") throw new Error("copy failed");
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      console.error(friendlyErrorMessage(e));
      setCopyError(
        "Could not copy the address. Check clipboard permissions and copy it manually."
      );
    }
  };

  const share = async () => {
    if (typeof navigator.share !== "function") {
      await copy();
      return;
    }

    try {
      await navigator.share({
        title: `Receive on ${stellarConfig.name}`,
        text: `Send Stellar assets to this ${stellarConfig.name} address: ${publicKey}`,
      });
    } catch {
      await copy();
    }
  };

  const downloadQr = async () => {
    setDownloadError(null);
    try {
      const qr = qrContainer.current?.querySelector("svg");
      if (!qr) throw new Error("The QR code is not available to download.");
      if (
        typeof HTMLCanvasElement.prototype.toBlob !== "function" ||
        typeof URL.createObjectURL !== "function"
      ) {
        throw new Error("PNG downloads are not supported by this browser.");
      }

      const qrCopy = qr.cloneNode(true) as SVGSVGElement;
      qrCopy.setAttribute("x", "60");
      qrCopy.setAttribute("y", "60");
      qrCopy.setAttribute("width", "600");
      qrCopy.setAttribute("height", "600");
      const qrMarkup = new XMLSerializer().serializeToString(qrCopy);
      const escapeXml = (text: string) =>
        text.replace(/[<>&"']/g, (character) => {
          const entities: Record<string, string> = {
            "<": "&lt;",
            ">": "&gt;",
            "&": "&amp;",
            '"': "&quot;",
            "'": "&apos;",
          };
          return entities[character];
        });
      const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="760" viewBox="0 0 720 760"><rect width="720" height="760" fill="${SURFACE_WHITE}"/><text x="360" y="40" text-anchor="middle" font-family="sans-serif" font-size="24" font-weight="700" fill="${BRAND_ROSE}">Receive on ${escapeXml(stellarConfig.name)}</text>${qrMarkup}<text x="360" y="710" text-anchor="middle" font-family="monospace" font-size="16" fill="${BRAND_ROSE}">${escapeXml(publicKey)}</text></svg>`;
      const svgUrl = URL.createObjectURL(
        new Blob([svgMarkup], { type: "image/svg+xml;charset=utf-8" })
      );

      let png: Blob;
      try {
        const image = new Image();
        await new Promise<void>((resolve, reject) => {
          image.onload = () => resolve();
          image.onerror = () => reject(new Error("Could not render the QR image."));
          image.src = svgUrl;
        });

        const canvas = document.createElement("canvas");
        canvas.width = 720;
        canvas.height = 760;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("PNG downloads are not supported by this browser.");
        context.drawImage(image, 0, 0);
        png = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob(
            (blob) =>
              blob
                ? resolve(blob)
                : reject(new Error("The browser could not create the PNG image.")),
            "image/png"
          );
        });
      } finally {
        URL.revokeObjectURL(svgUrl);
      }

      const pngUrl = URL.createObjectURL(png);
      const link = document.createElement("a");
      link.href = pngUrl;
      link.download = `nyx-${stellarConfig.name}-${publicKey.slice(-6).toLowerCase()}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(pngUrl), 1000);
    } catch (error) {
      setDownloadError(
        error instanceof Error ? error.message : friendlyErrorMessage(error)
      );
    }
  };

  const arrow = dir === "rtl" ? "←" : "→";

  return (
    <Card className="mx-auto max-w-md text-center">
      <CardTitle>{t("receive.title", { network: stellarConfig.name })}</CardTitle>
      {showLifecycle && (
        <div
          className="mb-4 rounded-xl border border-blush-200 bg-blush-50 dark:border-blush-800 dark:bg-blush-900 px-4 py-3 text-start"
          role={lifecycle.state === "merged-closed" ? "alert" : "status"}
        >
          <p className="text-sm font-medium text-ink dark:text-ink-dark">{lifecycle.headline}</p>
          <p className="mt-1 text-sm text-dim dark:text-dim-dark">{lifecycle.description}</p>
          <p className="mt-1 text-sm text-dim dark:text-dim-dark">{lifecycle.action}</p>
          {lifecycle.minimumStartingBalance && (
            <p className="mt-2 text-xs text-dim dark:text-dim-dark">
              {t("receive.minStartingBalance", {
                minimum: formatAmount(lifecycle.minimumStartingBalance),
                baseReserve: formatAmount(lifecycle.baseReserve ?? "0.5"),
                estimatedSuffix: lifecycle.estimatedReserve
                  ? t("receive.estimatedSuffix")
                  : "",
              })}
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-4">
            <button
              type="button"
              disabled={status === "loading"}
              onClick={() => void refresh()}
              className="text-sm font-medium text-blush-500 hover:text-blush-600 disabled:opacity-50"
            >
              {t("receive.refresh")}
            </button>
            {stellarConfig.friendbotUrl && lifecycle.state === "unfunded" && (
              <Link
                href="/"
                className="text-sm font-medium text-blush-500 hover:text-blush-600"
              >
                {t("receive.fundWithFriendbot")}
              </Link>
            )}
          </div>
        </div>
      )}
      <div
        ref={qrContainer}
        className="mx-auto w-fit rounded-xl border border-blush-200 bg-white p-4"
      >
        <QRCodeSVG
          value={publicKey}
          size={180}
          bgColor={SURFACE_WHITE}
          fgColor={BRAND_ROSE}
          level="M"
        />
      </div>
      {accountLabel && (
        <p className="mb-1 text-sm font-semibold text-ink dark:text-ink-dark">{accountLabel}</p>
      )}
      <p className="mt-4 break-all font-mono text-xs text-ink dark:text-ink-dark">{publicKey}</p>
      <AddressFingerprint address={publicKey} className="mt-4 text-left" />
      <p className="mt-3 text-xs text-dim dark:text-dim-dark">
        Verify fingerprint{" "}
        <span className="font-mono font-semibold text-ink dark:text-ink-dark">
          {addressFingerprint(publicKey)}
        </span>{" "}
        after pasting — if it differs, something swapped your clipboard.
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-3">
        <CopyButton value={publicKey} label={t("receive.copyAddress")} copiedLabel={t("receive.copied")} />
        <Button variant="secondary" onClick={() => void share()}>
          {copied ? "Copied!" : canShare ? "Share address" : "Copy to share"}
        </Button>
        <Button variant="secondary" onClick={() => void downloadQr()}>
          Download QR as PNG
        </Button>
        <ExternalLink
          href={explorerAccountUrl(publicKey)}
          className="flex items-center text-sm font-medium text-blush-500 hover:text-blush-600"
        >
          {t("receive.viewAccount")} {arrow}
        </ExternalLink>
      </div>
      {downloadError && (
        <p className="mt-3 text-sm text-danger" role="alert">
          {downloadError}
        </p>
      )}
      {copyError && (
        <p className="mt-3 text-sm text-danger" role="alert">
          {copyError}
        </p>
      )}
      <p className="mt-2 text-xs text-dim dark:text-dim-dark">
        Nyx tries to clear the copied address after 60 seconds if your
        clipboard still holds it and your browser allows checking. Clipboard
        managers and sync to other devices may keep their own copy, so
        clearing is best-effort, not guaranteed.
      </p>
      {snapshot.state === "offline" && (
        <p
          role="status"
          aria-live="polite"
          className="mt-4 rounded-xl border border-blush-200 px-4 py-3 text-xs text-dim"
        >
          You are offline. Your address and QR code still work, and you can share them now
          — the funds will show once you are back online.
        </p>
      )}
      <p className="mt-5 rounded-xl bg-blush-100 px-4 py-3 text-xs text-ink">
        {t("receive.stellarOnlyWarning")}
      </p>
    </Card>
  );
}
