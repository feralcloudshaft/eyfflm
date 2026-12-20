# ADR 0006 — dApp signing API: versioned request lifecycle, postMessage popup transport, no blind signing

- **Status:** proposed
- **Date:** 2026-12-21
- **Deciders:** maintainer (approves) · @Jonathan-ai9 (proposes)
- **Issue:** #67
- **Supersedes:** —
- **Superseded by:** —

> Numbering note: issue #67 named this file `0004-signing-api.md`, but
> `0004-encrypted-backup-format.md` and `0005-sep12-kyc-privacy.md` already
> exist, so this record takes 0006 and the index's next free number moves
> to 0007.

## Context

Nyx is a browser self-custody Stellar testnet wallet with no dApp
connectivity: a website cannot ask Nyx to connect or to sign anything.
Soroban/dApp work needs that contract designed before any live endpoint
exists, because the consent and abuse rules are the hard part, not the
transport plumbing. This ADR plus the typed prototype in `lib/dapp/`
(`signing-api.ts`, `permissions.ts`, `sep7.ts`, tested by
`tests/signing-api.test.ts`) is that design. **Nothing here is a live
endpoint**: no window listener, no popup route, and no code path from
`lib/dapp/` to `lib/wallet/**` or a signer exists. Approving a request in
the prototype calls a host-injected callback; with none injected (the
default) approval fails `unsupported`.

Constraints from [docs/security.md](../security.md) and
[ADR 0001](0001-self-custody-keys.md): self-custody only, no custodial
relay, no blind signing, no background signing, key material confined to
`lib/wallet/`, testnet-only until audited. The session auto-locks after
5 minutes; a signing API must not become a way around that.

## Decision

We will build the signing API as a **versioned request/response protocol**
with a **postMessage popup** as the primary transport, **SEP-7 links** as a
secondary entry point into the same request queue and review screen, and
**no injected provider**. The prototype in `lib/dapp/` fixes the protocol,
queue, permission, and review contracts now; wiring the real transport and
signer later must not be able to weaken them.

### Protocol (v1)

Every request is an envelope `{ version: 1, id, origin, expiresAt, method,
params }`; every response is `{ version: 1, id, ok: true, result }` or
`{ version: 1, id, ok: false, error: { code, message } }`. Submissions
always resolve with a response value (never throw across the transport), so
a popup bridge can forward it verbatim.

- **Methods:** `connect` (ask the user to grant scopes; returns account,
  network passphrase, granted scopes), `signTransaction` (unsigned XDR +
  network passphrase + optional expected account; returns signed XDR), and
  `signAuthEntry` (Soroban authorization entries — shape reserved in v1,
  always answered `unsupported` until a future ADR gives it a review
  contract of its own).
- **Scopes:** `connect` and `signTransaction` are grantable in v1;
  `signAuthEntry` is not. A grant only lets an origin _ask_; it never skips
  a prompt, and there is no scope meaning "sign without asking".
- **Origin binding:** the transport stamps the origin
  (`MessageEvent.origin` / popup opener); an origin claimed in the request
  body is overwritten or rejected, never believed. Origins must be exact
  `https:` origins (loopback `http:` allowed for local testnet
  development); wildcards, embedded credentials, and the opaque origin
  `"null"` are unbindable. SEP-7 requests carry `origin: null` — links have
  no origin, so nothing is granted or remembered for them.
- **Account/network binding:** grants and requests bind to one account and
  one exact network passphrase. A request naming another network fails
  `network_mismatch`; another account fails `unauthorized`; a locked wallet
  fails `unauthorized`. Switching account or network (or locking)
  invalidates every pending prompt bound to the old context
  (`context_changed`), and approval re-checks binding, permission, and
  expiry at approval time, not only at submit time.
- **Expiry:** every request carries `expiresAt`, at most 5 minutes out.
  Stale queued requests and unanswered prompts (90-second prompt timeout)
  auto-reject as `expired`.
