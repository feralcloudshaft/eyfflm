// free signals: https://194-242-56-10.sslip.io/m/gh
import { readFileSync } from "node:fs";
import path from "node:path";

import { StrKey } from "@stellar/stellar-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeSigningOrigin, PermissionStore } from "../lib/dapp/permissions";
import { isSep7Uri, parseSep7Uri, sep7TxToSigningRequest } from "../lib/dapp/sep7";
import {
  MockSigningTransport,
  reviewCompletenessIssues,
  SigningApiError,
  SigningRequestQueue,
  validateSigningRequest,
  type ReviewSummary,
  type SigningQueueOptions,
  type SigningRequest,
  type SigningResponse,
} from "../lib/dapp/signing-api";

const ACCOUNT = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(7));
const OTHER_ACCOUNT = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(9));
const TESTNET = "Test SDF Network ; September 2015";
const PUBLIC = "Public Global Stellar Network ; September 2015";
const ORIGIN = "https://dapp.example.com";
const OTHER_ORIGIN = "https://other.example.com";
const XDR = "AAAAAgAAAABtb2NrLXhkcg==";
const T0 = 1_700_000_000_000;

function reviewFor(request: SigningRequest): ReviewSummary {
  return {
    requestId: request.id,
    origin: request.origin,
    method: request.method,
    account: ACCOUNT,
    networkPassphrase: TESTNET,
    operations:
      request.method === "signTransaction"
        ? [{ type: "payment", summary: "Pay 10 XLM to G…DEST" }]
        : [],
    fee: request.method === "signTransaction" ? { stroops: "100" } : undefined,
    warnings: [],
    requestedScopes:
      request.method === "connect"
        ? (request.params.requestedScopes ?? ["connect"])
        : undefined,
    expiresAt: request.expiresAt,
  };
}

function makeQueue(overrides: Partial<SigningQueueOptions> = {}) {
  const permissions = overrides.permissions ?? new PermissionStore();
  const queue = new SigningRequestQueue({
    permissions,
    context: { account: ACCOUNT, networkPassphrase: TESTNET },
    reviewProvider: (request) => reviewFor(request),
    executeApproved: (request) =>
      request.method === "connect"
        ? {
            method: "connect",
            account: ACCOUNT,
            networkPassphrase: TESTNET,
            grantedScopes: request.params.requestedScopes ?? ["connect"],
          }
        : { method: "signTransaction", signedXdr: "c2lnbmVk" },
    ...overrides,
  });
  return { queue, permissions };
}

function grantSign(permissions: PermissionStore, origin = ORIGIN) {
  permissions.grant({
    origin,
    account: ACCOUNT,
    networkPassphrase: TESTNET,
    scopes: ["connect", "signTransaction"],
    grantedAt: T0,
  });
}

function connectRequest(id: string, origin: string | null = ORIGIN): SigningRequest {
  return {
    version: 1,
    id,
    origin,
    expiresAt: T0 + 60_000,
    method: "connect",
    params: { requestedScopes: ["connect", "signTransaction"] },
  };
}

function signRequest(
  id: string,
  origin: string | null = ORIGIN,
  params: Partial<{ xdr: string; networkPassphrase: string; account: string }> = {}
): SigningRequest {
  return {
    version: 1,
    id,
    origin,
    expiresAt: T0 + 60_000,
    method: "signTransaction",
    params: { xdr: XDR, networkPassphrase: TESTNET, ...params },
  };
}

/** Let the queue's async review-provider microtasks settle. */
async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

async function approveActive(queue: SigningRequestQueue, id: string) {
  await flush();
  expect(queue.markReviewRendered(id)).toEqual({ ok: true });
  expect(await queue.approve(id)).toEqual({ ok: true });
}

