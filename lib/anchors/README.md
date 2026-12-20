# Anchors

Stellar anchor integration: fiat deposit and withdrawal through anchors
speaking **SEP-6** (API-driven) and **SEP-24** (interactive customer
approval), **SEP-10** authentication (a challenge transaction signed by
the unlocked local session), and **SEP-38** indicative quotes (draft
standard — quotes are indicative only, labelled as such everywhere).

Nyx is a client only: no fiat holding, custody, or running an anchor, and
no specific partner is named or recommended in code or fixtures. The
single allowlisted entry is Stellar's practice test anchor (testnet
only, labelled as practice in the UI).

## Trust model

The reviewed allowlist (`ANCHOR_ALLOWLIST` in `sep24.ts`) is the trust
root — see [ADR 0002](../../docs/adr/0002-anchor-allowlist-is-trust-root.md).
A runtime `stellar.toml` is advertising only: capabilities are the
intersection of allowlist and toml, so a stale or compromised toml can
remove capabilities but never add an endpoint, signing key, or asset.
Allowlist entries are validated at startup; a bad entry is disabled with
a visible reason instead of crashing the wallet.

## Modules

```
anchors/
  toml.ts        SEP-1 stellar.toml discovery and parsing (subset, no deps)
  registry.ts    allowlist validation, capability matrix, directory loading,
                 flow pre-checks and announcement throttling
  auth.ts        SEP-10 challenge validation, user confirmation, session
                 signing, in-memory token cache (dropped on lock)
  sep6.ts        SEP-6 typed client (/info, /deposit, /withdraw,
                 /transaction, /transactions) with error taxonomy, plus
                 the API start/status path used by the flow
  sep24.ts       SEP-24 interactive flow + the reviewed allowlist
  sep38.ts       SEP-38 indicative quotes (draft)
  fees.ts        exact BigInt/rational fee + limit math over /info data
  instructions.ts  validator for anchor-returned payment instructions
  ledger.ts      local pending-record ledger helpers
  receipt.ts     anchor receipt shaping
  status.ts      SEP-6/24 transaction status polling (backoff, pauses)
  history.ts     anchor rows in history (statusSource: "anchor")
```

Rules this module keeps:

- Secret keys stay confined to `lib/wallet/` — signing goes through the
  session (`signTransactionXdr`) exactly like the wallet flows, only
  after rigorous challenge validation and explicit user confirmation of
  the anchor domain and purpose. `lib/wallet/**` is not modified here.
- SEP-10 tokens live in memory only, keyed by anchor origin + account,
  honour `exp`, and are dropped when the wallet locks. Tokens and
  challenge XDRs are never persisted or logged.
- Anchor base URLs come from the reviewed allowlist, not user input and
  not runtime toml data.
- Anchor-returned payment instructions are validated before display
  (`instructions.ts`); blocked instructions are never actionable and
  nothing is auto-sent — hand-off goes through the review-then-sign
  send UI.
- Amounts are decimal strings / BigInt stroops; no floats in fee or
  limit math. Sub-stroop fees round up (see `fees.ts`).
- Anchor status is advisory; anything that moved value on-chain is
  verified against Horizon before shown as complete.

**`toml.ts` (issue #54)** fetches `/.well-known/stellar.toml` only for https
origins on a reviewed allowlist — never a user-typed URL — with bounded
size, timeout (covering slow-drip bodies), and manually validated
redirects. It parses the SEP-1 subset Nyx needs (network passphrase,
SEP-6/24/38, web-auth and KYC endpoints, signing key, `[[CURRENCIES]]`)
with a hand-written bounded parser, rejects passphrase mismatches,
non-https endpoints, and duplicate keys/currencies, and returns a typed
`AnchorToml` or a discriminated error — never a partial-trust object.
Endpoints advertised on a different origin than the toml are surfaced as
warnings, not silently trusted. The registry passes its validated
allowlist entries as the discovery membership list, so only reviewed
anchors are ever fetched. Production CSP `connect-src` already allows
`https:`, so the fetch needs no CSP change.

**SEP-12 KYC is a design gate, not implemented.** Before any client code,
read [ADR 0005 — SEP-12 KYC privacy and data minimisation](../../docs/adr/0005-sep12-kyc-privacy.md).
Nyx does not collect identity or bank details; SEP-6
`non_interactive_customer_info_needed` and interactive KYC hand off to
the anchor's own site with a clear message.

When implementing anchor clients, use the offline mock anchor harness
documented in [docs/anchors-testing.md](../../docs/anchors-testing.md).
Tests: `tests/anchors-registry.test.ts`, `tests/anchors-auth.test.ts`,
`tests/anchors-sep6.test.ts`, `tests/anchors-sep24.test.ts`,
`tests/anchors-flow.test.tsx`, `tests/anchors-toml.test.ts`,
`tests/anchors-status.test.ts`, `tests/anchors-history.test.ts`.

## Fee and limit comparison (`fees.ts`)

`fees.ts` is a pure, network-free module that normalises SEP-6 and SEP-24
`/info` fee fields (`fee_fixed`, `fee_percent`, `min_amount`, `max_amount`,
`enabled`) and computes fees with exact BigInt/rational math. Missing fields
stay "not advertised" (never 0), `fee_percent` is in percentage points, and
the total is rounded **up** to a whole stroop. `fee_minimum` and SEP-6
per-type fees are not modelled. `components/AnchorFeeTable.tsx` renders the
comparison over an injected `AnchorFeeSource`; fetching `/info` belongs to
the registry client, not here. Figures are advertised data, not quotes.

Discovery (`toml.ts`) is consumed by the registry directory loader;
SEP-6/24/38 clients use the allowlisted endpoints, never runtime toml
data. If you want to help design the anchor layer, open a discussion
referencing phase 3 of the roadmap.
