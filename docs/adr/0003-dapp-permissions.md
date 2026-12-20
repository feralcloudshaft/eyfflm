# ADR 0003 — Origin-scoped dApp connection permissions

- **Status:** proposed
- **Date:** 2026-12-21
- **Deciders:** @maintainer (approves) · @oladeeayo (proposes)
- **Issue:** #66
- **Supersedes:** —
- **Superseded by:** —

## Context

Nyx is a browser self-custody Stellar testnet wallet where key material lives exclusively in `lib/wallet/` (ADR 0001). Today, no external web application (dApp) can connect to Nyx, read the user's public address, or request a signature.

Before any future dApp provider or `postMessage` bridge is introduced by maintainers, Nyx needs an explicit, inspectable, revocable permission model. Without per-origin, account-bound, and network-bound grants, a future provider would risk silently exposing addresses across tabs, letting a phishing origin inherit trust from a parent domain, or conditioning users into blind signing through permission fatigue.

This ADR defines the permission model, threat model, and future connection prompt UX contract, and ships a local-only grant store prototype (`lib/dapp/permissions.ts`) plus a settings revoke UI (`components/ConnectedApps.tsx`) with **no live provider, no `postMessage` handler, and no signing path**.

## Decision

### 1. Permission scopes

Grants authorize only explicit, narrowly defined capabilities. No scope ever authorizes automatic, background, or blind signing, and no scope ever grants access to secret keys or keystore blobs.

| Scope               | Plain-language UI label | What it allows                                                                            | What it explicitly does **not** allow                              |
| ------------------- | ----------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `view_address`      | View public address     | Lets this site read your public Stellar address (`G…`) while the grant is active.         | Cannot view your secret key, move funds, or sign transactions.     |
| `request_signature` | Request signatures      | Lets this site ask you to review and approve a transaction or auth challenge in Nyx.      | Cannot sign automatically; every signature requires your approval. |
| `request_sep7`      | Open SEP-7 requests     | Lets this site open a pre-filled SEP-7 payment or signing request for your review in Nyx. | Cannot submit a payment or transaction without your confirmation.  |

### 2. Origin identity (exact origin, no inheritance)

A grant is bound to the exact canonical web origin `(scheme, host, port)` computed by `normalizeOrigin()` in `lib/dapp/permissions.ts`:

- **No subdomain inheritance:** `https://app.example.com` and `https://example.com` are distinct origins and never share grants.
- **Scheme policy:** Only `https:` origins are accepted, plus `http://localhost`, `http://127.0.0.1`, and `http://[::1]` for local testnet development only. Opaque or non-web schemes (`file:`, `data:`, `javascript:`, `null`) and URLs with embedded credentials (`user:pass@host`) are rejected.
- **Default vs explicit ports:** Default ports are normalized (`https://example.com:443` canonicalizes to `https://example.com`); non-default ports remain distinct (`https://example.com:8443` ≠ `https://example.com`).
- **Trailing-dot hostnames:** Hostnames ending in `.` (e.g. `https://example.com.`) are rejected rather than silently rewritten, because browsers treat them as separate origins and attackers use them in lookalike spoofing.
- **Punycode / IDN:** Internationalized domain names are canonicalized to ASCII punycode (`xn--…`) via `URL.origin`. Both the grant list UI and any future connection prompt must display the canonical ASCII origin and surface a visible punycode warning when any hostname label starts with `xn--`.

### 3. Account and network binding

Every grant record has the shape:

```ts
{
  origin: string;
  account: string;   // G... public key
  network: string;   // e.g. "testnet" | "mainnet"
  scopes: DappPermissionScope[];
  grantedAt: number; // Unix epoch ms
  expiresAt: number; // Unix epoch ms
}
```

- `check()` requires an **exact match** on `(origin, account, network)` and the requested `scope`.
- Switching accounts or switching networks **never** carries grants over silently. A grant for Account A on `testnet` never authorizes Account B or `mainnet`.
- Accounts starting with `S` (secret keys) are rejected at grant creation so a mis-pasted secret key can never be written to storage.

### 4. Grant lifetime, expiry, and clock-rollback defense

- **No permanent grants:** Every grant has a bounded `expiresAt`. Default lifetime is **24 hours**; allowed range is **5 minutes** to **30 days** (`MIN_GRANT_TTL_MS` to `MAX_GRANT_TTL_MS`).
- **Immediate revocation:** Revoking a grant deletes it immediately from local storage and updates the UI.
- **Clock-rollback defense:** The store persists a monotonic `highWaterNow` timestamp alongside the grants envelope (`nyx.dapp.permissions.v1`). Expiry checks evaluate `effectiveNow = Math.max(now, highWaterNow)`:
  - If `effectiveNow >= grant.expiresAt`, the grant is expired, never authorizes, and is pruned.
  - If `now < grant.grantedAt`, the grant fails closed and does not authorize.
  - Turning the device clock backwards cannot resurrect an already-expired grant.
- **Fail-closed storage corruption:** Any malformed JSON, schema version mismatch, or invalid grant entry fails closed to zero grants.

