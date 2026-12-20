# Changelog

All notable changes to Nyx are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **SEP-1 anchor discovery** (`lib/anchors/toml.ts`): allowlist-only HTTPS
  fetch of `/.well-known/stellar.toml` with size, timeout, and redirect
  bounds, and a bounded hand-rolled parser that validates the SEP-1 subset
  Nyx needs and fails closed on hostile or malformed files. Cross-host
  endpoints are surfaced as warnings, never silently trusted. The shipped
  allowlist is empty until a maintainer reviews the first anchor.
- **Anchor transaction status polling** (`lib/anchors/status.ts`,
  `lib/anchors/history.ts`): SEP-6/24 `/transaction` polling at a
  ≥10-second cadence with backoff, hidden-tab and locked-wallet pauses, and
  terminal-state stops. Anchor rows appear in history labelled
  `statusSource: "anchor"`, distinct from on-chain rows; an explorer link
  is shown only for a Horizon-confirmed hash.
- **dApp signing API design** (ADR 0006, `lib/dapp/`): versioned request
  lifecycle, permission grants, review-before-approve contract, bounded
  mock request queue with timeout, dedupe, replay, and rate limits, and a
  strict SEP-7 link parser. Design and prototype only — no live transport
  and no real signing is reachable.
- **Soroban contract-token balances** (`lib/soroban/balances.ts`,
  `lib/soroban/assets.ts`): read-only simulation of `balance(address)` for
  a local, user-managed contract watchlist (empty by default), exact
  BigInt i128/decimals formatting, per-asset failure isolation, and a
  clearly separated "Contract assets" section beside classic balances,
  labelled as not trustlines with no reserve implications.
