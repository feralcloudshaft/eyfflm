/**
 * The single source of truth for brand colors in non-Tailwind contexts
 * (canvas/SVG props like the QR code) and client-side theme preference state.
 * Hex values must stay in sync with `tailwind.config.ts`; components must not
 * invent new hex values.
 */
export const BRAND_ROSE = "#D9606F"; // blush-500
export const SURFACE_WHITE = "#FFFFFF";
/** Light page background (blush-50); PWA manifest background_color (#76). */
export const LIGHT_PAGE_BG = "#FFFBFB";
/** Dark page background (blush-950); dark viewport theme-color (#76). */
export const DARK_PAGE_BG = "#161012";
/**
 * PWA manifest theme_color (#76): the blush-500 brand accent, matching
 * `theme_color` in public/manifest.webmanifest (a static file, so the
 * value is duplicated there and pinned by tests/pwa-manifest.test.ts).
 */
export const PWA_THEME_COLOR = BRAND_ROSE;

export const THEME_STORAGE_KEY = "nyx.theme.v1";

export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

/**
 * Parse a raw stored preference. Defaults to `"light"` when unset or invalid
 * so existing users keep the light appearance unless they choose dark/system.
 */
export function parseThemePreference(raw: string | null | undefined): ThemePreference {
  if (raw === "dark" || raw === "system" || raw === "light") {
    return raw;
  }
  return "light";
}

export function resolveTheme(
  preference: ThemePreference,
  prefersDark: boolean
): ResolvedTheme {
  if (preference === "dark") return "dark";
  if (preference === "system") return prefersDark ? "dark" : "light";
  return "light";
}

export function readThemePreference(
  storage?: Pick<Storage, "getItem"> | null
): ThemePreference {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    if (!target) return "light";
    return parseThemePreference(target.getItem(THEME_STORAGE_KEY));
  } catch {
    return "light";
  }
}

export function writeThemePreference(
  preference: ThemePreference,
  storage?: Pick<Storage, "setItem"> | null
): void {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    target?.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Storage unavailable (private mode / blocked); keep in-memory state working.
  }
}

export function applyThemeToDocument(
  resolved: ResolvedTheme,
  doc?: Pick<Document, "documentElement"> & Partial<Pick<Document, "querySelector">>
): void {
  const root =
    doc?.documentElement ??
    (typeof document !== "undefined" ? document.documentElement : null);
  if (!root) return;
  if (resolved === "dark") {
    root.classList.add("dark");
    root.style.colorScheme = "dark";
  } else {
    root.classList.remove("dark");
    root.style.colorScheme = "light";
  }
  const target = doc ?? (typeof document !== "undefined" ? document : undefined);
  target?.querySelector?.('meta[name="theme-color"]')?.setAttribute(
    "content",
    resolved === "dark" ? DARK_PAGE_BG : LIGHT_PAGE_BG
  );
}

/**
 * Synchronous pre-paint script run in `<head>` before React hydration to prevent
 * a flash of the wrong theme on reload.
 */
export const THEME_INIT_SCRIPT = `(function(){try{var p=localStorage.getItem("${THEME_STORAGE_KEY}");var d=p==="dark"||(p==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches);var r=document.documentElement;if(d){r.classList.add("dark");r.style.colorScheme="dark";}else{r.classList.remove("dark");r.style.colorScheme="light";}var m=document.querySelector?.(\'meta[name="theme-color"]\');if(m)m.setAttribute("content",d?"${DARK_PAGE_BG}":"${LIGHT_PAGE_BG}");}catch(e){}})();`;

const listeners = new Set<() => void>();
let inMemoryPreference: ThemePreference | null = null;
let initializedMediaListener = false;

function getSystemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function ensureGlobalListeners(): void {
  if (initializedMediaListener || typeof window === "undefined") return;
  initializedMediaListener = true;

  if (typeof window.matchMedia === "function") {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onSystemChange = () => {
      const current = getThemePreferenceSnapshot();
      if (current === "system") {
        applyThemeToDocument(resolveTheme("system", mq.matches));
        for (const listener of listeners) listener();
      }
    };
    mq.addEventListener("change", onSystemChange);
  }

  window.addEventListener("storage", (event) => {
    if (event.key !== THEME_STORAGE_KEY) return;
    inMemoryPreference = parseThemePreference(event.newValue);
    applyThemeToDocument(resolveTheme(inMemoryPreference, getSystemPrefersDark()));
    for (const listener of listeners) listener();
  });
}

export function getThemePreferenceSnapshot(): ThemePreference {
  if (inMemoryPreference !== null) return inMemoryPreference;
  return readThemePreference();
}

export function subscribeToTheme(listener: () => void): () => void {
  ensureGlobalListeners();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setThemePreference(preference: ThemePreference): void {
  inMemoryPreference = preference;
  writeThemePreference(preference);
  applyThemeToDocument(resolveTheme(preference, getSystemPrefersDark()));
  for (const listener of listeners) listener();
}
