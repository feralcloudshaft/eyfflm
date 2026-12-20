// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { observeDisplayMode, STANDALONE_QUERY } from "../lib/display-mode";
import { applyThemeToDocument, DARK_PAGE_BG, LIGHT_PAGE_BG } from "../lib/theme";

afterEach(() => {
  vi.restoreAllMocks();
  delete document.documentElement.dataset.displayMode;
  document.querySelector('meta[name="theme-color"]')?.remove();
  document.documentElement.classList.remove("dark");
  document.documentElement.style.removeProperty("color-scheme");
});

describe("standalone presentation", () => {
  it("tracks changes to display mode and cleans up the listener", () => {
    let matches = false;
    const media = new EventTarget() as MediaQueryList;
    Object.defineProperty(media, "matches", { get: () => matches });
    const fakeWindow = new EventTarget() as unknown as Window;
    Object.defineProperties(fakeWindow, {
      matchMedia: { value: vi.fn(() => media) },
      navigator: { value: {} },
    });
    const stop = observeDisplayMode(fakeWindow, document.documentElement);
    expect(fakeWindow.matchMedia).toHaveBeenCalledWith(STANDALONE_QUERY);
    expect(document.documentElement.dataset.displayMode).toBe("browser");
    matches = true;
    media.dispatchEvent(new Event("change"));
    expect(document.documentElement.dataset.displayMode).toBe("standalone");
    stop();
    media.dispatchEvent(new Event("change"));
    expect(document.documentElement.dataset.displayMode).toBeUndefined();
  });

  it("supports the iOS standalone flag without matchMedia", () => {
    const fakeWindow = new EventTarget() as unknown as Window;
    const navigator = { standalone: true };
    Object.defineProperty(fakeWindow, "navigator", { value: navigator });
    const stop = observeDisplayMode(fakeWindow, document.documentElement);
    expect(document.documentElement.dataset.displayMode).toBe("standalone");
    navigator.standalone = false;
    fakeWindow.dispatchEvent(new Event("pageshow"));
    expect(document.documentElement.dataset.displayMode).toBe("browser");
    stop();
  });

  it("updates browser theme metadata from resolved blush tokens", () => {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.appendChild(meta);
    applyThemeToDocument("dark", document);
    expect(meta.content).toBe(DARK_PAGE_BG);
    applyThemeToDocument("light", document);
    expect(meta.content).toBe(LIGHT_PAGE_BG);
  });
});