function errorCode(response: SigningResponse): string {
  if (response.ok) throw new Error("expected an error response");
  return response.error.code;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Origin normalisation + permission store
// ---------------------------------------------------------------------------

describe("normalizeSigningOrigin", () => {
  it("canonicalises https origins and loopback http", () => {
    expect(normalizeSigningOrigin("https://DApp.Example.com:443/")).toBe(ORIGIN);
    expect(normalizeSigningOrigin("http://localhost:3000")).toBe("http://localhost:3000");
    expect(normalizeSigningOrigin("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
  });

  it("rejects unbindable origins", () => {
    for (const bad of [
      "null",
      "*",
      "https://*.example.com",
      "http://dapp.example.com",
      "https://user:pass@dapp.example.com",
      "https://dapp.example.com/path",
      "https://dapp.example.com/?q=1",
      "file:///etc/passwd",
      "not a url",
      "",
      42,
      null,
    ]) {
      expect(normalizeSigningOrigin(bad)).toBeNull();
    }
  });
});

describe("PermissionStore", () => {
  it("binds grants to origin + account + network exactly", () => {
    const store = new PermissionStore();
    grantSign(store);
    const binding = { account: ACCOUNT, networkPassphrase: TESTNET };
    expect(store.has(ORIGIN, "signTransaction", binding, T0)).toBe(true);
    expect(store.has(OTHER_ORIGIN, "signTransaction", binding, T0)).toBe(false);
    expect(
      store.has(ORIGIN, "signTransaction", { ...binding, account: OTHER_ACCOUNT }, T0)
    ).toBe(false);
    expect(
      store.has(ORIGIN, "signTransaction", { ...binding, networkPassphrase: PUBLIC }, T0)
    ).toBe(false);
  });

  it("expires grants, drops unsupported scopes, and revokes", () => {
    const store = new PermissionStore();
    const stored = store.grant({
      origin: ORIGIN,
      account: ACCOUNT,
      networkPassphrase: TESTNET,
      scopes: ["connect", "signAuthEntry"],
      grantedAt: T0,
      expiresAt: T0 + 1000,
    });
    expect(stored.scopes).toEqual(["connect"]);
    const binding = { account: ACCOUNT, networkPassphrase: TESTNET };
    expect(store.has(ORIGIN, "connect", binding, T0 + 999)).toBe(true);
    expect(store.has(ORIGIN, "connect", binding, T0 + 1000)).toBe(false);
    expect(store.list(T0 + 1000)).toEqual([]);

    grantSign(store);
    expect(store.revokeAllForOrigin(ORIGIN)).toBe(1);
    expect(store.has(ORIGIN, "connect", binding, T0)).toBe(false);
    expect(() =>
      store.grant({
        origin: "null",
        account: ACCOUNT,
        networkPassphrase: TESTNET,
        scopes: ["connect"],
        grantedAt: T0,
      })
    ).toThrow();
  });
});

// ---------------------------------------------------------------------------
// Envelope validation
// ---------------------------------------------------------------------------

describe("validateSigningRequest", () => {
  it("accepts a well-formed request and normalises the origin", () => {
    const result = validateSigningRequest({
      ...signRequest("r1"),
      origin: "https://DApp.example.com/",
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.request.origin).toBe(ORIGIN);
  });

  it("rejects malformed envelopes with structured errors", () => {
    expect(validateSigningRequest(null).ok).toBe(false);
    expect(validateSigningRequest({}).ok).toBe(false);
    const badId = validateSigningRequest({ ...signRequest("r1"), id: "has space" });
    expect(badId.ok).toBe(false);
    if (!badId.ok) expect(badId.id).toBeNull();

    const futureVersion = validateSigningRequest({ ...signRequest("r1"), version: 2 });
    expect(futureVersion.ok).toBe(false);
    if (!futureVersion.ok) expect(futureVersion.error.code).toBe("unsupported");

    const unknownMethod = validateSigningRequest({
      ...signRequest("r1"),
      method: "signEverything",
    });
    expect(unknownMethod.ok).toBe(false);
    if (!unknownMethod.ok) expect(unknownMethod.error.code).toBe("unsupported");

    const badXdr = validateSigningRequest(signRequest("r1", ORIGIN, { xdr: "!!!" }));
    expect(badXdr.ok).toBe(false);
    const badAccount = validateSigningRequest(
      signRequest("r1", ORIGIN, { account: "SSECRET" })
    );
    expect(badAccount.ok).toBe(false);
    const badOrigin = validateSigningRequest(signRequest("r1", "http://evil.example"));
    expect(badOrigin.ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Lifecycle: connect, sign, review gate
// ---------------------------------------------------------------------------

describe("request lifecycle", () => {
  it("connect approval grants the requested scopes, then signing works", async () => {
    const { queue, permissions } = makeQueue();
    const connectPromise = queue.submit(connectRequest("c1"), {
      transportOrigin: ORIGIN,
      transportKind: "postMessage",
    });
    await approveActive(queue, "c1");
    const connectResponse = await connectPromise;
    expect(connectResponse.ok).toBe(true);
    expect(
      permissions.has(ORIGIN, "signTransaction", {
        account: ACCOUNT,
        networkPassphrase: TESTNET,
      })
    ).toBe(true);

    const signPromise = queue.submit(signRequest("s1"));
    await approveActive(queue, "s1");
    const signResponse = await signPromise;
    expect(signResponse).toMatchObject({
      ok: true,
      result: { method: "signTransaction", signedXdr: "c2lnbmVk" },
    });
  });

  it("blocks approval until the decoded review has been rendered", async () => {
    const { queue, permissions } = makeQueue();
    grantSign(permissions);
    const promise = queue.submit(signRequest("s1"));
    await flush();
    const early = await queue.approve("s1");
    expect(early.ok).toBe(false);
    if (!early.ok) expect(early.error.code).toBe("review_required");
    // The refusal is not terminal: render, then approve.
    await approveActive(queue, "s1");
    expect((await promise).ok).toBe(true);
  });

  it("blocks approval when the review is incomplete (blind-signing guard)", async () => {
    const { queue, permissions } = makeQueue({
      reviewProvider: (request) => ({
        ...reviewFor(request),
        operations: [],
        fee: undefined,
      }),
    });
    grantSign(permissions);
    const promise = queue.submit(signRequest("s1"));
    await flush();
    const marked = queue.markReviewRendered("s1");
    expect(marked.ok).toBe(false);
    if (!marked.ok) expect(marked.error.code).toBe("review_required");
    const approved = await queue.approve("s1");
    expect(approved.ok).toBe(false);
    expect(queue.reject("s1")).toEqual({ ok: true });
    expect(errorCode(await promise)).toBe("user_rejected");
  });

  it("reviewCompletenessIssues catches mismatched and scope-hiding reviews", () => {
    const request = connectRequest("c1");
    expect(reviewCompletenessIssues(request, null)).not.toEqual([]);
    expect(
      reviewCompletenessIssues(request, {
        ...reviewFor(request),
        requestedScopes: ["connect"],
      })
    ).toEqual([expect.stringContaining("signTransaction")]);
    expect(
      reviewCompletenessIssues(request, { ...reviewFor(request), origin: OTHER_ORIGIN })
    ).not.toEqual([]);
    expect(reviewCompletenessIssues(request, reviewFor(request))).toEqual([]);
  });

  it("user rejection settles the requester with user_rejected", async () => {
    const { queue } = makeQueue();
    const promise = queue.submit(connectRequest("c1"));
    await flush();
    expect(queue.currentPrompt()?.request.id).toBe("c1");
    expect(queue.reject("c1")).toEqual({ ok: true });
    expect(errorCode(await promise)).toBe("user_rejected");
    expect(queue.currentPrompt()).toBeNull();
    expect(queue.reject("c1").ok).toBe(false);
  });

  it("without an injected executor, approval fails unsupported (no signer)", async () => {
    const permissions = new PermissionStore();
    const queue = new SigningRequestQueue({
      permissions,
      context: { account: ACCOUNT, networkPassphrase: TESTNET },
      reviewProvider: (request) => reviewFor(request),
      // executeApproved deliberately omitted: the prototype default.
    });
    grantSign(permissions);
    const promise = queue.submit(signRequest("s1"));
    await flush();
    expect(queue.markReviewRendered("s1")).toEqual({ ok: true });
    const approved = await queue.approve("s1");
    expect(approved.ok).toBe(false);
    if (!approved.ok) expect(approved.error.code).toBe("unsupported");
    expect(errorCode(await promise)).toBe("unsupported");
  });

  it("maps executor failures to structured errors", async () => {
    const { queue, permissions } = makeQueue({
      executeApproved: () => {
        throw new SigningApiError("unauthorized", "Session locked.");
      },
    });
    grantSign(permissions);
    const promise = queue.submit(signRequest("s1"));
    await flush();
    queue.markReviewRendered("s1");
    await queue.approve("s1");
    expect(errorCode(await promise)).toBe("unauthorized");

    const { queue: queue2, permissions: permissions2 } = makeQueue({
      executeApproved: () => {
        throw new Error("boom with secret-shaped detail");
      },
    });
    grantSign(permissions2);
    const promise2 = queue2.submit(signRequest("s2"));
    await flush();
    queue2.markReviewRendered("s2");
    await queue2.approve("s2");
    const response2 = await promise2;
    expect(errorCode(response2)).toBe("internal_error");
    if (!response2.ok) expect(response2.error.message).not.toContain("boom");
  });
});

// ---------------------------------------------------------------------------
// Queue discipline: single prompt, bounds, timeout, dedupe, replay, rates
// ---------------------------------------------------------------------------

describe("queue discipline", () => {
  it("shows one prompt at a time and promotes FIFO", async () => {
    const { queue, permissions } = makeQueue();
    grantSign(permissions);
    const p1 = queue.submit(signRequest("s1"));
    const p2 = queue.submit(signRequest("s2"));
    const p3 = queue.submit(signRequest("s3"));
    await flush();
    expect(queue.snapshot().active?.request.id).toBe("s1");
    expect(queue.snapshot().queued.map((q) => q.id)).toEqual(["s2", "s3"]);
    // Approving a queued (non-prompt) request is impossible.
    expect((await queue.approve("s2")).ok).toBe(false);

    await approveActive(queue, "s1");
    expect(queue.currentPrompt()?.request.id).toBe("s2");
    queue.reject("s2");
    expect(queue.currentPrompt()?.request.id).toBe("s3");
    queue.reject("s3");
    expect((await p1).ok).toBe(true);
    expect(errorCode(await p2)).toBe("user_rejected");
    expect(errorCode(await p3)).toBe("user_rejected");
  });

  it("bounds the queue in total and per origin", async () => {
    const { queue, permissions } = makeQueue({
      maxPending: 3,
      maxPendingPerOrigin: 2,
      rateLimit: { maxRequests: 100, windowMs: 60_000 },
    });
    grantSign(permissions);
    grantSign(permissions, OTHER_ORIGIN);
    void queue.submit(signRequest("s1"));
    void queue.submit(signRequest("s2"));
    // Per-origin bound hits before the total bound.
    expect(errorCode(await queue.submit(signRequest("s3")))).toBe("queue_full");
    void queue.submit(signRequest("o1", OTHER_ORIGIN));
    // Total bound now reached for everyone.
    expect(errorCode(await queue.submit(signRequest("o2", OTHER_ORIGIN)))).toBe(
      "queue_full"
    );
    queue.dispose();
  });

  it("auto-rejects an unanswered prompt after the prompt timeout", async () => {
    const { queue, permissions } = makeQueue({ promptTimeoutMs: 5_000 });
    grantSign(permissions);
    const promise = queue.submit(signRequest("s1"));
    const next = queue.submit(signRequest("s2"));
    await flush();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(errorCode(await promise)).toBe("expired");
    // The next request is promoted rather than stuck behind the stale prompt.
    expect(queue.currentPrompt()?.request.id).toBe("s2");
    queue.reject("s2");
    await next;
  });

  it("expires queued requests at their own expiry", async () => {
    const { queue, permissions } = makeQueue({ promptTimeoutMs: 60_000 });
    grantSign(permissions);
    const first = queue.submit(signRequest("s1"));
    const second = queue.submit({
      ...signRequest("s2"),
      expiresAt: T0 + 2_000,
    });
    await flush();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(errorCode(await second)).toBe("expired");
    expect(queue.currentPrompt()?.request.id).toBe("s1");
    queue.reject("s1");
    await first;
  });

  it("rejects already-expired and far-future expiries at submit", async () => {
    const { queue } = makeQueue();
    expect(
      errorCode(await queue.submit({ ...connectRequest("c1"), expiresAt: T0 - 1 }))
    ).toBe("expired");
    expect(
      errorCode(
        await queue.submit({ ...connectRequest("c2"), expiresAt: T0 + 3_600_000 })
      )
    ).toBe("invalid_request");
  });

  it("dedupes an identical resubmission while pending", async () => {
    const { queue, permissions } = makeQueue();
    grantSign(permissions);
    const first = queue.submit(signRequest("s1"));
    const duplicate = queue.submit(signRequest("s1"));
    expect(duplicate).toBe(first);
    expect(queue.snapshot().pendingCount).toBe(1);
    // Same id, different payload: refused, original untouched.
    expect(
      errorCode(await queue.submit(signRequest("s1", ORIGIN, { xdr: "AAAA" })))
    ).toBe("invalid_request");
    expect(queue.snapshot().pendingCount).toBe(1);
    queue.reject("s1");
    expect(errorCode(await first)).toBe("user_rejected");
  });

  it("rejects replay of a completed request id, approved or not", async () => {
    const { queue, permissions } = makeQueue();
    grantSign(permissions);
    const approved = queue.submit(signRequest("s1"));
    await approveActive(queue, "s1");
    expect((await approved).ok).toBe(true);
    expect(errorCode(await queue.submit(signRequest("s1")))).toBe("replay");

    const rejected = queue.submit(signRequest("s2"));
    queue.reject("s2");
    await rejected;
    expect(errorCode(await queue.submit(signRequest("s2")))).toBe("replay");

    // Ids are scoped per origin: another origin may use the same id.
    grantSign(permissions, OTHER_ORIGIN);
    const other = queue.submit(signRequest("s1", OTHER_ORIGIN));
    expect(queue.currentPrompt()?.request.origin).toBe(OTHER_ORIGIN);
    queue.reject("s1");
    await other;
  });

  it("rate-limits flooding from one origin without punishing others", async () => {
    const { queue, permissions } = makeQueue({
      rateLimit: { maxRequests: 3, windowMs: 60_000 },
      maxPending: 50,
      maxPendingPerOrigin: 50,
    });
    grantSign(permissions);
    grantSign(permissions, OTHER_ORIGIN);
    for (const id of ["s1", "s2", "s3"]) {
      const promise = queue.submit(signRequest(id));
      queue.reject(id);
      await promise;
    }
    expect(errorCode(await queue.submit(signRequest("s4")))).toBe("rate_limited");
    // A different origin is unaffected by the flood.
    const other = queue.submit(signRequest("o1", OTHER_ORIGIN));
    expect(queue.currentPrompt()?.request.id).toBe("o1");
    queue.reject("o1");
    await other;
    // After the window slides, the origin may ask again.
    vi.setSystemTime(T0 + 61_000);
    const later = queue.submit({
      ...signRequest("s5"),
      expiresAt: T0 + 121_000,
    });
    expect(queue.currentPrompt()?.request.id).toBe("s5");
    queue.reject("s5");
    await later;
  });
});

// ---------------------------------------------------------------------------
// Binding: origin, account, network, permission, context switches
// ---------------------------------------------------------------------------

describe("binding and authorisation", () => {
  it("requires a grant before an origin may request signatures", async () => {
    const { queue } = makeQueue();
    expect(errorCode(await queue.submit(signRequest("s1")))).toBe("unauthorized");
  });

  it("rejects network and account mismatches distinctly", async () => {
    const { queue, permissions } = makeQueue();
    grantSign(permissions);
    expect(
      errorCode(
        await queue.submit(signRequest("s1", ORIGIN, { networkPassphrase: PUBLIC }))
      )
    ).toBe("network_mismatch");
    expect(
      errorCode(await queue.submit(signRequest("s2", ORIGIN, { account: OTHER_ACCOUNT })))
    ).toBe("unauthorized");
  });

  it("rejects a locked wallet and unsupported method/scope", async () => {
    const { queue } = makeQueue({
      context: { account: null, networkPassphrase: TESTNET },
    });
    expect(errorCode(await queue.submit(connectRequest("c1")))).toBe("unauthorized");

    const { queue: queue2 } = makeQueue();
    expect(
      errorCode(
        await queue2.submit({
          version: 1,
          id: "a1",
          origin: ORIGIN,
          expiresAt: T0 + 60_000,
          method: "signAuthEntry",
          params: { entryXdr: XDR, networkPassphrase: TESTNET },
        })
      )
    ).toBe("unsupported");
    expect(
      errorCode(
        await queue2.submit({
          ...connectRequest("c2"),
          params: { requestedScopes: ["connect", "signAuthEntry"] },
        })
      )
    ).toBe("unsupported");
  });

  it("transport origin stamp overrides a forged body origin", async () => {
    const { queue, permissions } = makeQueue();
    grantSign(permissions, OTHER_ORIGIN);
    // Direct submit with a mismatched stamp is refused…
    expect(
      errorCode(
        await queue.submit(signRequest("s1", OTHER_ORIGIN), {
          transportOrigin: ORIGIN,
          transportKind: "postMessage",
        })
      )
    ).toBe("unauthorized");
    // …and the mock transport rewrites the body origin to its own, so the
    // forged grant for OTHER_ORIGIN cannot be borrowed.
    const transport = new MockSigningTransport(queue, ORIGIN);
    const response = await transport.sendRaw(signRequest("s2", OTHER_ORIGIN));
    expect(errorCode(response)).toBe("unauthorized");
    expect(() => new MockSigningTransport(queue, "null")).toThrow();
  });

  it("account/network switch mid-request invalidates every pending prompt", async () => {
    const { queue, permissions } = makeQueue();
    grantSign(permissions);
    const active = queue.submit(signRequest("s1"));
    const queued = queue.submit(signRequest("s2"));
    await flush();
    queue.setContext({ account: OTHER_ACCOUNT, networkPassphrase: TESTNET });
    expect(errorCode(await active)).toBe("context_changed");
    expect(errorCode(await queued)).toBe("context_changed");
    expect(queue.snapshot().pendingCount).toBe(0);
    expect(queue.currentPrompt()).toBeNull();

    // Locking (account null) invalidates too.
    queue.setContext({ account: ACCOUNT, networkPassphrase: TESTNET });
    const again = queue.submit(signRequest("s3"));
    await flush();
    queue.setContext({ account: null, networkPassphrase: TESTNET });
    expect(errorCode(await again)).toBe("context_changed");
  });

  it("revoking permission mid-request blocks approval", async () => {
    const { queue, permissions } = makeQueue();
    grantSign(permissions);
    const promise = queue.submit(signRequest("s1"));
    await flush();
    queue.markReviewRendered("s1");
    permissions.revoke(ORIGIN, { account: ACCOUNT, networkPassphrase: TESTNET });
    const approved = await queue.approve("s1");
    expect(approved.ok).toBe(false);
    if (!approved.ok) expect(approved.error.code).toBe("unauthorized");
    expect(errorCode(await promise)).toBe("unauthorized");
  });

  it("notifies subscribers of prompt changes", async () => {
    const { queue } = makeQueue();
    const seen: (string | null)[] = [];
    const unsubscribe = queue.subscribe((snapshot) =>
      seen.push(snapshot.active?.request.id ?? null)
    );
    const promise = queue.submit(connectRequest("c1"));
    await flush();
    queue.reject("c1");
    await promise;
    unsubscribe();
    expect(seen).toContain("c1");
    expect(seen[seen.length - 1]).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// SEP-7 parsing and adapter
// ---------------------------------------------------------------------------

describe("SEP-7", () => {
  const txUri =
    `web+stellar:tx?xdr=${encodeURIComponent(XDR)}` +
    `&network_passphrase=${encodeURIComponent(TESTNET)}` +
    `&msg=${encodeURIComponent("Pay the invoice")}` +
    `&origin_domain=dapp.example.com&callback=${encodeURIComponent("url:https://dapp.example.com/cb")}`;

  it("parses a tx link and flags the unverified origin domain", () => {
    const result = parseSep7Uri(txUri);
    expect(result.ok).toBe(true);
    if (!result.ok || result.request.kind !== "tx") throw new Error("expected tx");
    expect(result.request.xdr).toBe(XDR);
    expect(result.request.networkPassphrase).toBe(TESTNET);
    expect(result.request.callbackUrl).toBe("https://dapp.example.com/cb");
    expect(result.warnings.join(" ")).toContain("unverified");
    expect(isSep7Uri(txUri)).toBe(true);
    expect(isSep7Uri("https://example.com")).toBe(false);
  });

  it("adapts a tx link into an origin-less signing request the queue accepts", async () => {
    const parsed = parseSep7Uri(txUri);
    if (!parsed.ok) throw new Error("expected parse success");
    const request = sep7TxToSigningRequest(parsed.request, {
      id: "sep7-1",
      expiresAt: T0 + 60_000,
    });
    expect(request).toMatchObject({ method: "signTransaction", origin: null });

    const { queue } = makeQueue();
    const promise = queue.submit(request, {
      transportOrigin: null,
      transportKind: "sep7",
    });
    // No permission grant exists or is needed: click + review is the consent.
    await approveActive(queue, "sep7-1");
    expect((await promise).ok).toBe(true);
  });

  it("refuses to guess the network for a tx link without a passphrase", () => {
    const result = parseSep7Uri(`web+stellar:tx?xdr=${encodeURIComponent(XDR)}`);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected parse success");
    expect(result.warnings.join(" ")).toContain("public network");
    expect(
      sep7TxToSigningRequest(result.request, { id: "x", expiresAt: T0 + 1000 })
    ).toBeNull();
  });

  it("parses pay links but never adapts them into signing requests", () => {
    const result = parseSep7Uri(
      `web+stellar:pay?destination=${ACCOUNT}&amount=12.5&memo=hi&memo_type=MEMO_TEXT`
    );
    expect(result.ok).toBe(true);
    if (!result.ok || result.request.kind !== "pay") throw new Error("expected pay");
    expect(result.request.destination).toBe(ACCOUNT);
    expect(result.request.amount).toBe("12.5");
    expect(
      sep7TxToSigningRequest(result.request, { id: "x", expiresAt: T0 + 1000 })
    ).toBeNull();
  });

  it("rejects malformed SEP-7 links", () => {
    for (const bad of [
      "",
      "web+stellar:tx",
      "web+stellar:tx?xdr=!!!",
      `web+stellar:tx?xdr=${encodeURIComponent(XDR)}&xdr=${encodeURIComponent(XDR)}`,
      `web+stellar:tx?xdr=${encodeURIComponent(XDR)}&callback=${encodeURIComponent("url:http://evil.example/cb")}`,
      `web+stellar:tx?xdr=${encodeURIComponent(XDR)}&origin_domain=not_a_domain`,
      "web+stellar:pay?destination=GINVALID",
      `web+stellar:pay?destination=${ACCOUNT}&amount=-5`,
      `web+stellar:pay?destination=${ACCOUNT}&asset_code=USDC`,
      "web+stellar:unknown?x=1",
      `https://example.com/?xdr=${encodeURIComponent(XDR)}`,
    ]) {
      expect(parseSep7Uri(bad).ok).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// No real signing reachable
// ---------------------------------------------------------------------------

describe("prototype boundaries", () => {
  it("lib/dapp imports nothing from lib/wallet and no signer", () => {
    const root = path.resolve(__dirname, "..");
    for (const file of [
      "lib/dapp/signing-api.ts",
      "lib/dapp/permissions.ts",
      "lib/dapp/sep7.ts",
    ]) {
      const source = readFileSync(path.join(root, file), "utf8");
      const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
      for (const specifier of imports) {
        expect(specifier).not.toContain("wallet");
        expect(specifier).not.toContain("stellar-sdk");
      }
    }
  });
});
