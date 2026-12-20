// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  INSTALL_PROMPT_DISMISSED_KEY,
  InstallPrompt,
  isInstallPromptPathAllowed,
  isIosDevice,
  isStandaloneDisplay,
} from "../../components/InstallPrompt";
import { createHarness, click, flush, type Harness } from "./helpers";

/**
 * Install prompt (issue #76): shown only when installable (or iOS manual
 * guidance), only on the unlocked dashboard, dismissal remembered, and
 * never on create/unlock/send or while locked.
 */

let pathname = "/";
let walletStatus = "unlocked";

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
}));

vi.mock("../../components/WalletProvider", () => ({
  useWallet: () => ({ walletStatus }),
}));

const CHROME_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36";
const IOS_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

let h: Harness;
let standaloneMatches = false;

function setUserAgent(ua: string, platform = "Linux armv8l", touch = 5) {
  Object.defineProperty(window.navigator, "userAgent", {
    value: ua,
    configurable: true,
  });
  Object.defineProperty(window.navigator, "platform", {
    value: platform,
    configurable: true,
  });
  Object.defineProperty(window.navigator, "maxTouchPoints", {
    value: touch,
    configurable: true,
  });
}

function fireBeforeInstallPrompt(outcome: "accepted" | "dismissed") {
  const event = new Event("beforeinstallprompt", { cancelable: true });
  const prompt = vi.fn(async () => undefined);
  Object.defineProperty(event, "prompt", { value: prompt });
  Object.defineProperty(event, "userChoice", {
    value: Promise.resolve({ outcome }),
  });
  return { event, prompt };
}

async function dispatch(event: Event) {
  await act(async () => {
    window.dispatchEvent(event);
  });
  await flush();
}

beforeEach(() => {
  pathname = "/";
  walletStatus = "unlocked";
  standaloneMatches = false;
  window.localStorage.clear();
  setUserAgent(CHROME_UA);
  Object.defineProperty(window.navigator, "standalone", {
    value: undefined,
    configurable: true,
  });
  window.matchMedia = vi.fn(
    (query: string) =>
      ({
        matches: query === "(display-mode: standalone)" && standaloneMatches,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }) as unknown as MediaQueryList
  );
  h = createHarness();
});

afterEach(async () => {
  await h.unmount();
  vi.restoreAllMocks();
});

describe("install prompt helpers", () => {
  it("allows only the dashboard path", () => {
    expect(isInstallPromptPathAllowed("/")).toBe(true);
    for (const path of ["/create", "/unlock", "/send", "/receive", "/status"]) {
      expect(isInstallPromptPathAllowed(path)).toBe(false);
    }
    expect(isInstallPromptPathAllowed(null)).toBe(false);
  });

  it("detects iOS including iPadOS desktop UA", () => {
    expect(isIosDevice(IOS_UA, "iPhone", 5)).toBe(true);
    expect(isIosDevice("Mozilla/5.0 (Macintosh)", "MacIntel", 5)).toBe(true);
    expect(isIosDevice("Mozilla/5.0 (Macintosh)", "MacIntel", 0)).toBe(false);
    expect(isIosDevice(CHROME_UA, "Linux armv8l", 5)).toBe(false);
  });

  it("detects standalone display", () => {
    expect(isStandaloneDisplay(() => ({ matches: true }), undefined)).toBe(true);
    expect(isStandaloneDisplay(() => ({ matches: false }), true)).toBe(true);
    expect(isStandaloneDisplay(() => ({ matches: false }), false)).toBe(false);
    expect(isStandaloneDisplay(undefined, undefined)).toBe(false);
  });
});

describe("InstallPrompt", () => {
  it("shows nothing when not installable on a non-iOS browser", async () => {
    await h.render(<InstallPrompt />);
    expect(h.text()).not.toContain("Install Nyx");
  });

  it("offers install on the unlocked dashboard and runs the native prompt", async () => {
    await h.render(<InstallPrompt />);
    const { event, prompt } = fireBeforeInstallPrompt("accepted");
    await dispatch(event);
    expect(h.text()).toContain("Install Nyx");
    expect(h.text()).toContain("still starts locked");
    await click(h.button("Install"));
    await flush();
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(h.text()).not.toContain("Install Nyx");
  });

  it("never shows on create, unlock, or send, even when installable", async () => {
    await h.render(<InstallPrompt />);
    const { event } = fireBeforeInstallPrompt("accepted");
    await dispatch(event);
    for (const path of ["/create", "/unlock", "/send"]) {
      pathname = path;
      await h.render(<InstallPrompt />);
      expect(h.text()).not.toContain("Install Nyx");
    }
    pathname = "/";
    await h.render(<InstallPrompt />);
    expect(h.text()).toContain("Install Nyx");
  });

  it("never shows while locked", async () => {
    walletStatus = "locked";
    await h.render(<InstallPrompt />);
    const { event } = fireBeforeInstallPrompt("accepted");
    await dispatch(event);
    expect(h.text()).not.toContain("Install Nyx");
  });

  it("dismissal is remembered across remounts and stores only a flag", async () => {
    await h.render(<InstallPrompt />);
    const { event } = fireBeforeInstallPrompt("accepted");
    await dispatch(event);
    await click(h.button("Not now"));
    expect(h.text()).not.toContain("Install Nyx");
    expect(window.localStorage.getItem(INSTALL_PROMPT_DISMISSED_KEY)).toBe("1");
    expect(window.localStorage.length).toBe(1);

    await h.unmount();
    h = createHarness();
    await h.render(<InstallPrompt />);
    const again = fireBeforeInstallPrompt("accepted");
    await dispatch(again.event);
    expect(h.text()).not.toContain("Install Nyx");
  });

  it("declining the native prompt is remembered as a dismissal", async () => {
    await h.render(<InstallPrompt />);
    const { event } = fireBeforeInstallPrompt("dismissed");
    await dispatch(event);
    await click(h.button("Install"));
    await flush();
    expect(window.localStorage.getItem(INSTALL_PROMPT_DISMISSED_KEY)).toBe("1");
    expect(h.text()).not.toContain("Install Nyx");
  });

  it("shows manual Add to Home Screen guidance on iOS only", async () => {
    setUserAgent(IOS_UA, "iPhone");
    await h.render(<InstallPrompt />);
    expect(h.text()).toContain("Install Nyx");
    expect(h.text()).toContain("Add to Home Screen");
    expect(h.text()).toContain("Share");
    // No native Install button where beforeinstallprompt is unavailable.
    expect(() => h.button("Install")).toThrow();
    await click(h.button("Not now"));
    expect(window.localStorage.getItem(INSTALL_PROMPT_DISMISSED_KEY)).toBe("1");
    expect(h.text()).not.toContain("Install Nyx");
  });

  it("does not show iOS guidance on create/unlock/send or while locked", async () => {
    setUserAgent(IOS_UA, "iPhone");
    for (const path of ["/create", "/unlock", "/send"]) {
      pathname = path;
      await h.render(<InstallPrompt />);
      expect(h.text()).not.toContain("Add to Home Screen");
    }
    pathname = "/";
    walletStatus = "locked";
    await h.render(<InstallPrompt />);
    expect(h.text()).not.toContain("Add to Home Screen");
  });

  it("hides when already installed (standalone display)", async () => {
    setUserAgent(IOS_UA, "iPhone");
    standaloneMatches = true;
    await h.render(<InstallPrompt />);
    expect(h.text()).not.toContain("Install Nyx");
  });
});
