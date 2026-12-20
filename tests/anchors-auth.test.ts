// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
import {
  Account,
  Asset,
  BASE_FEE,
  Keypair,
  Memo,
  Networks,
  Operation,
  Transaction,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";

import {
  AnchorAuthError,
  authenticateWithAnchor,
  decodeTokenClaims,
  Sep10TokenCache,
  sharedSep10TokenCache,
  validateChallengeTx,
  type Sep10AnchorConfig,
} from "../lib/anchors/auth";
import { lockSession, unlockSession } from "../lib/wallet/wallet";

/**
 * SEP-10 tests (issue #56): every validation rule has a failing fixture
 * proving signing is never attempted, plus confirmation, token-cache,
 * expiry, and subject rules. All keys are synthetic seeds; fetch and the
 * signer are injected — no network, no real wallet.
 */

const clientKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 11));
const serverKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 12));
const otherKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 13));
const ACCOUNT = clientKey.publicKey();

const config: Sep10AnchorConfig = {
  homeDomain: "anchor.example",
  webAuthEndpoint: "https://auth.anchor.example/auth",
  signingKey: serverKey.publicKey(),
};

const NOW_MS = 1_800_000_000_000;
const NOW_S = Math.floor(NOW_MS / 1000);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function jwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none", typ: "JWT" })}.${encode(claims)}.synthetic-signature`;
}

interface ChallengeOptions {
  source?: Keypair;
  signer?: Keypair;
  sequence?: string;
  memo?: boolean;
  minTime?: number;
  maxTime?: number;
  firstOp?: "manageData" | "payment" | "none";
  extraPayment?: boolean;
  homeDomain?: string;
  clientAccount?: string;
  nonceBytes?: number;
  duplicateWebAuthDomain?: boolean;
}

function buildChallenge(opts: ChallengeOptions = {}): string {
  const source = opts.source ?? serverKey;
  const builder = new TransactionBuilder(
    new Account(source.publicKey(), opts.sequence ?? "-1"),
    { fee: BASE_FEE, networkPassphrase: Networks.TESTNET }
  );
  if (opts.firstOp === "payment") {
    builder.addOperation(
      Operation.payment({
        destination: otherKey.publicKey(),
        asset: Asset.native(),
        amount: "1",
        source: ACCOUNT,
      })
    );
  } else if (opts.firstOp !== "none") {
    builder.addOperation(
      Operation.manageData({
        name: `${opts.homeDomain ?? config.homeDomain} auth`,
        value: Buffer.alloc(opts.nonceBytes ?? 48, 7).toString("base64"),
        source: opts.clientAccount ?? ACCOUNT,
      })
    );
  }
  builder.addOperation(
    Operation.manageData({
      name: "web_auth_domain",
      value: "auth.anchor.example",
      source: source.publicKey(),
    })
  );
  if (opts.duplicateWebAuthDomain) {
    builder.addOperation(
      Operation.manageData({
        name: "web_auth_domain",
        value: "auth.anchor.example",
        source: source.publicKey(),
      })
    );
  }
  if (opts.extraPayment) {
    builder.addOperation(
      Operation.bumpSequence({ bumpTo: "1", source: source.publicKey() })
    );
  }
  if (opts.memo) builder.addMemo(Memo.text("hello"));
  builder.setTimebounds(opts.minTime ?? NOW_S - 10, opts.maxTime ?? NOW_S + 300);
  const tx = builder.build();
  tx.sign(opts.signer ?? source);
  return tx.toXdr();
}

const signAsClient = (xdr: string): string => {
  const tx = new Transaction(xdr, Networks.TESTNET);
  tx.sign(clientKey);
  return tx.toXdr();
};

function authFetch(challenge: string, token: string) {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    if (!init?.method || init.method === "GET") {
      return jsonResponse({
        transaction: challenge,
        network_passphrase: Networks.TESTNET,
      });
    }
    return jsonResponse({ token });
  });
}

