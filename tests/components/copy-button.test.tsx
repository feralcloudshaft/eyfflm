// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { CopyButton } from "../../components/ui/CopyButton";
import { addressFingerprint } from "../../lib/clipboard";
import { click, createHarness, type Harness } from "./helpers";

const ADDRESS = `G${"A".repeat(50)}BCDEF`;
const SECRET = `S${"B".repeat(55)}`;

let harness: Harness | null = null;

afterEach(async () => {
  await harness?.unmount();
  harness = null;
  vi.restoreAllMocks();
});

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, "clipboard", {
    value,
    configurable: true,
  });
}

describe("CopyButton", () => {
  it("copies on click and announces success to screen readers", async () => {
    const writeText = vi.fn(async (_text: string) => undefined);
    setClipboard({ writeText, readText: vi.fn(async () => ADDRESS) });
    harness = createHarness();
    await harness.render(<CopyButton value={ADDRESS} label="Copy address" />);

    await click(harness.button("Copy address"));

    expect(writeText).toHaveBeenCalledWith(ADDRESS);
    expect(harness.text()).toContain("Copied!");
    expect(harness.byRole("status")[0]?.textContent).toContain("address copied");
  });

  it("degrades to manual selection when permission is denied", async () => {
    setClipboard({
      writeText: vi.fn(async () => {
        throw new Error("denied");
      }),
    });
    harness = createHarness();
    await harness.render(<CopyButton value={ADDRESS} label="Copy address" />);

    await click(harness.button("Copy address"));

    const fallback = harness.container.querySelector("textarea");
    expect(fallback?.value).toBe(ADDRESS);
    expect(harness.text()).toContain("select and copy manually");
    expect(harness.byRole("status")[0]?.textContent).toContain("Copy failed");
  });

  it("degrades to manual selection when the Clipboard API is unavailable", async () => {
    setClipboard(undefined);
    harness = createHarness();
    await harness.render(<CopyButton value={ADDRESS} label="Copy address" />);

    await click(harness.button("Copy address"));

    expect(harness.container.querySelector("textarea")?.value).toBe(ADDRESS);
  });

  it("never copies or re-displays a secret-shaped value", async () => {
    const writeText = vi.fn(async (_text: string) => undefined);
    setClipboard({ writeText });
    harness = createHarness();
    await harness.render(<CopyButton value={SECRET} label="Copy" />);

    await click(harness.button("Copy"));

    expect(writeText).not.toHaveBeenCalled();
    expect(harness.container.querySelector("textarea")).toBeNull();
    expect(harness.text()).toContain("Secrets are never copied");
    expect(harness.text()).not.toContain(SECRET);
  });

  it("fingerprint matches the receive/send verification format", () => {
    expect(addressFingerprint(ADDRESS)).toBe(
      `${ADDRESS.slice(0, 6)}…${ADDRESS.slice(-6)}`
    );
  });
});
