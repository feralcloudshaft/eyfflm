// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Header } from "../../components/Header";
import { LocaleProvider } from "../../components/LocaleProvider";
import { ReceiveCard } from "../../components/ReceiveCard";
import { LOCALE_STORAGE_KEY } from "../../lib/i18n/messages";
import { createHarness, type Harness } from "./helpers";

const PUBLIC_KEY = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ replace: vi.fn() }),
}));

vi.mock("../../components/WalletProvider", () => ({
  useWallet: () => ({
    publicKey: PUBLIC_KEY,
    accountLabel: "Test",
    walletStatus: "unlocked",
    notFunded: false,
    balances: [{ assetCode: "native", total: "100", available: "99" }],
    reserve: null,
    status: "ready",
    refresh: vi.fn(async () => {}),
    lock: vi.fn(),
    logout: vi.fn(),
  }),
}));

let h: Harness;

beforeEach(() => {
  localStorage.clear();
  document.documentElement.lang = "en";
  document.documentElement.dir = "ltr";
  h = createHarness();
});

afterEach(async () => {
  await h.unmount();
  localStorage.clear();
  document.documentElement.lang = "en";
  document.documentElement.dir = "ltr";
});

describe("LocaleProvider & RTL layout rendering (#78)", () => {
  it("switches html lang/dir to Arabic RTL, persists preference, and keeps addresses LTR", async () => {
    await h.render(
      <LocaleProvider>
        <Header />
        <ReceiveCard />
      </LocaleProvider>
    );

    expect(document.documentElement.lang).toBe("en");
    expect(document.documentElement.dir).toBe("ltr");
    expect(h.text()).toContain("Receive on testnet");

    const select = h.container.querySelector("select") as HTMLSelectElement;
    expect(select).toBeTruthy();

    await act(async () => {
      select.value = "ar";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });

    expect(document.documentElement.lang).toBe("ar");
    expect(document.documentElement.dir).toBe("rtl");
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("ar");
    expect(h.text()).toContain("الاستلام على testnet");
    expect(h.text()).toContain("لوحة التحكم");

    // Addresses must remain dir="ltr" even in RTL mode
    const ltrAddresses = Array.from(h.container.querySelectorAll('[dir="ltr"]')).filter(
      (el) => el.textContent?.includes("GAAA")
    );
    expect(ltrAddresses.length).toBeGreaterThanOrEqual(2);
  });
});