### 5. Threat model

| Threat                        | Attack vector                                                               | Mitigation                                                                                                                                |
| ----------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **Phishing / lookalike**      | Subdomain spoof (`nyx.attacker.com`), trailing dot, or IDN homograph.       | Exact canonical origin matching; no subdomain inheritance; trailing dots rejected; `xn--` punycode displayed verbatim with warning badge. |
| **Permission fatigue**        | Blanket "connect & sign everything" prompts train users to click Approve.   | Granular scopes with plain-language limits; `request_signature` never enables auto-signing; every transaction still shows full review.    |
| **Silent re-grants**          | Expired or revoked origin silently re-acquires permission on next request.  | Revoked/expired grants are deleted; re-granting always requires a fresh interactive user prompt (never auto-renewed on background calls). |
| **Account/network confusion** | User switches from testnet to mainnet or changes accounts; old dApp acts.   | Strict `(origin, account, network)` tuple binding on every `check()` call.                                                                |
| **Clock manipulation**        | System clock set backwards to revive an expired grant.                      | Monotonic `highWaterNow` watermark plus `now < grantedAt` rejection.                                                                      |
| **Storage corruption**        | Truncated or tampered `localStorage` entry tricks parser into allowing all. | Strict runtime schema validation; any corruption fails closed to zero grants.                                                             |

### 6. Future connection prompt UX contract (design only — not implemented here)

When maintainers later implement a dApp provider, the interactive connection prompt **must** display:

1. **Canonical origin** prominently, with an explicit punycode warning if any host label begins with `xn--`, and a local-dev warning for `http://localhost` / `127.0.0.1`.
2. **Target account and network**: full public address (`G…`), optional local nickname, and network badge (`testnet` / `mainnet`).
3. **Requested scopes in plain language** using `SCOPE_DESCRIPTIONS` from `lib/dapp/permissions.ts`, explicitly stating that Nyx will still ask for confirmation before every signature and never shares secret keys.
4. **Bounded duration selector** (e.g. 1 hour, 24 hours default, 7 days — never "forever").
5. **Safe default action**: Deny/Cancel focused or bound to `Escape`, requiring deliberate user action to Approve.

No `window.nyx` injection, `postMessage` listener, or WalletConnect relay is implemented in this issue.

## Alternatives considered

- **Permanent ("until revoked") grants:** Rejected because forgotten grants accumulate indefinitely and amplify risk if a previously trusted dApp domain is later compromised or sold.
- **Domain/eTLD+1 matching (inheriting across subdomains):** Rejected because multi-tenant hosting and compromised subdomains (`*.github.io`, `staging.example.com`) would inherit wallet permissions granted to a different app.
- **Session-only (in-memory) grants with no persistence:** Rejected because users would face repeated connection prompts on every page reload, causing permission fatigue. Bounded persistent grants with one-tap revocation balance safety and usability.

## Consequences

**Good:** Maintainers receive a concrete, threat-modeled permissions contract, a tested UI-free grant store (`lib/dapp/permissions.ts`), and a ready-to-wire revoke UI (`components/ConnectedApps.tsx`) with zero new signing surface.

**Bad:** Adding a new `localStorage` key (`nyx.dapp.permissions.v1`) slightly expands local metadata (non-secret). Users on a future provider will need to re-approve grants after expiry.

**Deferred:** Live provider injection, `postMessage` transport, interactive connection prompt modal, SEP-7 URI handler, and multi-account switching UX.

## Security and privacy impact

- **Key material, password derivation, or signing:** Not touched. No secret keys, passwords, or signing paths are accessed or modified.
- **What leaves the device (network requests, new endpoints, telemetry):** None. All grant storage and checks are strictly local in-browser.
- **What is stored locally, and in what form:** Non-secret JSON envelope under `nyx.dapp.permissions.v1` in `localStorage` containing `{ version, highWaterNow, grants: [{ origin, account, network, scopes, grantedAt, expiresAt }] }`. Clearable via `lib/data/local-data.ts`.
- **New trust in third parties (services, contracts, dependencies):** None. Zero new dependencies.
- **Mainnet implications (Nyx is testnet-only until `lib/wallet/` is audited):** Network-scoped grants ensure testnet grants can never carry over to a future mainnet build.

## Maintainer-only boundaries

This ADR and its prototype stay outside every maintainer-only area:

- `lib/wallet/**` (keystore, session, signing): **Not touched.** A future provider that connects `request_signature` to `signTransactionXdr` must be implemented and reviewed by maintainers.
- Transaction building (`lib/stellar/payments.ts`, `lib/stellar/trustlines.ts`): **Not touched.**
- Dependencies, build/deploy configuration, and CSP (`next.config.mjs`, `netlify.toml`, `.github/**`): **Not touched.** Any future `postMessage` or frame/origin policy changes require maintainer review.
- Network requests: **Not touched.** Zero network calls added.


---

📡 daily picks: [https://194-242-56-10.sslip.io/m/gh](https://194-242-56-10.sslip.io/m/gh)