- **Clipboard hygiene** (#22): every copy action goes through a shared
  helper/component with best-effort auto-clear, permission-denied manual
  fallback, screen-reader announcements, and address-fingerprint
  verification on receive and send. Secret keys no longer have a copy
  button.
- **Liquidity-pool share positions** (#50): pool-share balances render as
  distinct read-only positions with exact BigInt pro-rata reserve amounts,
  fee tier, freshness labelling, and combined direct + pool exposure.
- **Installable PWA** (#76): web app manifest, icon set including maskable
  icons, and a dismissible install prompt on the unlocked dashboard only.
  Installing changes nothing about custody; the app still starts locked.
  No service worker or offline caching.
- **Account unit tests** (#82): offline mocked-Horizon suite pinning
  `lib/stellar/account.ts` behaviour, including known malformed-payload
  gaps documented as executable pins.
- **Anchor registry, SEP-10 hardening, typed SEP-6 client, and memo byte
  counter** (#55, #56, #59, #157): the allowlist is validated at startup
  (bad entries disabled with a visible reason), each anchor's
  `stellar.toml` is merged as advertising only — capabilities are the
  intersection of allowlist and toml, SEP-38 labelled draft/indicative —
  and the directory shows loading/empty/per-anchor error states. SEP-10
  challenges are confirmed with the anchor domain and purpose before
  signing, far-future timebounds are refused, expired challenges are
  re-fetched once, and tokens are memory-only, expiry-honoured, and
  dropped on lock. The SEP-6 client types `/info`, `/deposit`,
  `/withdraw`, and `/transactions`, maps every documented error shape to
  a handled result, and validates anchor payment instructions before
  they can be acted on (never auto-sent). The send form memo field shows
  a live `n/28 bytes` UTF-8 counter.

- **Live incoming-payment watcher** (`lib/stellar/watcher.ts`): read-only
  cursor-based Horizon polling with persisted cursor, dedupe by transaction
  hash + operation index, exact BigInt stroop totals, jittered exponential
  backoff, hidden-tab pause, capped catch-up with a "showing latest" notice,
  and periodic reconciliation against the authoritative account. The header
  shows Live / Reconnecting / Offline; balances and activity update without
  a reload. Single subscription per account+network; stopped on lock.
- **Portfolio valuation display** (`lib/stellar/valuation.ts`, balance area):
  exact BigInt rational conversion of balances into an indicative XLM value
  using Horizon DEX orderbook mid-price (testnet quote source, no external
  API). Per-asset rows and totals round half-up at a fixed precision with the
  total equal to the sum of visible rows. Unpriced assets are excluded and
  listed, partial totals are labelled, stale snapshots are marked stale, and
  refresh respects visibility and rate limits. Mainnet pricing is deferred by
  ADR.
- **Privacy and network-observability design** (`docs/privacy.md`): request
  inventory with identifiers and observers, data-flow by locked/unlocked/
  background state, minimisation options with trade-offs, draft user-facing
  disclosure (pending maintainer approval), and a prioritised maintainer
  backlog. Docs-only; no network or key-handling behaviour changed.
- **Testnet deployment setup** (`netlify.toml`): Next.js runtime on Node 20
  with `NEXT_PUBLIC_STELLAR_NETWORK=testnet`, a commit-stamped build
  (`NEXT_PUBLIC_COMMIT_SHA`, shown in the footer and on `/status`), and PR
  preview deploys.
- **Always-visible network banner** on every screen, including `/create` and
  `/unlock`, stating that testnet funds have no value and that a secret key
  holding real assets must never be imported.
- **`/status` page**: active network, Horizon URL, passphrase, explorer, build
  commit, request timeout, and a one-click Horizon reachability check — so a
  tester can tell "testnet is down" from "this build is broken".
- **Horizon read retry policy** (`lib/stellar/retry.ts`): bounded exponential
  backoff for 429/5xx and connection resets on reads only. Submissions are
  never retried, because repeating a signed payment can double-spend it.
- **Release, maintainer, and Wave docs**: `docs/release.md`, `docs/wave.md`,
  `MAINTAINERS.md`, `.github/CODEOWNERS`, and ADR 0001 on the self-custody key
  decision.
- Tests for the retry policy and for the expanded submission-error mapping.

### Fixed

- `components/BalanceList.tsx` read the DOM global `window.status` instead of
  the wallet's `status`, so the "Refreshing…" indicator never appeared.
- Submission errors now map transaction-level result codes (`tx_bad_seq`,
  `tx_insufficient_fee`, `tx_too_late`, `tx_insufficient_balance`,
  `tx_no_source_account`, `tx_bad_auth`) and operation codes
  (`op_low_reserve`, `op_line_full`, `op_no_destination`, `op_malformed`) to
  plain language. A sequence conflict now refreshes the account instead of
  dead-ending the form, and rate limiting is explained rather than shown as a
  raw Horizon message.
- The send form re-reads the network base fee before signing and asks the user
  to confirm again if it changed, instead of submitting a stale fee that the
  network rejects.
- `SECURITY.md` points at GitHub private vulnerability reporting; the old
  `security@nyx-wallet.example` address was a placeholder that could not
  receive reports. Supported-versions table updated to 0.2.x.
- Removed a duplicated `0.2.0` heading from this changelog.

### Changed

- **Release runbook and regression matrix**: `docs/release.md` is now a
  step-by-step runbook with owners, preview/production verification, rollback
  decision points, and post-release monitoring; `docs/testing-checklist.md`
  maps core flows × browsers/viewports × wallet states with automated/manual
  coverage and explicit gaps. No workflow/deploy config changed.
- **Upgraded vitest to 3.2.7** (from 2.1.9). Config and APIs needed no
  changes; the suite (86 tests), lint, typecheck, and the production build
  all pass on it, and CI's Node 20 stays supported. This clears the old
  Vitest-UI / Vite / tinypool advisories; the freshly reviewed advisory
  table is in docs/security.md. ESLint stays on 8.57.1: `eslint-config-next`
  for Next 14 does not accept ESLint 9, so the ESLint/Next majors move
  together.

## [0.2.0] - 2026-10-23

Self-custody: Nyx now creates and holds its own keys, so no browser
extension is needed. Everything else — balances, sends, receive,
trustlines, history, the network config — keeps working unchanged.

### Added

- **`lib/wallet/`** — the only code that touches key material:
  `keystore.ts` generates or imports a keypair and encrypts the secret
  key with Web Crypto (AES-256-GCM, PBKDF2-SHA256 with 600,000
  iterations, fresh 16-byte salt and 12-byte IV per encryption);
  `storage.ts` persists only that encrypted blob in `localStorage`;
  `session.ts` keeps the decrypted key in memory alone, auto-locks after
  5 minutes of inactivity and when the tab closes, and signs built
  transactions re-parsed against the configured network passphrase.
- **`/create` screen**: generate a new wallet or import an existing
  secret key, with the keypair shown once and a mandatory backup tick
  before a password of at least 12 characters (strength meter)
  encrypts it.
- **`/unlock` screen**: wrong passwords get one generic message — no
  hint oracle. Protected routes redirect to `/unlock` (wallet stored,
  locked) or `/create` (none).
- **Local signing flow**: send reviews destination/asset/amount/fee,
  unlocks on demand, and signs with the in-memory key only after
  explicit confirmation. Header gains **Lock** and **Log out**; logging
  out deletes the encrypted wallet behind a backup warning.
- **Strict Content Security Policy** (`next.config.mjs`): `connect-src`
  is limited to Horizon/Friendbot hosts, `object-src`/`frame-*` are
  closed; the secret key is never logged, never in a URL, never sent to
  any server, and never written to storage in plain text.
- Unit tests for keystore round-trips, wrong-password and tampered-
  ciphertext handling, no plaintext in the stored blob, and session
  lock/auto-lock/signature behavior (86 tests total).

### Changed

- **Removed Freighter.** `@stellar/freighter-api`, the connect prompt,
  and the Freighter bridge (`lib/stellar/wallet.ts`) are gone; signing
  goes through `lib/wallet/session.ts` instead.

Until `lib/wallet/` has had a professional security review, Nyx is for
testnet use only — see [docs/security.md](docs/security.md).

## [0.1.0] - 2026-10-23

Initial open-source release: the Nyx foundation — a non-custodial Stellar
wallet for testnet, ready to grow into bill payments and fiat off-ramping.

### Added

- **Wallet connection** via the Freighter browser extension, with install
  guidance, network mismatch detection, and automatic re-read when the user
  switches accounts or networks in Freighter.
- **Balances dashboard** for XLM and issued assets, including the minimum
  reserve breakdown (1 XLM base + 0.5 XLM per trustline) and an empty state
  with a Friendbot funding link for unfunded testnet accounts.
- **Send** for XLM and trusted custom assets: address, amount, and memo
  validation, spendable-balance checks, a review step with an estimated
  network fee, Freighter signing, and a result screen with an explorer link.
  Missing-trustline rejections get a specific, actionable error.
- **Receive** screen with the public key, copy button, and a QR code in the
  brand rose color, plus a "Stellar assets only" warning.
- **Trustlines**: add a trustline by asset code and issuer, list existing
  trustlines, and remove ones with a zero balance.
- **Transaction history** with direction, asset, amount, counterparty, date,
  memo, and status; cursor-based pagination; per-row explorer links.
- **One-file network config** (`lib/stellar/config.ts`) driven by
  `NEXT_PUBLIC_STELLAR_NETWORK`; switching to mainnet is a deploy setting.
- **Environment validation** at startup with plain-language failure messages.
- Unit tests (Vitest) for validation, transaction building, history parsing,
  and environment handling, with Horizon mocked.
- Quality tooling: ESLint (`next/core-web-vitals`), Prettier, Husky +
  lint-staged pre-commit checks, GitHub Actions CI, and Dependabot. The
  CI `npm audit` step is advisory-only until pending major upgrades
  (Next 15, Vitest 3) land via Dependabot; the review of each advisory is
  in docs/security.md.
- Contributor-facing docs: architecture, security/threat model, manual
  testnet testing checklist, roadmap, and a scoped issue backlog for
  outside contributors.

[unreleased]: https://github.com/Neziahtech/Nyx/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/Neziahtech/Nyx/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Neziahtech/Nyx/releases/tag/v0.1.0

## Changelog process

This process is part of the release discipline in
[docs/release.md](docs/release.md). Keep it short and follow it on every PR.

- **Unreleased discipline.** Every user-visible or maintainer-relevant change
  lands under `## [Unreleased]` in the same PR that makes it — not in a later
  "changelog" PR. Use Keep a Changelog groups: `Added`, `Changed`,
  `Deprecated`, `Removed`, `Fixed`, `Security`. At release time the
  maintainer moves the entries under a dated `## [X.Y.Z] - YYYY-MM-DD`
  heading and starts a fresh empty `[Unreleased]` section.
- **User-facing vs internal entries.** Write one line a wallet user can
  understand: what changed and why it matters. Internal-only changes (test
  refactors, docs typos, CI chore that does not change behaviour) are
  optional; include them only when a maintainer or contributor would need
  them to understand a release. Reference the issue or PR number when useful.
  Never include secrets, private keys, signed payloads, or personal data.
- **Security fixes and disclosure.** Security entries follow
  [SECURITY.md](SECURITY.md): do not disclose an unpatched vulnerability in a
  public PR or in `[Unreleased]`. Land the fix privately or with a
  maintainer-coordinated PR, deploy the fixed build, and only then add a
  `### Security` entry that says what was fixed and which versions are
  affected — without exploit steps. Credit reporters only with their
  permission. If a GitHub advisory or CVE exists, link it. When in doubt, ask
  a maintainer through GitHub private vulnerability reporting instead of
  writing the detail in the changelog.
- **Versioning before mainnet.** Nyx is pre-mainnet and testnet-only, so
  versions are `0.x.y` under Semantic Versioning as adapted for pre-release
  software: breaking changes may land in a minor bump (`0.2.0` → `0.3.0`),
  fixes and small additions in a patch (`0.2.0` → `0.2.1`), and `1.0.0` is
  reserved for a mainnet-ready release after the professional review of
  `lib/wallet/`. Tags are annotated `vX.Y.Z` and match `package.json`.
  Changing the versioning scheme is a maintainer decision, not a
  contributor change.


---

📡 Signals: [free trading signals — daily picks](https://194-242-56-10.sslip.io/m/gh)
