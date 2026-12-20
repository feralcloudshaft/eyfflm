// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  addressFingerprint,
  containsSecretShapedValue,
  copyText,
  type ClipboardLike,
} from "../lib/clipboard";

const ADDRESS = `G${"A".repeat(50)}BCDEF`;
const SECRET = `S${"B".repeat(55)}`;

function fakeTimers() {
  const scheduled: Array<{ callback: () => void; ms: number; cleared: boolean }> = [];
  return {
    scheduled,
    setTimeoutFn: (callback: () => void, ms: number) => {
      const entry = { callback, ms, cleared: false };
      scheduled.push(entry);
      return entry;
    },
    clearTimeoutFn: (handle: unknown) => {
      (handle as { cleared: boolean }).cleared = true;
    },
    async fire(index = scheduled.length - 1) {
      const entry = scheduled[index];
      if (!entry || entry.cleared) return;
      entry.callback();
      // Flush the async read-back/clear chain.
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

describe("copyText", () => {
  it("copies a public value on success", async () => {
    const writeText = vi.fn(async (_text: string) => undefined);
    const result = await copyText(ADDRESS, { clipboard: { writeText } });
    expect(result).toEqual({ status: "copied", autoClear: "not-requested" });
    expect(writeText).toHaveBeenCalledWith(ADDRESS);
  });

  it("reports unavailable when the Clipboard API is missing", async () => {
    const result = await copyText(ADDRESS, { clipboard: null });
    expect(result.status).toBe("unavailable");
  });

  it("reports denied instead of throwing when permission is refused", async () => {
    const clipboard: ClipboardLike = {
      writeText: vi.fn(async () => {
        throw new Error("denied");
      }),
    };
    const result = await copyText(ADDRESS, { clipboard });
    expect(result.status).toBe("denied");
  });

  it("refuses secret-shaped payloads, whole or embedded", async () => {
    const writeText = vi.fn(async (_text: string) => undefined);
    expect(containsSecretShapedValue(SECRET)).toBe(true);
    expect(containsSecretShapedValue(`receipt ${SECRET} end`)).toBe(true);
    expect(containsSecretShapedValue(ADDRESS)).toBe(false);
    const whole = await copyText(SECRET, { clipboard: { writeText } });
    const embedded = await copyText(`note: ${SECRET}`, {
      clipboard: { writeText },
    });
    expect(whole.status).toBe("refused-secret");
    expect(embedded.status).toBe("refused-secret");
    expect(writeText).not.toHaveBeenCalled();
  });

  it("auto-clears only when the clipboard still holds the copied value", async () => {
    const timers = fakeTimers();
    let current = "";
    const clipboard: ClipboardLike = {
      writeText: vi.fn(async (text: string) => {
        current = text;
      }),
      readText: vi.fn(async () => current),
    };
    const result = await copyText(ADDRESS, {
      clipboard,
      autoClearMs: 60_000,
      ...timers,
    });
    expect(result).toEqual({ status: "copied", autoClear: "scheduled" });
    expect(timers.scheduled[0].ms).toBe(60_000);
    await timers.fire();
    expect(current).toBe("");
  });

  it("does not wipe newer clipboard content (auto-clear race)", async () => {
    const timers = fakeTimers();
    let current = "";
    const clipboard: ClipboardLike = {
      writeText: vi.fn(async (text: string) => {
        current = text;
      }),
      readText: vi.fn(async () => current),
    };
    await copyText(ADDRESS, { clipboard, autoClearMs: 60_000, ...timers });
    current = "something the user copied afterwards";
    await timers.fire();
    expect(current).toBe("something the user copied afterwards");
  });

  it("leaves the clipboard alone when read-back is denied at clear time", async () => {
    const timers = fakeTimers();
    const writeText = vi.fn(async (_text: string) => undefined);
    const clipboard: ClipboardLike = {
      writeText,
      readText: vi.fn(async () => {
        throw new Error("denied");
      }),
    };
    const result = await copyText(ADDRESS, {
      clipboard,
      autoClearMs: 60_000,
      ...timers,
    });
    expect(result.autoClear).toBe("scheduled");
    await timers.fire();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(ADDRESS);
  });

  it("does not promise auto-clear when read-back is unavailable", async () => {
    const clipboard: ClipboardLike = {
      writeText: vi.fn(async (_text: string) => undefined),
    };
    const result = await copyText(ADDRESS, { clipboard, autoClearMs: 60_000 });
    expect(result).toEqual({ status: "copied", autoClear: "unavailable" });
  });

  it("a newer copy supersedes the previous auto-clear timer", async () => {
    const timers = fakeTimers();
    let current = "";
    const clipboard: ClipboardLike = {
      writeText: vi.fn(async (text: string) => {
        current = text;
      }),
      readText: vi.fn(async () => current),
    };
    await copyText(ADDRESS, { clipboard, autoClearMs: 60_000, ...timers });
    await copyText(ADDRESS, { clipboard, autoClearMs: 60_000, ...timers });
    expect(timers.scheduled[0].cleared).toBe(true);
    await timers.fire(0);
    expect(current).toBe(ADDRESS);
    await timers.fire(1);
    expect(current).toBe("");
  });
});

describe("addressFingerprint", () => {
  it("shows first and last six characters consistently", () => {
    expect(addressFingerprint(ADDRESS)).toBe(
      `${ADDRESS.slice(0, 6)}…${ADDRESS.slice(-6)}`
    );
    expect(addressFingerprint(`  ${ADDRESS}  `)).toBe(addressFingerprint(ADDRESS));
    expect(addressFingerprint("GSHORT")).toBe("GSHORT");
  });
});

describe("clipboard audit (issue #22)", () => {
  const root = path.resolve(__dirname, "..");

  function sourceFiles(dir: string): string[] {
    return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
      const rel = path.join(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(rel);
      return /\.(ts|tsx)$/.test(entry.name) ? [rel] : [];
    });
  }

  it("no ad-hoc clipboard writes remain outside the shared helper", () => {
    const offenders = [...sourceFiles("app"), ...sourceFiles("components")].filter(
      (file) =>
        readFileSync(path.join(root, file), "utf8").includes("navigator.clipboard")
    );
    expect(offenders).toEqual([]);
  });

  it("the secret key field offers no copy button", () => {
    const create = readFileSync(path.join(root, "app/create/page.tsx"), "utf8");
    const secretField = create.slice(create.indexOf('label="Secret key'));
    expect(secretField.slice(0, 200)).not.toContain("copyable");
    expect(create).toContain("No copy button on purpose");
  });
});
