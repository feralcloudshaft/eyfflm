# Security

This is the developer-facing security document. The user/reporting-facing
version is [SECURITY.md](../SECURITY.md). For plain-language user answers, see the
[security FAQ](security-faq.md).

> Status: Nyx holds user keys (encrypted) and has **not** had a professional
> security review. It is testnet-only until one has happened.

## localStorage keys

Nyx writes the keys below to `localStorage` (among others documented in their owning modules). No other module may add a key without updating this table and `lib/data/local-data.ts`.

| Key                            | Module                       | Clearable via data panel     | Contents                                                                                                                              |
| ------------------------------ | ---------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `nyx.keystore.v1`              | `lib/wallet/storage.ts`      | **No** — wallet removal only | AES-256-GCM encrypted wallet blob (version, KDF params, salt, IV, ciphertext, public key). Never contains the plaintext secret key.   |
| `nyx.contracts.recent.v1`      | `lib/soroban/recent.ts`      | Yes                          | JSON array of up to 8 recent contract simulation entries: `contractId`, `functionName`, `lastUsedAt`. Never contains argument values. |
| `nyx.backup-verification.v1`   | `lib/backup-verification.ts` | Yes                          | Non-secret verified/unverified flag keyed to the public key, with timestamp. Never contains the secret key or any part of it.         |
| `nyx:anchors:sep24:pending:v1` | `lib/anchors/sep24.ts`       | Yes                          | JSON object of in-progress SEP-24 anchor deposit/withdraw session IDs. Never contains SEP-10 tokens or funds.                         |
| Key                            | Module                          | Clearable via data panel     | Contents                                                                                                                              |
| ------------------------------ | ------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `nyx.keystore.v1`              | `lib/wallet/storage.ts`         | **No** — wallet removal only | AES-256-GCM encrypted wallet blob (version, KDF params, salt, IV, ciphertext, public key). Never contains the plaintext secret key.   |
| `nyx.contracts.recent.v1`      | `lib/soroban/recent.ts`         | Yes                          | JSON array of up to 8 recent contract simulation entries: `contractId`, `functionName`, `lastUsedAt`. Never contains argument values. |
| `nyx:anchors:sep24:pending:v1` | `lib/anchors/sep24.ts`          | Yes                          | JSON object of in-progress SEP-24 anchor deposit/withdraw session IDs. Never contains SEP-10 tokens or funds.                         |
| `nyx.notifications.prefs.v1`   | `lib/notifications/incoming.ts` | Yes                          | Opt-in boolean flags (`enabled`, `detailed`) for local incoming-payment notifications. Default off.                                   |
| `nyx.notifications.seen.v1`    | `lib/notifications/incoming.ts` | Yes                          | Per-account last-seen Horizon paging token and bounded list of operation IDs for deduplication. Never contains amounts or balances.   |
| `nyx.locale.v1`                | `lib/i18n/messages.ts`  | Yes                          | Selected UI language code (`en`, `ar`). Non-secret display preference; does not affect lock, session, or keystore state.              |

**Rules**:

- `nyx.keystore.v1` must never be removed by the data panel. Its removal path is the Log-out / wallet-removal flow in `lib/wallet/storage.ts`.
- Stored values are sized (by UTF-16 byte count) but never read back or rendered in the data panel (`lib/data/local-data.ts`).
- Unknown keys (from future features or third-party code sharing the same origin) appear by name and size only.

## Key handling

- Nyx is **self-custody**: the keypair is generated in the user's browser
  (`Keypair.random()`) or imported from a secret key the user pastes, and is
  encrypted before it ever touches storage. All key material is confined to
  `lib/wallet/` — `keystore.ts` (crypto), `storage.ts` (encrypted blob only),
  `session.ts` (in-memory unlocked key), and `wallet.ts` (lifecycle). No
  other module accepts, stores, or transmits a secret key.
- **Encryption:** AES-256-GCM with a key derived from the user's password via
  PBKDF2-SHA256 at 600,000 iterations, a random 16-byte salt and random
  12-byte IV per encryption. The stored blob (`nyx.keystore.v1` in
  localStorage) contains version, KDF/cipher names, iteration count, salt,
  IV, ciphertext, and the public key (non-secret, so the unlock screen can
  identify the wallet). The plaintext key is never persisted anywhere, never
  logged, never placed in a URL, and never sent to any server — the app has
  no backend and Horizon never sees the key, only the signed transaction.
- **GCM authentication** means a wrong password and a tampered blob fail
  identically, and the UI deliberately shows one generic message; there is
  no oracle distinguishing "correct blob, wrong password" from "damaged
  data".
- **Session:** after unlock, the keypair lives only in a module variable. It
  is cleared on **Lock**, by the 5-minute inactivity auto-lock, on tab close
  (memory disappears; a `beforeunload` hook clears it eagerly), and on
  **Log out**, which additionally deletes the stored blob.
