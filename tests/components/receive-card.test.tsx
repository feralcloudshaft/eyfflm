// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ReceiveCard } from "../../components/ReceiveCard";
import { click, createHarness, flush, type Harness } from "./helpers";

const PUBLIC_KEY = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

const wallet = {
  publicKey: PUBLIC_KEY,
  accountLabel: null,
  notFunded: false,
  balances: [],
  reserve: null,
  refresh: vi.fn(async () => {}),
  status: "ready",
};

const share = vi.fn<Navigator["share"]>();
const writeText = vi.fn(async (_text: string) => {});
let h: Harness;
let shareDescriptor: PropertyDescriptor | undefined;
let clipboardDescriptor: PropertyDescriptor | undefined;
let canvasBlobDescriptor: PropertyDescriptor | undefined;

vi.mock("../../components/WalletProvider", () => ({
  useWallet: () => wallet,
}));

vi.mock("qrcode.react", () => ({
  QRCodeSVG: ({ value }: { value: string }) => (
    <svg data-qr-value={value} />
  ),
}));

beforeEach(() => {
  shareDescriptor = Object.getOwnPropertyDescriptor(navigator, "share");
  clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  canvasBlobDescriptor = Object.getOwnPropertyDescriptor(
    HTMLCanvasElement.prototype,
    "toBlob"
  );
  share.mockReset();
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "share", {
    configurable: true,
    value: share,
  });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  h = createHarness();
});

afterEach(async () => {
  await h.unmount();
  if (shareDescriptor) {
    Object.defineProperty(navigator, "share", shareDescriptor);
  } else {
    delete (navigator as { share?: Navigator["share"] }).share;
  }
  if (clipboardDescriptor) {
    Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  } else {
    delete (navigator as { clipboard?: Clipboard }).clipboard;
  }
  if (canvasBlobDescriptor) {
    Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", canvasBlobDescriptor);
  } else {
    delete (HTMLCanvasElement.prototype as { toBlob?: unknown }).toBlob;
  }
});

describe("ReceiveCard", () => {
  it("shares the public address with the selected network named", async () => {
    await h.render(<ReceiveCard />);
    await flush();
    expect(h.container.querySelector("[data-qr-value]")?.getAttribute("data-qr-value")).toBe(
      PUBLIC_KEY
    );

    await click(h.button("Share address"));
    await flush();

    expect(share).toHaveBeenCalledWith({
      title: "Receive on testnet",
      text: `Send Stellar assets to this testnet address: ${PUBLIC_KEY}`,
    });
    expect(writeText).not.toHaveBeenCalled();
  });

  it("copies when Web Share is unavailable", async () => {
    delete (navigator as { share?: Navigator["share"] }).share;
    await h.render(<ReceiveCard />);
    await flush();

    await click(h.button("Copy to share"));
    await flush();

    expect(writeText).toHaveBeenCalledWith(PUBLIC_KEY);
  });

  it("falls back to copy after share cancellation without an error banner", async () => {
    share.mockRejectedValue(new DOMException("Cancelled", "AbortError"));
    await h.render(<ReceiveCard />);
    await flush();

    await click(h.button("Share address"));
    await flush();

    expect(writeText).toHaveBeenCalledWith(PUBLIC_KEY);
    expect(h.byRole("alert")).toHaveLength(0);
  });

  it("explains when PNG download is unsupported", async () => {
    Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
      configurable: true,
      value: undefined,
    });
    await h.render(<ReceiveCard />);
    await click(h.button("Download QR as PNG"));
    await flush();

    expect(h.byRole("alert").some((item) =>
      item.textContent?.includes("PNG downloads are not supported")
    )).toBe(true);
  });
});