describe("challenge validation refuses before signing (#56)", () => {
  it.each([
    ["non-zero sequence", { sequence: "5" }],
    ["unexpected memo", { memo: true }],
    ["first operation is not ManageData", { firstOp: "payment" as const }],
    ["extra non-ManageData operation", { extraPayment: true }],
    ["far-future timebounds", { maxTime: NOW_S + 86_400 }],
    ["not yet valid beyond clock skew", { minTime: NOW_S + 3600, maxTime: NOW_S + 3900 }],
    ["wrong source", { source: otherKey }],
    ["wrong home domain", { homeDomain: "evil.example" }],
    ["challenge for another account", { clientAccount: otherKey.publicKey() }],
    ["47-byte padded nonce", { nonceBytes: 47 }],
    ["duplicate web_auth_domain", { duplicateWebAuthDomain: true }],
  ] as Array<[string, ChallengeOptions]>)("refuses: %s", async (_label, opts) => {
    const challenge = buildChallenge(opts);
    expect(() =>
      validateChallengeTx(challenge, config, ACCOUNT, { now: () => NOW_MS })
    ).toThrow(AnchorAuthError);
    const sign = vi.fn(signAsClient);
    await expect(
      authenticateWithAnchor(config, ACCOUNT, {
        fetchFn: authFetch(challenge, jwt({ sub: ACCOUNT, exp: NOW_S + 600 })) as never,
        sign,
        now: () => NOW_MS,
        useTokenCache: false,
      })
    ).rejects.toThrow(/Nothing was signed/);
    expect(sign).not.toHaveBeenCalled();
  });

  it("accepts a start bound within the documented 60s clock skew", () => {
    const challenge = buildChallenge({ minTime: NOW_S + 30, maxTime: NOW_S + 330 });
    expect(() =>
      validateChallengeTx(challenge, config, ACCOUNT, { now: () => NOW_MS })
    ).not.toThrow();
  });

  it("re-fetches an expired challenge exactly once, then succeeds", async () => {
    const expired = buildChallenge({ minTime: NOW_S - 900, maxTime: NOW_S - 10 });
    const fresh = buildChallenge();
    let gets = 0;
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      if (!init?.method || init.method === "GET") {
        gets += 1;
        return jsonResponse({
          transaction: gets === 1 ? expired : fresh,
          network_passphrase: Networks.TESTNET,
        });
      }
      return jsonResponse({ token: jwt({ sub: ACCOUNT, exp: NOW_S + 600 }) });
    });
    const sign = vi.fn(signAsClient);
    const token = await authenticateWithAnchor(config, ACCOUNT, {
      fetchFn: fetchFn as never,
      sign,
      now: () => NOW_MS,
      useTokenCache: false,
    });
    expect(token).toContain(".");
    expect(gets).toBe(2);
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it("gives up after one re-fetch when the challenge stays expired", async () => {
    const expired = buildChallenge({ minTime: NOW_S - 900, maxTime: NOW_S - 10 });
    const fetchFn = authFetch(expired, jwt({ sub: ACCOUNT, exp: NOW_S + 600 }));
    const sign = vi.fn(signAsClient);
    await expect(
      authenticateWithAnchor(config, ACCOUNT, {
        fetchFn: fetchFn as never,
        sign,
        now: () => NOW_MS,
        useTokenCache: false,
      })
    ).rejects.toMatchObject({ code: "challenge_expired" });
    expect(sign).not.toHaveBeenCalled();
    expect(
      fetchFn.mock.calls.filter((c) => !c[1]?.method || c[1].method === "GET")
    ).toHaveLength(2);
  });
});

describe("user confirmation (#56)", () => {
  it("shows domain + purpose and signs only after confirmation", async () => {
    const confirm = vi.fn(async (_info: { purpose: string }) => true);
    const sign = vi.fn(signAsClient);
    await authenticateWithAnchor(config, ACCOUNT, {
      fetchFn: authFetch(
        buildChallenge(),
        jwt({ sub: ACCOUNT, exp: NOW_S + 600 })
      ) as never,
      sign,
      confirm,
      now: () => NOW_MS,
      useTokenCache: false,
    });
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ homeDomain: "anchor.example", account: ACCOUNT })
    );
    expect(confirm.mock.calls[0]?.[0].purpose).toContain("anchor.example");
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it("declined confirmation signs nothing", async () => {
    const sign = vi.fn(signAsClient);
    await expect(
      authenticateWithAnchor(config, ACCOUNT, {
        fetchFn: authFetch(
          buildChallenge(),
          jwt({ sub: ACCOUNT, exp: NOW_S + 600 })
        ) as never,
        sign,
        confirm: async () => false,
        now: () => NOW_MS,
        useTokenCache: false,
      })
    ).rejects.toMatchObject({ code: "confirmation_declined" });
    expect(sign).not.toHaveBeenCalled();
  });
});