- **One-time exposure by design:** the create screen displays the secret key
  exactly once for backup, held only in component state, and requires an
  explicit "I've saved my secret key" confirmation before the password step.
- **Abandonment guard (create flow):** while the secret key is on screen and
  not yet confirmed as saved, a `beforeunload` prompt, a same-origin link
  click check, and a browser-Back confirmation warn that the key will not be
  shown again. The guard holds no data (it never reads, stores, logs, or
  puts the secret in the URL) and disarms after confirmation. Browsers may
  ignore `beforeunload` before any interaction, and some mobile swipe-back
  gestures bypass page scripts, so it is a safeguard, not a guarantee.
- **Asset display preferences are non-secret:** pinned assets and the
  hide-zero toggle are stored in localStorage under
  `nyx.assetprefs.v1:<network>:<public key>` (public data only), never
  synced, and fall back to defaults if missing, corrupted, or a different
  version.
- No secret keys, passphrases, or tokens belong in `.env` — the only
  required variable (`NEXT_PUBLIC_STELLAR_NETWORK`) is public and inlined
  at build time.

## External links

All links that leave Nyx must use the shared ExternalLink component.
It accepts only absolute HTTPS URLs whose origin exactly matches the
configured Stellar explorer or (on testnet) Friendbot origin. URLs containing
embedded usernames or passwords are rejected even if their apparent origin
would otherwise be allowlisted. Invalid, insecure, and non-allowlisted URLs
render as non-clickable text.

Allowed links open in a new tab with both noopener and noreferrer, and
include a screen-reader-only notice that a new tab will open. Do not create
explorer or Friendbot URLs by concatenating strings in UI components:
use explorerTxUrl, explorerAccountUrl, or friendbotAccountUrl from
lib/stellar/config.ts. The Friendbot helper uses URL query parameters so
the account address is encoded correctly. The repository audit test scans
all source files under app/ and components/ for raw external anchors;
new external destinations must be routed through ExternalLink.

## Trust model

| Component                  | Trust assumption                                                                                                                                            |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The user's device          | Trusted for OS/browser integrity. A compromised device (keylogger, malicious extension, XSS) can capture the password or an unlocked session                |
| The user's password        | The sole secret protecting the stored key; there is no recovery path other than the secret key backup                                                       |
| Horizon (SDF public nodes) | Trusted for reads; transaction outcomes are verifiable via explorer links                                                                                   |
| Network passphrase         | Bound at build time in `config.ts`; `signTransactionXdr` parses the XDR under that passphrase, so a transaction built for another network cannot be signed  |
| Assets the user trusts     | The user chooses; UI surfaces the issuer address for every non-native asset so a fake asset with a copied code is visible                                   |
| Federation domains         | Whoever controls a domain's stellar.toml/federation server controls where its names resolve; Nyx binds answers to the typed domain and demands confirmation |

## Threat review

**1. Transaction tampering between build and sign.**
The unsigned XDR is opaque and complete: operations, destination, amount,
memo, sequence, fee, and time bounds are all fixed before signing. Nyx shows
those same values on the review screen and signs only after the user
confirms. The 30-second timeout (`setTimeout(30)`) bounds replay of a stale
build.

**2. Wrong-network signing.** The transaction is parsed from XDR against
`stellarConfig.networkPassphrase` inside `signTransactionXdr` before the key
signs it, so a blob built for another network fails there rather than being
signed.

**3. Stolen stored blob.** The localStorage blob is AES-GCM-encrypted with a
PBKDF2-hardened password; offline cracking requires 600,000 SHA-256
derivations per guess. Weak passwords remain the practical risk — the UI
requires ≥12 characters (`MIN_PASSWORD_LENGTH`) and runs a local, UI-free
strength estimator (`lib/wallet/password-strength.ts`) that penalizes common
passwords, repetitions, sequences, keyboard walks, and public-key substrings
with actionable feedback. No password leaves the browser or is logged or
persisted. A leaked blob plus a weak password is equivalent to a leaked key.

**4. Live-session abuse.** While unlocked, any script running in the page or
anyone at the screen can sign. Mitigations: the short inactivity lock,
signing only behind an explicit confirmation step, and CSP (see **7**).
Locking eagerly on tab close bounds drive-by timing.

**5. Overspend / float rounding.** Amount checks use exact integer
(stroop-scale `BigInt`) comparisons in `validation.ts`; spendable balance
is `total − reserve`, never the raw balance.

**6. Memo smuggling.** Memos are validated to ≤28 UTF-8 bytes both in the
UI and again inside `buildSendTransaction`.

