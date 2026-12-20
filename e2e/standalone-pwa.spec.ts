// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
import { expect, test } from "@playwright/test";

import { mockHorizon } from "./fixtures/horizon";
import { createWalletViaUi, unlockViaUi } from "./helpers/wallet";
import { DARK_PAGE_BG, LIGHT_PAGE_BG } from "../lib/theme";

for (const width of [360, 430]) {
  for (const standalone of [false, true]) {
    const mode = standalone ? "standalone" : "browser";
    test(`${mode} ${width}px: safe areas, theme, locked launch and idle lock`, async ({
      page,
      baseURL,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 820 });
      // Emulate only the display-mode signal; no security or session mocks.
      await page.addInitScript((installed) => {
        const nativeMatchMedia = window.matchMedia.bind(window);
        window.matchMedia = (query) => {
          const result = nativeMatchMedia(query);
          if (query === "(display-mode: standalone)") {
            Object.defineProperty(result, "matches", { value: installed });
          }
          return result;
        };
      }, standalone);
      await mockHorizon(page, new URL(baseURL!).origin);
      await page.clock.install();
      await createWalletViaUi(page);
      const root = page.locator("html");
      await expect(root).toHaveAttribute("data-display-mode", mode);
      await expect(page.getByRole("region", { name: "Network notice" })).toBeVisible();
      await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
        "content",
        LIGHT_PAGE_BG
      );
      await page.getByRole("button", { name: "Dark", exact: true }).click();
      await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
        "content",
        DARK_PAGE_BG
      );
      await page.getByRole("button", { name: "Light", exact: true }).click();

      // Chromium does not emulate physical notches. Inject only the four
      // safe-area variables to exercise the actual layout calculations.
      await page.evaluate(() => {
        const style = document.documentElement.style;
        style.setProperty("--nyx-safe-top", "44px");
        style.setProperty("--nyx-safe-bottom", "34px");
        style.setProperty("--nyx-safe-left", "12px");
        style.setProperty("--nyx-safe-right", "16px");
      });
      await expect(page.locator("body")).toHaveCSS("padding-top", "44px");
      await expect(page.locator("body")).toHaveCSS("padding-left", "12px");
      await expect(page.locator("body")).toHaveCSS("padding-right", "16px");
      const nav = page.getByRole("navigation", { name: "Quick navigation" });
      await expect(nav).toHaveCSS("padding-bottom", "34px");
      await expect(page.locator("main")).toHaveCSS("padding-bottom", "146px");
      await expect(page.locator("footer")).toHaveCSS("padding-bottom", "130px");
      await expect(root).toHaveCSS("overscroll-behavior-y", "contain");
      await expect(page.getByRole("region", { name: "Network notice" })).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`${mode}-${width}-dashboard.png`) });

      await nav.getByRole("link", { name: "Send" }).click();
      await expect(page.getByRole("heading", { name: "Send on testnet" })).toBeVisible();
      await page.getByLabel("Destination address").focus();
      await expect(nav).toHaveCount(0);
      await page.setViewportSize({ width, height: 480 });
      await expect(page.getByRole("button", { name: "Review payment" })).toBeEnabled();
      await page.getByLabel("Destination address").blur();
      await expect(nav).toBeVisible();
      await page.setViewportSize({ width: 820, height: width });
      await expect(nav).toBeHidden();
      await expect(page.locator("body")).toHaveCSS("padding-right", "16px");
      await page.setViewportSize({ width, height: 820 });

      // Reload is a cold launch: no restored signing session in either mode.
      await page.goto("/");
      await expect(page).toHaveURL(/\/unlock$/);
      await expect(page.getByRole("region", { name: "Network notice" })).toBeVisible();
      await expect(page.getByText("Connectivity paused while locked")).toBeVisible();
      await expect(nav).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Balance", exact: true })).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath(`${mode}-${width}-locked.png`) });
      await unlockViaUi(page);
      await page.clock.fastForward(5 * 60_000 + 1000);
      await expect(page).toHaveURL(/\/unlock$/);
      await expect(page.getByRole("region", { name: "Network notice" })).toBeVisible();
    });
  }
}
