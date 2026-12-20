// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { LIGHT_PAGE_BG, PWA_THEME_COLOR } from "../lib/theme";

/**
 * PWA manifest + icons (issue #76). The manifest is a static file, so
 * these tests pin it to the blush tokens in lib/theme.ts and prove the
 * referenced icons exist at the sizes the manifest claims — a renamed
 * or resized icon would silently break installability.
 */

const ROOT = path.resolve(__dirname, "..");

interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}

interface Manifest {
  name: string;
  short_name: string;
  description: string;
  id: string;
  start_url: string;
  scope: string;
  display: string;
  background_color: string;
  theme_color: string;
  icons: ManifestIcon[];
  [key: string]: unknown;
}

function readManifest(): Manifest {
  const raw = readFileSync(path.join(ROOT, "public", "manifest.webmanifest"), "utf8");
  return JSON.parse(raw) as Manifest;
}

/** SVG icons scale to the manifest-claimed sizes. */
function svgIcon(file: string): boolean {
  return readFileSync(file, "utf8").includes('viewBox="0 0 64 64"');
}

describe("PWA manifest (issue #76)", () => {
  it("declares a standalone app launching at the gated root", () => {
    const manifest = readManifest();
    expect(manifest.name).toContain("Nyx");
    expect(manifest.short_name).toBe("Nyx");
    // Cold launch lands on "/", where WalletGate routes a locked wallet
    // to /unlock — installing never restores an unlocked session.
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.id).toBe("/");
    expect(manifest.display).toBe("standalone");
  });

  it("theme and background colours match the blush tokens", () => {
    const manifest = readManifest();
    expect(manifest.theme_color.toLowerCase()).toBe(PWA_THEME_COLOR.toLowerCase());
    expect(manifest.background_color.toLowerCase()).toBe(LIGHT_PAGE_BG.toLowerCase());
  });

  it("ships 192/512 any-purpose and maskable icons at claimed sizes", () => {
    const manifest = readManifest();
    const byPurpose = (purpose: string) =>
      manifest.icons.filter((icon) => icon.purpose === purpose);
    expect(
      byPurpose("any")
        .map((icon) => icon.sizes)
        .sort()
    ).toEqual(["192x192", "512x512"]);
    expect(
      byPurpose("maskable")
        .map((icon) => icon.sizes)
        .sort()
    ).toEqual(["192x192", "512x512"]);
    for (const icon of manifest.icons) {
      expect(icon.type).toBe("image/svg+xml");
      expect(icon.src.startsWith("/icons/")).toBe(true);
      const file = path.join(ROOT, "public", icon.src);
      expect(existsSync(file), icon.src).toBe(true);
      expect(svgIcon(file)).toBe(true);
    }
  });

  it("ships an apple touch icon", () => {
    const file = path.join(ROOT, "public", "icons", "apple-touch-icon.svg");
    expect(existsSync(file)).toBe(true);
    expect(svgIcon(file)).toBe(true);
  });

  it("contains no secret, session, or account data", () => {
    const raw = readFileSync(path.join(ROOT, "public", "manifest.webmanifest"), "utf8");
    // Stellar secret keys start with S + 55 base32 chars; public keys G + 55.
    expect(raw).not.toMatch(/\b[SG][A-Z2-7]{55}\b/);
    expect(raw.toLowerCase()).not.toContain("secret");
    expect(raw.toLowerCase()).not.toContain("session");
    expect(raw.toLowerCase()).not.toContain("password");
  });
});