**7. XSS.** Next.js escapes rendered content; no `dangerouslySetInnerHTML`
anywhere. A strict Content-Security-Policy ships in production
(`next.config.mjs`): `default-src 'self'`, no remote or eval scripts, no
frames, no foreign form targets, and `connect-src` limited to same-origin,
the Horizon/Friendbot hosts, and HTTPS generally — the last because
SEP-0002 federation must reach arbitrary user-entered domains (see **10**);
`script-src` stays locked to `'self'`, so the widened connect-src only
matters after an XSS that CSP already failed to stop. XSS remains the main
theoretical path to session abuse and is the highest-priority item for
external review.
`script-src` still allows `'unsafe-inline'`: removing it needs a per-request
nonce, and a nonce is only safe once routes are dynamically rendered — a
build-time nonce baked into prerendered HTML will not match the per-request
header and blocks the whole bundle. That upgrade is tracked, not skipped.
HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy` and
COOP ship alongside the CSP; `docs/release.md` requires checking them on the
deployed document, because a header that is configured but not served is
invisible in the UI.

**9. Transient Horizon failures.** Public Horizon rate-limits and returns
5xx under load. Reads retry with bounded exponential backoff on 429/5xx and
connection resets (`lib/stellar/retry.ts`); timeouts are not retried, because
the timeout is our own budget and retrying would leave the UI waiting longer.
Submissions are **never** retried: repeating a signed payment can double-spend
it, so a rejected submission goes back to the review screen instead.

**8. Supply chain.** Exact-pinned dependencies, lockfile committed,
`npm audit --audit-level=high` in CI, Dependabot weekly PRs. Review tiers,
the lockfile-diff reading guide, and the compromised-package runbook live
in [supply-chain.md](supply-chain.md).

**10. Federation spoofing (SEP-0002).** A `name*domain` destination trusts
whoever controls that domain: a compromised or lookalike domain resolves
to an attacker's account, and no cryptography in the protocol prevents it.
Mitigations in `lib/stellar/federation.ts` and the send form:

- **Domain policy:** plain DNS hostnames only. Non-ASCII (homograph)
  domains are rejected outright rather than warned about — the punycode
  (`xn--…`) form of a genuine international domain still works, and the
  confirmation panel shows the exact domain. Embedded credentials, ports,
  IP literals, and underscores are rejected.
- **Domain binding:** `stellar.toml` is fetched over HTTPS from the exact
  domain typed. Redirects are followed manually and every hop is
  re-validated — an intermediate hop to plain HTTP or a different host is
  rejected even if it redirects back, and a redirect the browser hides
  behind an opaque response is rejected as unverifiable (so a same-host
  redirecting endpoint fails closed in the browser). A non-HTTPS
  federation endpoint, or one pointing at localhost/an IP literal, is
  likewise rejected. When the server echoes `stellar_address`, it must
  match the queried name and domain. Each request has one deadline
  covering all hops and reading the body, so a slow-drip response times
  out as a typed error instead of hanging the lookup.
- **Strict answer validation:** account id StrKey checksum, memo
  type/value. Muxed (M…) accounts are rejected, never truncated to the
  base account. ID/hash memos are rejected because the send builder only
  attaches text memos — sending without a required memo can lose funds at
  exchanges/anchors, so a required text memo is applied and locked in the
  UI while the federated destination stands.
- **No general TOML parser on remote input:** only the single top-level
  `FEDERATION_SERVER` key is extracted with a strict line parser
  (duplicates/malformed values rejected), so the SDK's transitive `toml`
  advisory stays off the used path. Response bodies are size-capped and
  every request times out.
- **Confirmation + freshness:** the UI shows the full resolved account id,
  domain, and required memo, and requires explicit confirmation.
  Resolutions cache for 60 seconds with explicit expiry; entering review
  re-resolves, and a changed account/memo blocks submission until the user
  re-confirms. Failures map to specific messages and never fall back to
  treating the input as a raw address.
- **CSP tradeoff:** federation needs `connect-src https:` (arbitrary
  domains by design). `script-src` remains `'self'`-only; the widened
  connect-src is an exfiltration channel only in a post-XSS world.

**11. Secret-key paste into destination field.**
`classifyDestinationInput` in `validation.ts` runs on every paste and
change event in the send form's destination field before the value reaches
state, validation, or review. It detects four problem cases:

- **Secret seed (S…, 56 chars):** the field is cleared immediately, the value
  is never stored in React state, never echoed in the UI, never logged, and
  never sent anywhere. The only output is a fixed warning: _"That looks like
  a secret key — never share it. If you pasted it anywhere public, move your
  funds to a new wallet immediately."_ The classifier flags on structural
  shape (S + 56 chars) rather than requiring a valid checksum, so a
  corrupted or partial secret paste is still caught.
- **Muxed address (M…):** cleared with a specific "unsupported" message
  telling the user to ask for the base G… address. This prevents silent
  fund loss from truncation, consistent with the federation resolver's own
  muxed-rejection policy (threat **10**).
- **Internal whitespace / control characters:** cleared with a prompt to
  re-paste the unbroken address. Outer whitespace is silently trimmed so a
  valid address with a trailing newline from a chat app works without user
  action.
- **Any other invalid input:** left in the field for the existing
  field-level validator to describe at review time; the paste guard does not
  produce a redundant second message for these.

Normal typing and autofill of valid addresses are unaffected. Federation
(`name*domain`) values bypass the classifier only after the secret-key check
passes, and only for a well-formed `name*domain` (non-empty parts on both
sides of `*`). The paste guard is UI-only defence; `buildSendTransaction`
and the signed-XDR path remain the authoritative gates and do not change.

## Anti-phishing cues and origin awareness (issue #23)

A browser wallet cannot stop a lookalike domain from copying its UI. A
pixel-perfect clone can reproduce every logo, colour, badge, and message, so
Nyx does **not** treat any in-page visual element as proof of authenticity.
Instead it reinforces checks the browser and the user control:

- **Origin awareness everywhere.** `components/VerifySite.tsx` renders the
  current `window.location.origin` in the always-visible `NetworkBanner`
  (including on `/create` and `/unlock` while locked) and inside the
  unlock/create site notice. The Header links to `Verify site`
  (`/status#verify`). The origin is read client-side, never persisted, and
  never includes a path or query.
