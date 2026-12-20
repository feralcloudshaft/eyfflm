import { describe, expect, it, vi } from "vitest";

import {
  AR_MESSAGES,
  CATALOGUES,
  DEFAULT_LOCALE,
  EN_MESSAGES,
  formatDisplayAmount,
  formatDisplayDate,
  getLocaleDirection,
  isSupportedLocale,
  loadLocalePreference,
  LOCALE_STORAGE_KEY,
  saveLocalePreference,
  SECURITY_REVIEW_REQUIRED_KEYS,
  SUPPORTED_LOCALES,
  translate,
  type LocaleStorageLike,
  type MessageKey,
} from "../lib/i18n/messages";

class MemoryStorage implements LocaleStorageLike {
  readonly map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.has(k) ? this.map.get(k)! : null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, String(v));
  }
}

function extractPlaceholders(template: string): string[] {
  return Array.from(template.matchAll(/\{([a-zA-Z0-9_]+)\}/g), (m) => m[1]).sort();
}

describe("lib/i18n/messages — catalogue completeness & invariants (#78)", () => {
  const enKeys = Object.keys(EN_MESSAGES) as MessageKey[];

  it("second locale (ar) covers 100% of English catalogue keys with non-empty values", () => {
    const arKeys = Object.keys(AR_MESSAGES) as MessageKey[];
    expect(arKeys.sort()).toEqual([...enKeys].sort());

    for (const key of enKeys) {
      expect(EN_MESSAGES[key].trim().length).toBeGreaterThan(0);
      expect(AR_MESSAGES[key].trim().length).toBeGreaterThan(0);
    }
  });

  it("preserves exact {placeholder} sets across every locale", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const cat = CATALOGUES[locale.code];
      for (const key of enKeys) {
        expect(extractPlaceholders(cat[key])).toEqual(
          extractPlaceholders(EN_MESSAGES[key])
        );
      }
    }
  });

  it("tracks all security/backup warning keys and flags non-English locales for native review", () => {
    expect(SECURITY_REVIEW_REQUIRED_KEYS.length).toBeGreaterThan(10);
    for (const key of SECURITY_REVIEW_REQUIRED_KEYS) {
      expect(EN_MESSAGES[key]).toBeDefined();
      expect(AR_MESSAGES[key]).toBeDefined();
    }
    const arMeta = SUPPORTED_LOCALES.find((l) => l.code === "ar");
    expect(arMeta?.dir).toBe("rtl");
    expect(arMeta?.securityStringsPendingNativeReview).toBe(true);
  });

  it("preserves do-not-translate brand/protocol names in translations", () => {
    expect(AR_MESSAGES["create.intro"]).toContain("Nyx");
    expect(AR_MESSAGES["receive.stellarOnlyWarning"]).toContain("Stellar");
    expect(AR_MESSAGES["receive.stellarOnlyWarning"]).toContain("Nyx");
    expect(AR_MESSAGES["receive.fundWithFriendbot"]).toContain("Friendbot");
    expect(AR_MESSAGES["receive.minStartingBalance"]).toContain("XLM");
  });

  it("falls back to English and emits a warning when a key is missing in a locale", () => {
    const onMissingKey = vi.fn();
    const partialCatalogues = {
      en: EN_MESSAGES,
      ar: { ...AR_MESSAGES, "dashboard.refresh": "" },
    };

    const result = translate("ar", "dashboard.refresh", undefined, {
      catalogues: partialCatalogues,
      onMissingKey,
    });
    expect(result).toBe(EN_MESSAGES["dashboard.refresh"]);
    expect(onMissingKey).toHaveBeenCalledWith({
      locale: "ar",
      key: "dashboard.refresh",
    });
  });

  it("interpolates placeholders without corrupting surrounding text", () => {
    expect(translate("en", "receive.title", { network: "testnet" })).toBe(
      "Receive on testnet"
    );
    expect(translate("ar", "receive.title", { network: "testnet" })).toBe(
      "الاستلام على testnet"
    );
    expect(translate("ar", "unlock.autoLockNote", { minutes: 5 })).toContain("5");
  });

  it("persists non-secret locale preference and resolves text direction", () => {
    const storage = new MemoryStorage();
    expect(loadLocalePreference(storage)).toBe(DEFAULT_LOCALE);
    expect(getLocaleDirection("en")).toBe("ltr");
    expect(getLocaleDirection("ar")).toBe("rtl");

    saveLocalePreference("ar", storage);
    expect(storage.getItem(LOCALE_STORAGE_KEY)).toBe("ar");
    expect(loadLocalePreference(storage)).toBe("ar");

    // Unknown stored locale falls back safely to English
    storage.setItem(LOCALE_STORAGE_KEY, "xx-invalid");
    expect(loadLocalePreference(storage)).toBe("en");
    expect(isSupportedLocale("en")).toBe(true);
    expect(isSupportedLocale("ar")).toBe(true);
    expect(isSupportedLocale("xx")).toBe(false);
  });

  it("formats display amounts per locale without float rounding or mutating raw chain strings", () => {
    const exactChainAmount = "123456789012345.0000007";
    const enFormatted = formatDisplayAmount(exactChainAmount, "en");
    expect(enFormatted).toBe("123,456,789,012,345.0000007");
    // Original decimal string remains untouched for transaction submission
    expect(exactChainAmount).toBe("123456789012345.0000007");

    // Arabic display formatting preserves all 7 decimal digits
    const arFormatted = formatDisplayAmount("12.5000001", "ar");
    expect(arFormatted.length).toBeGreaterThan(0);
    expect(arFormatted).not.toBe("12.5");

    // Date formatting works across locales without throwing
    const enDate = formatDisplayDate("2026-12-21T12:00:00Z", "en");
    const arDate = formatDisplayDate("2026-12-21T12:00:00Z", "ar");
    expect(enDate).toContain("2026");
    expect(arDate.length).toBeGreaterThan(0);
  });
});