describe("token handling (#56)", () => {
  it("refuses a token issued for a different account", async () => {
    await expect(
      authenticateWithAnchor(config, ACCOUNT, {
        fetchFn: authFetch(
          buildChallenge(),
          jwt({ sub: otherKey.publicKey(), exp: NOW_S + 600 })
        ) as never,
        sign: signAsClient,
        now: () => NOW_MS,
        useTokenCache: false,
      })
    ).rejects.toMatchObject({ code: "token_subject_mismatch" });
  });

  it("accepts a subject with memo suffix for the same account", async () => {
    const token = await authenticateWithAnchor(config, ACCOUNT, {
      fetchFn: authFetch(
        buildChallenge(),
        jwt({ sub: `${ACCOUNT}:12345`, exp: NOW_S + 600 })
      ) as never,
      sign: signAsClient,
      now: () => NOW_MS,
      useTokenCache: false,
    });
    expect(token).toContain(".");
  });

  it("refuses an already-expired token", async () => {
    await expect(
      authenticateWithAnchor(config, ACCOUNT, {
        fetchFn: authFetch(
          buildChallenge(),
          jwt({ sub: ACCOUNT, exp: NOW_S - 5 })
        ) as never,
        sign: signAsClient,
        now: () => NOW_MS,
        useTokenCache: false,
      })
    ).rejects.toMatchObject({ code: "token_expired" });
  });

  it("refuses a token from an unexpected issuer", async () => {
    await expect(
      authenticateWithAnchor(config, ACCOUNT, {
        fetchFn: authFetch(
          buildChallenge(),
          jwt({ sub: ACCOUNT, exp: NOW_S + 600, iss: "https://evil.example" })
        ) as never,
        sign: signAsClient,
        now: () => NOW_MS,
        useTokenCache: false,
      })
    ).rejects.toMatchObject({ code: "token_issuer_mismatch" });
  });

  it("accepts a token issued by the allowlisted endpoint", async () => {
    const token = await authenticateWithAnchor(config, ACCOUNT, {
      fetchFn: authFetch(
        buildChallenge(),
        jwt({
          sub: ACCOUNT,
          exp: NOW_S + 600,
          iss: "https://auth.anchor.example",
          iat: NOW_S,
        })
      ) as never,
      sign: signAsClient,
      now: () => NOW_MS,
      useTokenCache: false,
    });
    expect(token).toContain(".");
  });

  it("refuses a token dated in the future beyond clock skew", async () => {
    await expect(
      authenticateWithAnchor(config, ACCOUNT, {
        fetchFn: authFetch(
          buildChallenge(),
          jwt({ sub: ACCOUNT, exp: NOW_S + 3600, iat: NOW_S + 3600 })
        ) as never,
        sign: signAsClient,
        now: () => NOW_MS,
        useTokenCache: false,
      })
    ).rejects.toMatchObject({ code: "token_not_yet_valid" });
  });

  it("caches in memory by origin + account and honours expiry", async () => {
    const cache = new Sep10TokenCache();
    const fetchFn = authFetch(buildChallenge(), jwt({ sub: ACCOUNT, exp: NOW_S + 600 }));
    const sign = vi.fn(signAsClient);
    const deps = {
      fetchFn: fetchFn as never,
      sign,
      now: () => NOW_MS,
      tokenCache: cache,
    };
    const first = await authenticateWithAnchor(config, ACCOUNT, deps);
    const second = await authenticateWithAnchor(config, ACCOUNT, deps);
    expect(second).toBe(first);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(cache.size).toBe(1);
    // After expiry (minus skew margin) the cache hands out nothing.
    expect(
      cache.get("https://auth.anchor.example", ACCOUNT, (NOW_S + 600) * 1000)
    ).toBeNull();
    expect(cache.size).toBe(0);
    // A different origin or account never sees this token.
    cache.set("https://auth.anchor.example", ACCOUNT, first, NOW_S + 600);
    expect(cache.get("https://other.example", ACCOUNT, NOW_MS)).toBeNull();
    expect(
      cache.get("https://auth.anchor.example", otherKey.publicKey(), NOW_MS)
    ).toBeNull();
  });

  it("drops shared-cache tokens when the wallet locks", async () => {
    const fetchFn = authFetch(buildChallenge(), jwt({ sub: ACCOUNT, exp: NOW_S + 600 }));
    await authenticateWithAnchor(config, ACCOUNT, {
      fetchFn: fetchFn as never,
      sign: signAsClient,
      now: () => NOW_MS,
    });
    expect(sharedSep10TokenCache.size).toBeGreaterThan(0);
    unlockSession(clientKey.secret());
    lockSession();
    expect(sharedSep10TokenCache.size).toBe(0);
  });

  it("locked wallet routes to unlock with a typed error", async () => {
    lockSession();
    await expect(
      authenticateWithAnchor(config, ACCOUNT, {
        fetchFn: authFetch(
          buildChallenge(),
          jwt({ sub: ACCOUNT, exp: NOW_S + 600 })
        ) as never,
        // Default signer = session, which is locked.
        now: () => NOW_MS,
        useTokenCache: false,
      })
    ).rejects.toMatchObject({ code: "wallet_locked" });
  });

  it("never puts token or XDR in error messages", async () => {
    const challenge = buildChallenge({ source: otherKey });
    const error = (await authenticateWithAnchor(config, ACCOUNT, {
      fetchFn: authFetch(challenge, jwt({ sub: ACCOUNT, exp: NOW_S + 600 })) as never,
      sign: signAsClient,
      now: () => NOW_MS,
      useTokenCache: false,
    }).catch((e: unknown) => e)) as Error;
    expect(error.message).not.toContain(challenge.slice(0, 24));
    expect(decodeTokenClaims("not-a-jwt")).toBeNull();
  });
});
