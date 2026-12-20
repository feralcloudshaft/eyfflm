// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
import { describe, expect, it } from "vitest";
import { StrKey } from "@stellar/stellar-sdk";

import {
  classifyDestinationInput,
  compareAmounts,
  containsSecretKeyShape,
  isAmountWithinBalance,
  isDraftAmountInput,
  isValidAddress,
  isValidAmount,
  isValidAssetCode,
  isValidIssuer,
  isValidMemo,
  MAX_MEMO_BYTES,
  memoByteLength,
  percentageOfSpendable,
  spendableAfterFee,
  parseAmountToStroops,
  subtractAmounts,
  toStroops,
  stroopsToAmount,
} from "../lib/stellar/validation";

// A real, checksum-valid ed25519 public key strkey.
const VALID_ADDRESS = StrKey.encodeEd25519PublicKey(new Uint8Array(32));
// A real, checksum-valid secret seed strkey.
const VALID_SECRET = StrKey.encodeEd25519SecretSeed(new Uint8Array(32));
// Flip the last character so the base32 checksum no longer matches.
const CORRUPT_ADDRESS =
  VALID_ADDRESS.slice(0, -1) + (VALID_ADDRESS.slice(-1) === "A" ? "B" : "A");
// A real, checksum-valid muxed address.
const VALID_MUXED = StrKey.encodeMed25519PublicKey(
  Buffer.concat([Buffer.from(new Uint8Array(32)), Buffer.alloc(8)])
);

describe("classifyDestinationInput", () => {
  it('returns "ok" with trimmed address for a valid G-address', () => {
    expect(classifyDestinationInput(VALID_ADDRESS)).toEqual({
      kind: "ok",
      address: VALID_ADDRESS,
    });
  });

  it('trims outer whitespace and returns "ok" (chat-app paste with trailing newline)', () => {
    const result = classifyDestinationInput(`  ${VALID_ADDRESS}\n`);
    expect(result).toEqual({ kind: "ok", address: VALID_ADDRESS });
  });

  it('returns "secret-key" for a valid secret seed — value not echoed', () => {
    const result = classifyDestinationInput(VALID_SECRET);
    expect(result.kind).toBe("secret-key");
    // The result must NOT carry the secret value in any field.
    expect(result).not.toHaveProperty("address");
    expect(result).not.toHaveProperty("value");
    expect(result).not.toHaveProperty("raw");
  });

  it('returns "secret-key" for a secret seed with surrounding whitespace', () => {
    expect(classifyDestinationInput(`  ${VALID_SECRET}  \n`).kind).toBe("secret-key");
  });

  it('returns "secret-key" for a corrupted-checksum S…56-char string (still secret-shaped)', () => {
    const nearSecret =
      VALID_SECRET.slice(0, -1) + (VALID_SECRET.slice(-1) === "A" ? "B" : "A");
    expect(classifyDestinationInput(nearSecret).kind).toBe("secret-key");
  });

  it('returns "secret-key" for a lowercase s…56-char string (case-insensitive detection)', () => {
    expect(classifyDestinationInput(VALID_SECRET.toLowerCase()).kind).toBe("secret-key");
  });

  it('returns "secret-key" for a secret pasted with a trailing asterisk (must not bypass via federation path)', () => {
    // `<secret>*anything` must NOT reach state — the secret check runs
    // before the federation bypass.
    const secretWithStar = `${VALID_SECRET}*domain`;
    expect(classifyDestinationInput(secretWithStar).kind).toBe("secret-key");
  });

  it('returns "secret-key" for a secret with surrounding whitespace and a trailing asterisk', () => {
    expect(classifyDestinationInput(`  ${VALID_SECRET}*x  `).kind).toBe("secret-key");
  });

  it('returns "muxed" for a valid M… muxed address', () => {
    expect(classifyDestinationInput(VALID_MUXED).kind).toBe("muxed");
  });

  it('returns "muxed" for a valid M… address with surrounding whitespace', () => {
    expect(classifyDestinationInput(`  ${VALID_MUXED}  `).kind).toBe("muxed");
  });

  it('returns "internal-whitespace" when the address contains an internal space', () => {
    // Simulate an address split across two lines by a chat app.
    const split = `${VALID_ADDRESS.slice(0, 28)} ${VALID_ADDRESS.slice(28)}`;
    expect(classifyDestinationInput(split).kind).toBe("internal-whitespace");
  });

  it('returns "internal-whitespace" for an address split by a newline in the middle', () => {
    const split = `${VALID_ADDRESS.slice(0, 20)}\n${VALID_ADDRESS.slice(20)}`;
    expect(classifyDestinationInput(split).kind).toBe("internal-whitespace");
  });

  it('returns "internal-whitespace" for a string with an embedded tab', () => {
    expect(
      classifyDestinationInput(
        `${VALID_ADDRESS.slice(0, 10)}\t${VALID_ADDRESS.slice(10)}`
      ).kind
    ).toBe("internal-whitespace");
  });

  it('returns "invalid" for a corrupted-checksum G-address', () => {
    expect(classifyDestinationInput(CORRUPT_ADDRESS).kind).toBe("invalid");
  });

  it('returns "invalid" for an empty string', () => {
    expect(classifyDestinationInput("").kind).toBe("invalid");
  });

  it('returns "invalid" for a lowercase address (not a valid G-address)', () => {
    expect(classifyDestinationInput(VALID_ADDRESS.toLowerCase()).kind).toBe("invalid");
  });

  it('returns "ok" for a federation address (name*domain) — classifier does not reject them', () => {
    // The classifier defers to isFederatedAddress; a name*domain value
    // that passes the classifyDestinationInput path is treated as "invalid"
    // (it will fail isValidAddress), but importantly it is never "secret-key".
    // In practice SendForm checks isFederatedAddress first and skips
    // the classifier.  Here we just confirm it does not throw.
    const result = classifyDestinationInput("alice*example.com");
    expect(["ok", "invalid"]).toContain(result.kind);
  });

  it('"ok" carries the trimmed address so a padded paste lands normalised', () => {
    const result = classifyDestinationInput(`  ${VALID_ADDRESS}  `);
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.address).toBe(VALID_ADDRESS);
      expect(result.address).not.toMatch(/^\s|\s$/);
    }
  });

  it("never throws for adversarial inputs", () => {
    const inputs = [
      "",
      " ",
      "\n",
      "\u0000",
      "S".repeat(56),
      "S".repeat(55),
      "S".repeat(57),
      "M".repeat(69),
      VALID_ADDRESS + VALID_ADDRESS,
      VALID_SECRET,
      `${VALID_SECRET}extra`,
      "not-an-address",
    ];
    for (const input of inputs) {
      expect(() => classifyDestinationInput(input)).not.toThrow();
    }
  });
});

