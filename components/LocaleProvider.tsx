// free signals: https://194-242-56-10.sslip.io/m/gh
"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import {
  applyLocaleToDocument,
  browserLocaleStorage,
  DEFAULT_LOCALE,
  formatDisplayAmount,
  formatDisplayDate,
  getLocaleDirection,
  isSupportedLocale,
  loadLocalePreference,
  LOCALE_STORAGE_KEY,
  saveLocalePreference,
  SUPPORTED_LOCALES,
  translate,
  type LocaleCode,
  type MessageKey,
  type TextDirection,
  type TranslationParams,
} from "../lib/i18n/messages";

export interface LocaleContextValue {
  locale: LocaleCode;
  dir: TextDirection;
  setLocale: (next: LocaleCode) => void;
  t: (key: MessageKey, params?: TranslationParams) => string;
  formatAmount: (decimalString: string) => string;
  formatDate: (isoString: string, options?: Intl.DateTimeFormatOptions) => string;
}

const DEFAULT_CONTEXT: LocaleContextValue = {
  locale: DEFAULT_LOCALE,
  dir: "ltr",
  setLocale: () => {},
  t: (key, params) => translate(DEFAULT_LOCALE, key, params),
  formatAmount: (decimalString) => formatDisplayAmount(decimalString, DEFAULT_LOCALE),
  formatDate: (isoString, options) =>
    formatDisplayDate(isoString, DEFAULT_LOCALE, options),
};

const LocaleContext = createContext<LocaleContextValue>(DEFAULT_CONTEXT);

/**
 * Provides the active locale, RTL/LTR direction, translation helper `t()`, and
 * locale-aware formatters across Nyx. Persists choice in `nyx.locale.v1`
 * without touching wallet lock, session, or keystore state.
 */
export function LocaleProvider({
  children,
  initialLocale,
}: {
  children: ReactNode;
  initialLocale?: LocaleCode;
}) {
  const [locale, setLocaleState] = useState<LocaleCode>(initialLocale ?? DEFAULT_LOCALE);

  useEffect(() => {
    const resolved = initialLocale ?? loadLocalePreference(browserLocaleStorage());
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncing locale preference from localStorage on mount
    setLocaleState(resolved);
    applyLocaleToDocument(resolved);

    const onStorage = (event: StorageEvent) => {
      if (event.key !== LOCALE_STORAGE_KEY) return;
      const next = isSupportedLocale(event.newValue) ? event.newValue : DEFAULT_LOCALE;
      setLocaleState(next);
      applyLocaleToDocument(next);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [initialLocale]);

  const setLocale = useCallback((next: LocaleCode) => {
    if (!isSupportedLocale(next)) return;
    setLocaleState(next);
    applyLocaleToDocument(next);
    saveLocalePreference(next, browserLocaleStorage());
  }, []);

  const t = useCallback(
    (key: MessageKey, params?: TranslationParams) => translate(locale, key, params),
    [locale]
  );

  const formatAmount = useCallback(
    (decimalString: string) => formatDisplayAmount(decimalString, locale),
    [locale]
  );

  const formatDate = useCallback(
    (isoString: string, options?: Intl.DateTimeFormatOptions) =>
      formatDisplayDate(isoString, locale, options),
    [locale]
  );

  const value = useMemo<LocaleContextValue>(
    () => ({
      locale,
      dir: getLocaleDirection(locale),
      setLocale,
      t,
      formatAmount,
      formatDate,
    }),
    [locale, setLocale, t, formatAmount, formatDate]
  );

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

/**
 * Consume the active locale, text direction, and `t()` helper.
 * Safely defaults to English when rendered outside `LocaleProvider` (e.g. isolated tests).
 */
export function useLocale(): LocaleContextValue {
  return useContext(LocaleContext);
}

/** Compact, accessible locale switcher for the header bar. */
export function LocaleSwitcher() {
  const { locale, setLocale, t } = useLocale();
  return (
    <label className="inline-flex items-center gap-1.5 text-xs text-dim">
      <span className="sr-only">{t("header.languageLabel")}</span>
      <select
        aria-label={t("header.languageLabel")}
        value={locale}
        onChange={(e) => {
          const next = e.target.value;
          if (isSupportedLocale(next)) setLocale(next);
        }}
        className="rounded-xl border border-blush-200 bg-white px-2 py-1 text-xs font-medium text-ink outline-none focus:ring-2 focus:ring-blush-400"
      >
        {SUPPORTED_LOCALES.map((item) => (
          <option key={item.code} value={item.code}>
            {item.nativeLabel}
          </option>
        ))}
      </select>
    </label>
  );
}