- **Unlock and create reminders.** Both screens show a restrained, non-
  blocking notice: check the address bar against a bookmarked address, use a
  password manager bound to the exact origin, and remember that Nyx asks for
  a password only on unlock/create and for a secret key only when the user
  chooses import. The notice says support will never ask for either.
- **Copy review at every password prompt.** The unlock password field, create
  password field, confirm field, and import secret-key field each state why
  the value is needed and that support will never ask for it. Testnet copy
  says funds have no value; no cue claims mainnet safety guarantees.
- **Help section on `/status`.** Public even while locked (and shows no
  account data when locked): verifying the origin, bookmarks, password
  manager origin binding, shortened/redirected links, PWAs installed from a
  clone origin, calm steps to migrate funds to a fresh account after a
  suspect password entry or secret-key paste, and how to report a clone via
  GitHub private vulnerability reporting without sharing secrets.
- **Locked-state privacy.** The new cues read only the origin and static
  copy. They never call `storedPublicKey`, read the keystore, or reveal
  balances/addresses; the only account text on `/unlock` remains the short
  stored address that already existed. `tests/components/anti-phishing.test.tsx`
  asserts no full address appears on locked screens.

### What survives cloning, and what does not

| Cue                                     | Survives a clone? | Why it is (or is not) used                                                      |
| --------------------------------------- | ----------------- | ------------------------------------------------------------------------------- |
| In-page logo, wording, badge, colour    | No                | Trivial to copy; rejected as proof of authenticity                              |
| Browser address bar origin              | Yes (not in page) | Only trustworthy check; surfaced as text to compare with a bookmark             |
| Bookmark / typed address                | Yes               | User-controlled destination that bypasses links and redirects                   |
| Password manager origin binding         | Yes               | Manager will not autofill the saved credential on another origin                |
| PWA install origin                      | Yes               | App is tied to the origin it was installed from; guidance explains how to check |
| In-page secret challenge / server check | No backend        | Rejected: would require a server, leak account existence, or ask for secrets    |

### Rejected ideas and why

- **Animated warning banners, flashing badges, or sound.** Train banner
  blindness and hurt accessibility; cues are static, text-first, and use no
  colour-only signal.
- **An "Official Nyx" / "Verified site" badge.** A clone copies it, and the
  claim would be false. Copy is tested to avoid any such implication.
- **Asking the user to type a secret or password "to verify".** Turns anti-
  phishing into a phishing surface; Nyx never asks for secrets outside the
  normal unlock/create/import fields.
- **Forcing a specific domain or blocking other origins in-page.** A clone
  still renders; only browser chrome and user habits help. `Referrer-Policy`
  and the existing CSP stay as they are; no network or session changes.
- **A full-screen interstitial on every visit.** Would train users to click
  through; the notice is short and never blocks unlock/create.

