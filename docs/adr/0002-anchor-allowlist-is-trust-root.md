# ADR 0002 — The anchor allowlist is the trust root; stellar.toml only advertises

- **Status:** proposed
- **Date:** 2026-12-21
- **Deciders:** maintainer (approves) · @emilystephen4-ops (proposes)
- **Issue:** #55 (with #56, #59)
- **Supersedes:** —
- **Superseded by:** —

## Context

Nyx talks to anchors for SEP-6/SEP-24 deposit/withdraw, SEP-10
authentication, and SEP-38 indicative quotes. Anchor endpoints, signing
keys, and supported assets are published in each anchor's SEP-1
`stellar.toml`, which is fetched from the anchor's own domain at runtime.
That makes the toml convenient discovery data — and untrusted input: a
compromised, stale, or misconfigured toml could point Nyx at a different
auth endpoint, a different signing key, or an asset the maintainer never
reviewed. SEP-10 makes this acute, because the client signs a challenge
transaction the server supplies.

## Decision

The reviewed allowlist in `lib/anchors/sep24.ts` (`ANCHOR_ALLOWLIST`) is
the only trust root. Runtime toml data (`lib/anchors/toml.ts`) is
advertising: `capabilityMatrix` in `lib/anchors/registry.ts` intersects
what the toml claims with what the allowlist already permits, so a toml
can only remove capabilities (dropped/dead asset, moved endpoint origin),
never add an endpoint, signing key, or asset. SEP-10 validation
(`lib/anchors/auth.ts`) checks the challenge against allowlisted values
only. Allowlist entries are validated at startup; a bad entry is disabled
with a visible reason rather than crashing the wallet. Lookalike domains
cannot be detected by validation and remain a maintainer-review concern
for every allowlist edit.

## Alternatives considered

- **Trust the toml as discovery (SEP-1 as designed):** rejected. It would
  let any anchor Nyx lists re-point auth/signing at runtime without
  review, which is exactly the attack SEP-10 challenge validation exists
  to prevent.
- **Never fetch the toml; allowlist only:** rejected. Capabilities would
  go stale silently — an anchor dropping an asset would keep being
  offered from reviewed-but-old config.
- **Pin toml contents by hash:** deferred. Stronger, but every legitimate
  anchor change would need a Nyx release; intersection gives most of the
  safety with graceful degradation.

## Consequences

**Good:** a hostile or stale toml degrades one anchor visibly instead of
redirecting trust; every displayed capability traces to reviewed config.
**Bad:** an anchor that legitimately moves an endpoint loses that
capability in Nyx until a maintainer re-reviews the allowlist entry.
**Deferred:** hash pinning; using toml data to _propose_ allowlist updates
for maintainer review.

## Security and privacy impact

- Key material or signing: not touched. Signing stays in
  `lib/wallet/session.ts`; SEP-10 challenges are validated against
  allowlisted values and confirmed by the user before signing.
- Leaves the device: one GET of `/.well-known/stellar.toml` per
  allowlisted anchor when the anchors page loads (no account identifier
  in the request), plus the existing SEP-6/10/24/38 calls.
- Stored locally: nothing new. SEP-10 tokens are memory-only and dropped
  on lock.
- New third-party trust: none beyond the already-allowlisted anchors.
- Mainnet: the practice anchor stays testnet-only; the intersection rule
  applies unchanged if mainnet anchors are ever allowlisted.

## Maintainer-only boundaries

None modified. This decision reads `lib/wallet/session.ts` through its
existing exported signing/subscription surface and does not change
keystore, session, transaction building, dependencies, CSP, or network
configuration. Allowlist edits themselves remain maintainer-reviewed.