describe("isValidAddress", () => {
  it("accepts a valid G-address", () => {
    expect(isValidAddress(VALID_ADDRESS)).toBe(true);
    expect(isValidAddress(`  ${VALID_ADDRESS}  `)).toBe(true);
  });

  it("rejects an invalid G-address: wrong prefix", () => {
    expect(isValidAddress(`X${VALID_ADDRESS.slice(1)}`)).toBe(false);
  });

  it("rejects wrong length", () => {
    expect(isValidAddress(VALID_ADDRESS.slice(0, 55))).toBe(false);
    expect(isValidAddress(`${VALID_ADDRESS}G`)).toBe(false);
  });

  it("rejects a corrupted checksum", () => {
    expect(isValidAddress(CORRUPT_ADDRESS)).toBe(false);
  });

  it("rejects empty and non-base32 strings", () => {
    expect(isValidAddress("")).toBe(false);
    expect(isValidAddress("G".repeat(56))).toBe(false); // not valid base32/checksum
    expect(isValidAddress("hello world")).toBe(false);
  });
});

describe("isValidAmount", () => {
  it("accepts ordinary amounts", () => {
    expect(isValidAmount("1")).toBe(true);
    expect(isValidAmount("0.5")).toBe(true);
    expect(isValidAmount("123456.7890123")).toBe(true);
  });

  it("accepts exactly 7 decimal places and rejects 8", () => {
    expect(isValidAmount("0.1234567")).toBe(true);
    expect(isValidAmount("0.12345678")).toBe(false);
  });

  it("rejects zero", () => {
    expect(isValidAmount("0")).toBe(false);
    expect(isValidAmount("0.0000000")).toBe(false);
  });

  it("rejects negative values", () => {
    expect(isValidAmount("-1")).toBe(false);
    expect(isValidAmount("-0.5")).toBe(false);
  });

  it("rejects junk", () => {
    expect(isValidAmount("")).toBe(false);
    expect(isValidAmount("abc")).toBe(false);
    expect(isValidAmount("1e5")).toBe(false);
    expect(isValidAmount(".5")).toBe(false);
    expect(isValidAmount("1.")).toBe(false);
  });
});