Copy checklist for reviewers lives in
[docs/testing-checklist.md](testing-checklist.md#31-anti-phishing-cues-and-copy-checklist-issue-23).

## Privacy and network observability

The developer-facing privacy design is [privacy.md](privacy.md): it maps every
outbound request (including what Horizon, the hosting provider, federation
lookups, anchors, and Soroban RPC learn), covers locked/unlocked/background
states, evaluates minimisation options with their limits, and holds the
draft user-facing disclosure and prioritised maintainer backlog. It is a
design document; no network-send or keystore/session behaviour changed with
it.

## Clipboard and on-screen secret-display hygiene (issue #22)

Copying an address is routine; copying anything secret-adjacent is where
clipboard managers, sync services, and other apps silently retain value.
Nyx's clipboard policy is enforced in one place — `copyText` in
`lib/clipboard.ts`, used directly or through `components/ui/CopyButton.tsx`
by every copy affordance in the app. No ad-hoc `navigator.clipboard` writes
remain outside that helper (a source-audit test enforces this).

- **What may be copied:** public values only — account/contract/issuer
  addresses, transaction hashes, memos, receipts, and redacted diagnostics.
  The secret key and passwords are never offered a copy button. The create
  flow shows the secret once for manual transcription with an explicit
  "no copy button on purpose" note, and the helper itself refuses any
  payload containing a secret-shaped (`S…`, 56-character) value, whole or
  embedded, so a receipt or diagnostic that somehow picked one up cannot
  leak it through a copy button.
- **User gesture only:** writes happen from an explicit click/tap handler.
  Nothing copies on render, on a timer, or in the background.
- **Auto-clear is best-effort, never promised:** copy actions request a
  60-second auto-clear. It only fires when the platform allows reading the
  clipboard back and the clipboard still contains exactly what Nyx wrote;
  newer user content is never wiped, and when read-back is unavailable or
  denied Nyx does not clear blindly. Clipboard managers and cross-device
  sync may retain their own copies regardless, and UI copy says so.
- **Permission denial degrades, never errors:** when the Clipboard API is
  unavailable (insecure context, old browser) or permission is denied, the
  UI shows the value as selectable text for manual copying and announces
  the failure to screen readers. No value is lost and no raw error is shown.
- **Anti-substitution fingerprint:** receive and send both show the same
  first/last-six-character fingerprint (`GABCDE…UVWXYZ`). Receive prompts
  the user to verify it after pasting; SendForm shows it for a valid
  destination (and for the federation-resolved account) as a non-blocking
  verify-on-paste warning, especially for large sends. The grouped
  `AddressFingerprint` display remains the full-address check on review.
- **Limits:** Nyx cannot control browser extensions, OS clipboard history,
  or sync services, and does not claim to. Manual selection of the
  one-time secret display remains possible by design — backup requires
  transcription — but Nyx never puts a secret on the clipboard itself.

Manual checks live in
[docs/testing-checklist.md](testing-checklist.md#34-clipboard-and-secret-display-hygiene-issue-22).

## If the user's device is compromised

Advise users (and remember when testing):

1. **From another clean device**, create a fresh wallet and send all assets
   to it immediately — assume the exposed password or unlocked session can
   move funds at any time.
2. Treat the old secret key as burned even after a password change; the
   password only protects the stored blob, it does not rotate the key.
3. Do not log out on the compromised device first if that would hide
   activity; recovering funds takes priority.
4. After moving funds, use **Log out** (which deletes the blob) only on
   devices you control.

## Logging discipline

User-facing errors are plain language, and **raw errors are never rendered
or logged**: Horizon/SDK errors can embed request payloads, so every
error surface — DOM and `console.error` alike (ESLint enforces `no-console`
with an `error` exception) — goes through `friendlyErrorMessage` in
`lib/errors.ts`, which maps known Horizon shapes to plain language, masks
secret-shaped strings (secret keys, signed XDR, password-like fields) via
`redactSensitive`, and degrades unknowns to a generic message. Public keys
and transaction hashes stay readable for support. No key material ever
exists in logs by design: `lib/wallet/` never logs secrets, and screens
scrub the plaintext key and password from component state as soon as
encryption completes. Sensitive form fields (passwords, secret-key inputs,
and one-time secret displays) also register with `useSensitiveField`
(`components/useSensitiveField.ts`) so they are cleared on `visibilitychange`
(hidden), `pagehide`, and wallet lock.
encryption completes. The destination paste guard (`classifyDestinationInput`)
is an earlier line of defence: a detected secret seed is cleared from the
field before it ever reaches React state, so it cannot appear in component
state snapshots, React DevTools, error reports, or the network layer.

## Out of scope for this phase

- Server-side components (there are none).
- KYC/anchor interactions — planned for phase 3 (`lib/anchors/` is a stub).
- Soroban smart-contract flows and claimable balances.
- Automation of mainnet operations; Nyx defaults to testnet.
- Hardware-signer and multisetup support; the encrypted blob is the only
  key-protection primitive.

## Reviewed advisories (re-checked 2026-10-23 after the vitest 3 upgrade)

`npm audit` reports advisories that cannot be fixed without majors beyond
the approved dependency set (Next 16 for the `next`/`postcss` chain,
Next 15 for the `glob` chain, vitest 5 for `@vitest/mocker` — and those
majors also require ESLint 9, which `eslint-config-next` for Next 14 does
not accept). Each was reviewed rather than ignored:

| Advisory (pkg)                                                                       | Severity | Assessment                                                                                                                                               |
| ------------------------------------------------------------------------------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Image Optimizer / Server Components DoS, RCEs, cache issues (`next` 14.2.35)         | critical | Not applicable — Nyx configures no `remotePatterns` and no rewrites; fixes land only with Next 16                                                        |
| `toml` prototype pollution / recursion (transitive via `@stellar/stellar-sdk`)       | high     | Not applicable on used paths — federation extracts one key with a strict line parser, never the SDK's toml/federation parsing (see threat **10**)        |
| `@vitest/mocker` path traversal / manual-mock injection (vitest 3.2.7)               | moderate | Dev-only and unused — Nyx never uses `vi.mock` redirect/mocker APIs; CI only runs `vitest run`; the fix requires vitest 5 (Node ≥22)                     |
| `glob` CLI command injection (via `eslint-config-next` → `@next/eslint-plugin-next`) | high     | Not applicable — the advisory is in the glob **CLI** entry point (`-c/--cmd`); no glob CLI is invoked; pinned to eslint 8 / Next 14, clears with Next 15 |
| PostCSS stringify XSS                                                                | high     | Dev-only build dependency; no untrusted CSS is processed; clears only with Next 16                                                                       |

CI runs `npm audit --audit-level=high` as a **non-blocking advisory** step
until the Next 15/16 major lands, per the decision recorded in CHANGELOG.
The gate should be re-locked after each upgrade chain completes.

## Browser storage persistence and eviction

Nyx stores the encrypted keystore (`nyx.keystore.v1`) in browser
`localStorage`. Under storage pressure, browsers may evict site data for
origins that are not marked persistent, and users or browser privacy settings
can clear site data at any time.

- `lib/storage-health.ts` (surfaced on `/status`) queries only browser-level
  Storage API metadata (`navigator.storage.persisted()`, `estimate()`, and
  `persist()`). It **never** reads, inspects, displays, or logs
  `localStorage` or the keystore blob.
- Persistent storage reduces the chance of automatic browser eviction, but
  **cannot** guarantee that site data will never be cleared. The secret-key
  backup remains the only recovery path.
- In unsupported browsers or restricted/private contexts where the Storage
  API is unavailable or throws, the Status page reports honest `Unsupported`
  or `Unknown` states without blocking wallet use.

## Open considerations (good contributions)

- A transaction preview hash so users can cross-check what they sign.
- Address-book / memo protection against look-alike strkeys remains open.
  Receive, send review, trustline, and account identity surfaces now group
  valid account addresses to make manual comparison easier; grouping is a
  visual aid, not automated look-alike detection.
- A professional review of `lib/wallet/` before any mainnet use.
- Optional WebAuthn/passkey wrapping of the keystore password.

## Asset search and anchors (2026-12)

### Asset search threat model (issue #51)

Asset identity is **code+issuer**. A code alone identifies nothing — anyone
can issue a copycat `USDC` from a fresh account in minutes — so search
(`lib/stellar/asset-search.ts`, `components/AssetSearch.tsx`) is designed
around the assumption that most same-code results may be hostile:

- **Copycats and case variants.** Every result is keyed and displayed by
  code+issuer with the full issuer always visible. Codes are case-sensitive
  (`USDC` ≠ `usdc`) and are never merged or normalised. When more than one
  issuer uses the same code (or a case/confusable variant of it), results
  carry a copycat warning. Selecting a result only arms a confirmation step
  that names the exact full issuer and requires ticking a checkbox repeating
  it; a single click can never put an issuer into the trustline flow. That
  checkbox is a speed bump against misclicks, not proof the user checked —
  a determined social-engineering victim can still confirm the wrong issuer,
  which is why the full address, not a truncated form, is what is confirmed.
- **Pinned vs already trusted.** Only an explicit user pin
  (`pinnedIssuers`, labelled "Pinned by you") suppresses the copycat warning
  and ranks first. Issuers the account already has trustlines to are passed
  separately (`trustedIssuers`, labelled "Already trusted"), rank after real
  pins, and **keep** their copycat warning: an existing trustline may itself
  have been added in error, and treating it as a pin would launder exactly
  the lookalike the user most needs to re-check. Nothing is ever labelled
  official, verified, or endorsed, and the shipped curated list is empty for
  the same reason — a hardcoded issuer reads as an endorsement and goes
  stale into a spoofing risk.
- **Confusable codes.** Non-ASCII lookalike codes in user input are rejected
  locally, never converted into the ASCII code they imitate. If a data
  source returns one anyway (impossible on Stellar, so the source is hostile
  or broken), it is shown escaped (`USD\u{0421}`), flagged, grouped with the
  code it imitates for copycat warnings, and cannot be selected.
- **Secret-key paste.** Secret-shaped input (`S…`, including inside a
  `CODE:ISSUER` paste) is rejected in the browser before any request, is
  never echoed into messages, logs, or URLs, and secret-shaped or invalid
  pinned/trusted entries are dropped rather than sent.
- **Home domain is self-declared and unverified.** A home domain is whatever
  the issuer account claims; Nyx does not fetch or verify the domain's
  `stellar.toml`, so the UI labels it "Self-declared home domain
  (unverified)" and shows unknown as unknown. Domains containing controls,
  whitespace, zero-width, or bidi-override characters are **rejected**
  (shown as unknown), never stripped into a clean-looking domain the issuer
  did not declare — rewriting `exam\u202eple.com` to `example.com` would
  manufacture trust. Trustline counts are likewise only a ranking hint:
  they can be inflated with throwaway accounts, which is why pins outrank
  counts and counts never suppress warnings.
- **Where queries go.** Search queries go only to the configured network's
  Horizon `/assets` endpoint. Fetches use `redirect: "error"`, so a
  redirecting endpoint fails closed into the outage notice instead of
  silently sending the query to another origin; pagination links are only
  followed on the same origin and `/assets` path. Records are re-filtered
  client-side (a `CODE:ISSUER` query resolves to exactly that asset or
  not-found, whatever the source returned) and malformed records are
  dropped. A compromised or lying Horizon can still omit assets or invent
  plausible ones — the defence is that identity is the full issuer the user
  confirms, not Horizon's say-so. The searched code/issuer is visible to
  Horizon (and to network observers of the TLS metadata); nothing
  account-identifying is sent with a search.
- **Truncation is surfaced, never silent.** Result caps, page caps, and
  unsafe pagination links set `truncated` with a user-visible notice.
  Supplemental direct lookups for pinned/already-trusted issuers run only
  when the issuer is missing **and** the set is truncated (on an exhaustive
  search, absence is already the answer), are bounded per search, and both
  hitting the bound (`priorityLookupsSkipped`) and lookup failures
  (`priorityLookupFailures`) are counted on the outcome and named in the
  notice — a priority issuer that could not be checked is never silently
  presented as absent. Horizon outages degrade to curated-list-only results
  (empty as shipped) with a visible notice, never to a silent empty list.

### Anchors (SEP-24): allowlist and the scoped noopener exception

SEP-24 anchors come only from a reviewed in-repo allowlist
(`ANCHOR_ALLOWLIST` in `lib/anchors/sep24.ts`). The single entry is
Stellar's own test anchor (`testanchor.stellar.org`, SRT only), approved by
the maintainer on PR #180 as a practice anchor — not a commercial partner —
enabled only on a testnet config (`anchorsForNetwork`) and labelled in the
UI as testnet-only with no real cash. On mainnet no anchor is enabled and
the anchors page shows the honest unconfigured state. Anchors are never
user-supplied, discovered from a domain the user typed, or fetched from a
remote list — adding one is a code change with the same review bar as a
dependency, because an allowlisted anchor receives a SEP-10 signature from
the user's session and hosts the interactive KYC/deposit flow.

For an allowlisted anchor: interactive URLs must match the allowlisted
transfer-server origin exactly before anything opens, callbacks must match
both that origin and the exact popup window Nyx opened, return parameters
only resume an existing pending record (a crafted link cannot create one),
and SEP-10 challenges are fully validated before the existing session
signer signs. Anchor-supplied text is shown as plain, capped text only.

**The `noopener` exception.** The interactive popup deliberately keeps its
opener — `window.open` is called _without_ `noopener`. This is a known,
accepted exception, not an oversight: SEP-24 completion is delivered via
`window.opener.postMessage`, which `noopener` would sever, and
`window.open(..., "noopener")` returns `null`, indistinguishable from a
blocked popup, which would break blocked-popup detection and the same-tab
fallback. The residual risk is the classic reverse-tabnabbing surface: a
compromised or malicious allowlisted anchor page could try to navigate its
opener (`window.opener.location`) to a phishing page while the user is
looking at the popup. Mitigations are the exact-origin allowlist check
before opening (only a maintainer-reviewed origin ever gets an opener
relationship), the strict origin + source check on the callback (messages
from any other window/origin are ignored), and the known-transaction-id
check. The maintainer approved this exception on PR #180 **for the
allowlisted `testanchor.stellar.org` origin only**; any future anchor needs
its own sign-off, and an integration that does not need the postMessage
callback must use `noopener` instead.

### SEP-12 KYC data minimisation

Any future anchor flow that requires KYC follows
[ADR 0005](adr/0005-sep12-kyc-privacy.md). In short: Nyx is not a KYC
provider and stores no KYC field values. The proposed option is SEP-24
hosted KYC on the anchor's own origin; government identifiers, identity
documents, biometrics, and payout details are never-touch. No KYC value or
SEP-12 payload enters localStorage, URLs, logs, exports, or support bundles;
the SEP-10 JWT stays in memory only and is cleared on lock, logout, and tab
close. The former `noopener` exception is unrelated and unchanged.

### dApp signing API prototype (#67)

[ADR 0006](adr/0006-signing-api.md) designs a versioned dApp signing API
(connect / signTransaction, SEP-7 links, postMessage popup transport) and
`lib/dapp/` prototypes its request queue, permission grants, and
review-before-approve contract with a mock transport. It is **not a live
endpoint**: nothing in `lib/dapp/` imports `lib/wallet/**`, no signer is
wired (approval without a host-injected executor fails `unsupported`),
grants are in-memory only (no new `localStorage` key), and no blind or
background signing exists in the design. Before any live transport ships,
maintainers must wire the signer seam, review the CSP/`frame-ancestors`
posture so Nyx cannot be iframed by a dApp, and keep it testnet-only —
all flagged in the ADR, none changed by the prototype.

## Security status

Nyx is experimental and intended for Stellar testnet use. It has not had a
professional security review. A mainnet-configured build is technically
possible through the network configuration, but configuration alone is not
a review, approval, or recommendation to use real funds.

## Recovery and loss

Nyx has no password reset or account-recovery service. Recovery after a
forgotten password depends on the user's separately saved secret-key backup.
If both the password and backup are lost, Nyx cannot recover the wallet.

## Network requests

Nyx has no Nyx-operated application backend. Requests go from the browser to
the configured public network services. Horizon can observe the public
account, asset, search, and transaction data needed to serve those requests,
as well as ordinary connection metadata such as the client's IP address.
Submitted transactions are signed before they reach Horizon; the plaintext
secret key and wallet password are not sent to Horizon.

### Soroban inspection, tx tracking, backup verification (issues #69, #74, #29)

- **Transaction inspector (#69):** `lib/soroban/inspect.ts` decodes a
  pasted envelope locally — no signing, submission, or approve
  affordance, and the pasted XDR is never sent anywhere. The only
  network calls are the read-only RPC `getHealth` / `getLatestLedger` /
  `getNetwork` checks that supply the current ledger for the
  auth-expiry warning; a wrong-network or unreachable RPC leaves expiry
  explicitly unchecked rather than assumed safe, and never blocks the
  rest of the review. Anything undecodable is an explicit
  cannot-review state, never a partial pass. Future signing must reuse
  this review surface and its warnings (foreign/expired auth, write
  footprint on held asset contracts, fee threshold, unknown host
  function).
- **Submitted-transaction tracking (#74):** grafted onto the existing
  durable tracker (`lib/stellar/tx-tracker.ts`, `nyx.tx_tracker.v1`) —
  there is no second tracker store. Only hash, network, account,
  destination/issuer, asset, amount, kind (payment / trustline add /
  trustline remove), and submission time are persisted. Tracking never
  resubmits, rebuilds, or re-signs; a hash not found inside the
  tracking window stays pending, then becomes unknown with an explorer
  link — never assumed failed or successful. Polling stops on lock,
  and logout erases tracked submissions.
- **Backup verification (#29):** the create flow's existing one-time
  secret display remains the only secret-display surface. Verification
  re-entry is masked, paste-disabled, attempt-limited, compared in
  memory only, and cleared on lock/navigation; only a non-secret
  verified/unverified flag keyed to the public key is persisted
  (`nyx.backup-verification.v1`). Later-verify derives the public key
  from the re-entered secret transiently — maintainer confirmation of
  this handling is requested before merge, per the issue.
## Local incoming-payment notifications (issue #73)

Opt-in incoming-payment alerts (`lib/notifications/incoming.ts`,
`components/IncomingNotifications.tsx`) operate entirely inside the browser
tab while the wallet is unlocked:

- **Default off & explicit consent:** Notifications are disabled by default
  and require both an explicit toggle in Nyx and browser `Notification` API
  permission. Disabling or revoking permission stops polling immediately.
- **What is polled:** The poller reuses the existing Horizon operations read
  path (`fetchAccountHistoryPage` with `withTimeout` and `withReadRetry`) for
  the unlocked public address only, at a minimum interval of 30 seconds with
  exponential backoff up to 5 minutes on Horizon errors.
- **Tab visibility & lock policy:** Polling pauses while the browser tab is
  hidden (`document.visibilityState === "hidden"`) and resumes when visible.
  Locking the wallet (manually or via the 5-minute inactivity auto-lock)
  stops polling immediately and suppresses any in-flight poll response that
  completes during the lock transition.
- **What is stored locally:** Only boolean preferences
  (`nyx.notifications.prefs.v1`) and per-account last-seen operation IDs /
  paging tokens (`nyx.notifications.seen.v1`) are written to `localStorage`.
  No amounts, assets, balances, counterparties, memos, or secrets are ever
  stored.
- **Lock-screen privacy:** Default notifications display only `"Payment
received in Nyx"` with no amount, asset, counterparty, memo, or balance.
  Showing the amount and asset requires a separate explicit opt-in, and still
  never includes counterparty, memo, or balance.
- **No third parties:** Nyx uses no Web Push server, relay, or analytics
  service. No address, balance, or payment event leaves the device beyond
  standard Horizon reads.