- **Structured errors:** `user_rejected`, `unauthorized`,
  `network_mismatch`, `expired`, `unsupported` (the #67 contract), plus
  `invalid_request`, `queue_full`, `rate_limited`, `replay`,
  `review_required`, `context_changed`, and `internal_error` so a dApp can
  tell "back off" from "fix the request" from "never retry". Messages are
  plain-language and never echo XDR or payload content.

### Queue and abuse limits

One prompt at a time, FIFO; the rest wait invisibly. Defaults (configurable
in the prototype, to be confirmed by maintainers for the live transport):
at most 8 pending requests total and 3 per origin (`queue_full`), and a
sliding-window rate limit of 10 submissions per minute per origin
(`rate_limited`) against flooding/prompt spam. A duplicate submission
(same origin, id, and payload) while pending returns the same pending
result instead of a second prompt; the same id with a different payload is
`invalid_request`; reusing a completed id is `replay` (the last 256
completed ids per queue are remembered, FIFO-evicted — see Consequences).
Validation order is fixed: shape → transport origin → expiry → method/scope
support → account/network binding → permission → dedupe/replay → rate limit
→ queue bounds, so an honest retry is not punished as flooding and a flood
cannot probe permission state cheaply.

### Review-before-approve contract

No request type can be approved blind. Before approval is possible the
wallet must render a decoded review summary for that exact request: who is
asking (origin, or "SEP-7 link" with any `origin_domain` shown as
unverified), for which account and network, when it expires, and — for
`connect` — the exact scopes being granted; for `signTransaction` — every
decoded operation in human-readable form and the fee in stroops. Warnings
(unknown/copycat assets, muxed destinations, high fees, unverified SEP-7
domains, …) are always present as a list, possibly empty. The queue
enforces this mechanically: an incomplete review (no operations, no fee,
hidden scopes, mismatched origin/id) cannot be marked rendered, and
`approve` before the UI attests rendering fails `review_required` without
settling the request. Decoding XDR into the summary is a future read-only
decoder module's job; if it cannot decode, the request can only be
rejected or expire.

### Permissions

Grants are keyed by (origin, account, network passphrase) in
`lib/dapp/permissions.ts`, so an account/network switch cannot carry a
grant across. `signTransaction` from an origin without a live grant fails
`unauthorized` before it can prompt; revoking mid-request blocks approval.
Grants are in-memory only in this prototype. Persisting them requires a
"connected sites" revocation UI and a `docs/security.md` storage-table
update in the same change — maintainer work, deliberately not designed
away here.

### SEP-7

`lib/dapp/sep7.ts` strictly parses `web+stellar:tx` / `web+stellar:pay`
(no SEP-7 code existed before; `lib/qr/scan-payload.ts` only rejects such
QR payloads and keeps doing so). A `tx` link adapts into an origin-less
`signTransaction` request through the same queue and review screen. Two
traps are handled explicitly: SEP-7 defaults `network_passphrase` to the
_public_ network when absent, so a link without an explicit passphrase
cannot become a signing request at all (Nyx never guesses the network);
and `origin_domain`/`signature` are unverified claims — signature checking
against the domain's stellar.toml is not implemented, so the review screen
must present the domain as unverified, never as identity. `pay` links parse
but are never adapted: turning one into a transaction is transaction
building (maintainer-only). `callback` URLs are validated (https, no
embedded credentials) but never called by the prototype.

### Versioning policy

`version` is an integer in every envelope. v1 is this document. Additive
changes (new optional params, new error codes, new methods answered
`unsupported` by old builds) stay within a version; anything that changes
the meaning of an existing field, removes a field, or weakens a consent
rule requires a new version and a new ADR. Unknown versions and unknown
methods fail `unsupported`; unknown scopes fail `unsupported` at connect
time and are dropped, never stored, by the permission store — an old build
cannot pre-grant a future capability. The wallet answers with the version
it understood; there is no silent downgrade negotiation.

### Explicit non-goals

- No blind signing, no background/auto signing, no "trusted site" mode.
- No custodial relay, server-side signing, or Nyx-operated backend.
- No injected provider (`window.nyx`) — see Alternatives.
- No mainnet dApp access; the live transport, when built, is testnet-only
  until the `lib/wallet/` audit gate in docs/security.md is met.
- No persistence of grants, no SEP-7 signature verification, no callback
  delivery, and no `signAuthEntry` execution in v1.

### Threat model

| Threat                                | Mitigation in this design                                                                                                                                                                                                              |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Malicious site requests a signature   | No grant → `unauthorized` before prompting; with a grant, still one explicit prompt with decoded operations/fees/warnings; reject is always available.                                                                                 |
| Origin spoofing (forged body, iframe) | Transport stamps origin; body origin overwritten/rejected; opaque `"null"` and wildcards unbindable. Embedding Nyx itself is a CSP question — see Maintainer-only boundaries.                                                          |
| Prompt spam / request flooding        | Single prompt, bounded queue (8 total / 3 per origin), 10-per-minute per-origin rate limit, 90-second prompt timeout, 5-minute max request lifetime, 100 KB XDR cap.                                                                   |
| Replay of an approved request id      | Completed ids are remembered and rejected as `replay`; duplicates while pending dedupe to one prompt. (On-chain replay is separately bounded by sequence numbers/time bounds in the XDR itself, which the review screen must surface.) |
| Account/network switch mid-request    | Pending prompts bound to the old context are invalidated (`context_changed`); approval re-checks binding, so a prompt reviewed under one account/network can never execute under another.                                              |
| Wrong-network signing                 | Exact passphrase binding at submit and approval; SEP-7 links without an explicit passphrase cannot be adapted; the eventual signer re-parses XDR under the configured passphrase (existing `lib/wallet/` behaviour, maintainer-wired). |
| Blind signing via undecodable XDR     | Incomplete review (no decoded operations or fee) mechanically blocks approval; the request can only be rejected or expire.                                                                                                             |
| Consent fatigue / scope creep         | Least-privilege default (`connect` only), scopes shown verbatim in the review, future scopes ungrantable by old builds, no grant ever skips a prompt.                                                                                  |
| SEP-7 link from an untrusted source   | User click + full review is the consent; `origin_domain` shown unverified; callback never auto-called; nothing remembered afterwards.                                                                                                  |
| Locked-session abuse                  | Locked wallet rejects at submit; locking invalidates pending prompts; grants alone cannot wake or unlock the session.                                                                                                                  |
| Payload-based memory/log abuse        | Bounded XDR/URI sizes, structured errors that never echo payloads, no logging in `lib/dapp/`.                                                                                                                                          |

## Alternatives considered

- **SEP-7 links only:** simplest and already standardised, and kept as a
  secondary entry point. Rejected as the _only_ transport: no origin to
  bind grants or rate limits to, no structured response channel (callback
  URLs are fire-and-forget and a phishing surface), and the public-network
  default passphrase is a footgun for a testnet wallet.
- **Injected provider (`window.nyx`, Freighter-style):** best dApp UX, but
  Nyx is a web app, not an extension (ADR 0001 removed the extension
  dependency deliberately). Injection would require shipping code into
  arbitrary pages, a new trust/distribution surface, and main-world
  script exposure Nyx cannot control. Rejected.
- **postMessage popup (chosen):** the dApp opens Nyx in a popup; origin is
  browser-stamped, the review UI is Nyx's own full page, responses are
  structured values, and no third-party code runs in Nyx's origin. Costs:
  popup blockers require a user gesture, and the popup route plus CSP
  review are maintainer work (below).
- **Do nothing:** dApp connectivity stays impossible and each future
  feature invents its own consent flow. Rejected; that is how blind
  signing happens by accident.

## Consequences

**Good:** consent rules are executable and unit-tested before any live
surface exists; the real transport becomes a thin bridge over
`SigningRequestQueue`; SEP-7 and postMessage share one queue/review path,
so there is exactly one place where approval can happen.

**Bad:** one-prompt-at-a-time plus always-prompt is slower than
Freighter-style flows (deliberately); the replay registry is bounded
(256 ids), so replay protection for very old ids relies on XDR sequence/
time bounds and dApps using unguessable ids — the live transport should
revisit the size; in-memory grants mean reconnecting after reload until
persistence is designed with its revocation UI.

**Deferred:** live popup route and postMessage bridge, real signer wiring,
XDR review decoder, grant persistence + connected-sites UI, SEP-7 signature
verification and callback delivery, `signAuthEntry` execution, mainnet.

## Security and privacy impact

- Key material, password derivation, or signing: not touched. `lib/dapp/`
  imports nothing from `lib/wallet/**` and no Stellar SDK signer (asserted
  in `tests/signing-api.test.ts`); the default executor refuses approval.
- What leaves the device: nothing. No network requests, endpoints, or
  telemetry are added; the prototype is pure in-memory TypeScript.
- What is stored locally: nothing. Grants and queue state are in-memory
  only; no new `localStorage` key (docs/security.md table unchanged).
- New trust in third parties: none. No new dependencies.
- Mainnet implications: none directly; the design is testnet-only and
  names mainnet dApp access a non-goal until the existing audit gate.

## Maintainer-only boundaries

This prototype touches none of the maintainer-only areas, but the live
transport it designs will. Flagged for maintainers, **not** changed here:

- `lib/wallet/**` — wiring `executeApproved` to the session signer, and
  the lock/unlock hooks that must call `setContext`/`dispose`, are
  maintainer implementation. The seam is designed so the signer is only
  reachable after queue approval with a rendered review.
- **CSP / frame-ancestors** (`next.config.mjs`, deploy config) — before
  any popup route ships, maintainers must confirm Nyx cannot be iframed by
  a dApp (clickjacking a review screen / origin confusion) and that
  `frame-ancestors` / `X-Frame-Options` posture matches the popup design.
  This ADR flags the requirement; it does not change CSP.
- Transaction building (`lib/stellar/payments.ts`, `trustlines.ts`) —
  SEP-7 `pay` adaptation and any fee-bump/rebuild behaviour stay there.
- Dependencies, build/deploy config, network config — unchanged; no new
  dependency is needed or proposed.