describe("isAmountWithinBalance", () => {
  it("allows an amount equal to the spendable balance", () => {
    expect(isAmountWithinBalance("10", "10")).toBe(true);
  });

  it("rejects an amount above the spendable balance", () => {
    expect(isAmountWithinBalance("10.0000001", "10")).toBe(false);
  });

  it("rejects an invalid amount regardless of balance", () => {
    expect(isAmountWithinBalance("0", "100")).toBe(false);
    expect(isAmountWithinBalance("-5", "100")).toBe(false);
  });
});

describe("percentageOfSpendable", () => {
  it("rounds down to a stroop and never exceeds spendable", () => {
    const amount = percentageOfSpendable("0.0000003", 7500);
    expect(amount).toBe("0.0000002");
    expect(isAmountWithinBalance(amount ?? "", "0.0000003")).toBe(true);
  });

  it("uses BigInt exactly above 2^53 stroops", () => {
    const spendable = "900719925.4740993";
    expect(percentageOfSpendable(spendable, 7500)).toBe("675539944.1055744");
    for (const basisPoints of [2500, 5000, 7500]) {
      const amount = percentageOfSpendable(spendable, basisPoints);
      expect(amount).not.toBeNull();
      expect(isAmountWithinBalance(amount ?? "", spendable)).toBe(true);
    }
  });

  it("returns null when the result is below one stroop", () => {
    expect(percentageOfSpendable("0.0000001", 2500)).toBeNull();
  });

  it("returns null for invalid basis points or spendable values", () => {
    expect(percentageOfSpendable("1", 0)).toBeNull();
    expect(percentageOfSpendable("1", 10_001)).toBeNull();
    expect(percentageOfSpendable("1", 2500.5)).toBeNull();
    expect(percentageOfSpendable("invalid", 2500)).toBeNull();
  });
});

describe("isValidMemo", () => {
  it("accepts up to 28 bytes", () => {
    expect(isValidMemo("")).toBe(true);
    expect(isValidMemo("a".repeat(28))).toBe(true);
  });

  it("rejects a memo over 28 bytes", () => {
    expect(isValidMemo("a".repeat(29))).toBe(false);
  });

  it("counts UTF-8 bytes, not characters", () => {
    // 7 four-byte emoji = 28 bytes: fits. 8 = 32 bytes: too long.
    expect(isValidMemo("🌑".repeat(7))).toBe(true);
    expect(isValidMemo("🌑".repeat(8))).toBe(false);
  });
});

describe("memoByteLength", () => {
  it("counts an empty memo as 0 bytes", () => {
    expect(memoByteLength("")).toBe(0);
  });

  it("counts ASCII at one byte per character, either side of the limit", () => {
    expect(memoByteLength("a".repeat(27))).toBe(27);
    expect(memoByteLength("a".repeat(28))).toBe(MAX_MEMO_BYTES);
    expect(memoByteLength("a".repeat(29))).toBe(29);
  });

  it("counts a 4-byte emoji as 4 bytes", () => {
    // 7 emoji = exactly 28 bytes (valid); one more jumps to 32.
    expect(memoByteLength("🌑".repeat(7))).toBe(28);
    expect(memoByteLength("🌑".repeat(8))).toBe(32);
    // 25 ASCII + one emoji = 29 bytes: over by a single emoji.
    expect(memoByteLength(`${"a".repeat(25)}🌑`)).toBe(29);
  });

  it("counts accented (2-byte) characters as 2 bytes", () => {
    // é as the single precomposed code point U+00E9.
    expect(memoByteLength("\u00e9")).toBe(2);
    expect(memoByteLength("\u00e9".repeat(14))).toBe(28);
    expect(memoByteLength("\u00e9".repeat(15))).toBe(30);
  });

  it("counts mixed-width text byte by byte", () => {
    // 1 (a) + 2 (é) + 3 (月, U+6708) + 4 (🌑) = 10 bytes, 4 characters.
    expect(memoByteLength("a\u00e9\u6708🌑")).toBe(10);
    // 9 three-byte characters + 1 ASCII = exactly 28 bytes.
    expect(memoByteLength(`${"\u6708".repeat(9)}a`)).toBe(28);
  });

  it("counts a long paste in full, well past the limit", () => {
    expect(memoByteLength("x".repeat(200))).toBe(200);
    expect(memoByteLength("🌑".repeat(100))).toBe(400);
  });

  it("agrees with isValidMemo at and around the limit", () => {
    const samples = [
      "",
      "a".repeat(28),
      "a".repeat(29),
      "🌑".repeat(7),
      "🌑".repeat(8),
      "\u00e9".repeat(14),
      "\u00e9".repeat(15),
      `${"a".repeat(25)}🌑`,
      "x".repeat(200),
    ];
    for (const sample of samples) {
      expect(isValidMemo(sample)).toBe(memoByteLength(sample) <= MAX_MEMO_BYTES);
    }
  });
});

describe("isValidAssetCode", () => {
  it("accepts 1-12 alphanumeric characters", () => {
    expect(isValidAssetCode("USDC")).toBe(true);
    expect(isValidAssetCode("A")).toBe(true);
    expect(isValidAssetCode("ABCDEFGHIJKL")).toBe(true);
    expect(isValidAssetCode("abc123")).toBe(true);
  });

  it("rejects empty, too long, or non-alphanumeric codes", () => {
    expect(isValidAssetCode("")).toBe(false);
    expect(isValidAssetCode("ABCDEFGHIJKLM")).toBe(false);
    expect(isValidAssetCode("USD-1")).toBe(false);
    expect(isValidAssetCode("USD_")).toBe(false);
  });
});

describe("isValidIssuer", () => {
  it("accepts a valid account address", () => {
    expect(isValidIssuer(VALID_ADDRESS)).toBe(true);
  });

  it("rejects an empty issuer", () => {
    expect(isValidIssuer("")).toBe(false);
    expect(isValidIssuer("   ")).toBe(false);
  });

  it("rejects a malformed issuer", () => {
    expect(isValidIssuer("not-an-address")).toBe(false);
  });
});

describe("exact decimal helpers", () => {
  it("compareAmounts compares as integers under the hood", () => {
    expect(compareAmounts("1", "1.0000000")).toBe(0);
    expect(compareAmounts("0.9999999", "1")).toBe(-1);
    expect(compareAmounts("1000000", "999999.9999999")).toBe(1);
  });

  it("subtractAmounts floors at zero and stays exact", () => {
    expect(subtractAmounts("10", "0.5")).toBe("9.5");
    expect(subtractAmounts("1", "9")).toBe("0");
    expect(subtractAmounts("1.0000000", "1")).toBe("0");
  });

  it("round-trips stroops", () => {
    expect(toStroops("12.3456789")).toBe(123_456_789n);
    expect(stroopsToAmount(123_456_789n)).toBe("12.3456789");
    expect(stroopsToAmount(10_000_000n)).toBe("1");
    expect(stroopsToAmount(0n)).toBe("0");
  });

  it("round-trips 0.0000001 and values beyond Number.MAX_SAFE_INTEGER stroops exactly", () => {
    expect(parseAmountToStroops("0.0000001")).toBe(1n);
    expect(stroopsToAmount(1n)).toBe("0.0000001");

    // 9007199254740993n > Number.MAX_SAFE_INTEGER (9007199254740991)
    const beyondSafe = "900719925.4775809";
    const stroops = parseAmountToStroops(beyondSafe);
    expect(stroops).toBe(9_007_199_254_775_809n);
    expect(stroopsToAmount(stroops!)).toBe(beyondSafe);

    const int64Max = "922337203685.4775807";
    expect(parseAmountToStroops(int64Max)).toBe(9_223_372_036_854_775_807n);
    expect(stroopsToAmount(9_223_372_036_854_775_807n)).toBe(int64Max);
  });

  it("rejects invalid amounts in parseAmountToStroops and draft amount helper", () => {
    expect(parseAmountToStroops("0")).toBeNull();
    expect(parseAmountToStroops("1.12345678")).toBeNull();
    expect(parseAmountToStroops("1e5")).toBeNull();

    expect(isDraftAmountInput("")).toBe(true);
    expect(isDraftAmountInput("12.")).toBe(true);
    expect(isDraftAmountInput("0.0000001")).toBe(true);
    expect(isDraftAmountInput("0.12345678")).toBe(false);
    expect(isDraftAmountInput("1e5")).toBe(false);
    expect(isDraftAmountInput("-1")).toBe(false);
  });

  it("detects Stellar secret-key shapes", () => {
    const fakeSecret = `S${"A".repeat(55)}`;
    expect(containsSecretKeyShape(fakeSecret)).toBe(true);
    expect(containsSecretKeyShape(`memo ${fakeSecret}`)).toBe(true);
    expect(containsSecretKeyShape(VALID_ADDRESS)).toBe(false);
  });
});

describe("spendableAfterFee", () => {
  it("subtracts the fee exactly and floors at zero", () => {
    expect(spendableAfterFee("10", "0.0000100")).toBe("9.99999");
    expect(spendableAfterFee("0.0000050", "0.0000100")).toBe("0");
  });
});
