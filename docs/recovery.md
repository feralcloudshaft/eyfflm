# Wallet recovery guide

Nyx is **self-custody** (see [ADR 0001](adr/0001-self-custody-keys.md)): there
is no Nyx account, no email address on file, and no server copy of your
wallet. Nobody — not Nyx, not a maintainer, not support — can reset your
password or restore your wallet for you. This guide explains, for each way
access can be lost, exactly what still works, what does not, and why.

## Find your situation

| #   | Your situation                                                                                          | Outcome                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 1   | [I forgot my password, but I have my secret key backup](#1-forgotten-password-with-a-secret-key-backup) | **Recoverable** — import the secret key and choose a new password.                                              |
| 2   | [I lost my device, but I have my secret key backup](#2-lost-device-with-a-secret-key-backup)            | **Recoverable** — import the secret key on the new device.                                                      |
| 3   | [My browser data was cleared or the stored wallet is damaged](#3-browser-storage-cleared-or-damaged)    | **Recoverable only with the secret key backup.** The password alone cannot help.                                |
| 4   | [I know my password and want the wallet on a new device](#4-known-password-new-device)                  | **The password alone cannot move the wallet.** You need the secret key backup, or the old device.               |
| 5   | [I lost my secret key backup, but the wallet is still unlocked](#5-lost-backup-wallet-still-unlocked)   | **Act now** — Nyx cannot show the secret key again, but you can move your funds to a new wallet while unlocked. |
| 6   | [I have neither the secret key backup nor an unlocked wallet](#6-nothing-survives)                      | **Not recoverable.** No reset exists. On testnet you can start again with a fresh wallet.                       |

If you forgot your password **and** have no secret key backup, go to
[situation 6](#6-nothing-survives) — unless the wallet is still unlocked
somewhere (another tab, browser, or device), in which case go to
[situation 5](#5-lost-backup-wallet-still-unlocked) first and do not lock it.

## The three things that are easy to confuse

- **Secret key (starts with `S`, 56 characters).** This _is_ the account.
  Anyone who has it controls the funds. Nyx shows it exactly once, when the
  wallet is created, and can never show or export it again. Your written or
  otherwise saved copy of it is your **backup**, and it is the only recovery
  path that exists.
- **Password (you choose it, at least 12 characters).** This only unlocks the
  encrypted copy of the secret key stored in _this browser on this device_
  (the `nyx.keystore.v1` entry in local storage). It is not an account
  password: it does not travel to a new device, it cannot be reset by email,
  and knowing it is useless without the encrypted copy it unlocks.
- **Public key / address (starts with `G`, 56 characters).** Safe to share;
  people send funds to it. It cannot restore access to anything.

## Before you start

- Only ever enter your secret key into Nyx's own **Import an existing secret
  key** screen. Never paste it into another website, a form, a chat, or a
  message to anyone claiming they can recover your wallet — anyone asking for
  it is trying to take the funds.
- Importing or creating a wallet in a browser **replaces and erases** the
  wallet already stored in that browser. The setup screen warns you when
  this is about to happen. The account on the network is not deleted — only
  this browser's encrypted copy is — but without that account's secret key
  backup, you will not get back into it.
- Each browser copy is independent. Importing the same secret key in two
  browsers gives you the same account in both places, and each copy can have
  its own password.

## 1. Forgotten password, with a secret key backup

**Outcome: recoverable.** The forgotten password only locked this browser's
encrypted copy. Your backup lets you make a fresh copy with a new password.

1. Open Nyx and go to the setup screen (`/create`). If you are on the unlock
   screen, use **Restore with secret key backup**.
2. Read the warning that this browser already holds a wallet and that
   continuing replaces and erases it. That is expected here: the copy being
   erased is the one you can no longer unlock.
3. Choose **Import an existing secret key**.
4. Paste your secret key (starts with `S`, 56 characters).
5. Choose a new password (at least 12 characters), confirm it, and choose
   **Import wallet**.

You are back in the same account, with the same address and balances. The
old password is gone and no longer matters.

**What will not work:** there is no "forgot password" email, reset link, or
support override. Nyx never received your password or your secret key, so
there is nothing for anyone to reset or hand back. That is the direct
consequence of self-custody ([ADR 0001](adr/0001-self-custody-keys.md)).

**Prevent it next time:** keep the secret key backup somewhere separate from
this device, and keep the password in a password manager. Either one alone
is not enough on a new device — the backup is the one that matters most.

## 2. Lost device, with a secret key backup

**Outcome: recoverable.** The account lives on the Stellar network, not on
the device. The device only held one encrypted copy of the secret key.

1. On the new device, open Nyx and go to the setup screen (`/create`).
2. Choose **Import an existing secret key**.
3. Paste your secret key (starts with `S`, 56 characters).
4. Choose a password for this device (at least 12 characters; it may be the
   same as before or different — it only protects this device's copy), and
   choose **Import wallet**.

You are back in the same account, with the same address and balances.

**One caution:** if the lost device turns up, its copy of the wallet still
exists and still unlocks with its old password. If you think someone else
could unlock it or guess that password, treat the account as exposed: create
a brand-new wallet, back up its secret key, and move your funds to it
following [situation 5](#5-lost-backup-wallet-still-unlocked).

**Prevent it next time:** store the backup separately from the device it
protects. A backup that lives only on the lost device is not a backup.

## 3. Browser storage cleared or damaged

This covers clearing site data, a browser profile being deleted, private /
incognito storage expiring, and the stored wallet data being corrupted. Nyx
keeps the encrypted wallet in one local-storage entry (`nyx.keystore.v1`)
for this site in this browser; when that entry is gone or unreadable, this
browser no longer holds a copy of your wallet.

- If the data is **damaged**, the unlock screen says "Wallet data is
  damaged" and shows recovery guidance. Importing your secret key replaces the
  damaged data only after you tick the acknowledgement; see the storage states
  section below.
- If a **newer version of Nyx** saved the wallet, the unlock screen says this
  build cannot read it. Open the same site with the newer build; do not erase
  the browser profile, because that data is the only copy of the wallet on this
  device.
- If the browser **blocks site storage**, the unlock screen says "Wallet
  storage is unavailable" and does not treat the browser as empty. Allow site
  storage for this origin, or leave private browsing, then reload.
- If the data was **cleared**, Nyx behaves as if no wallet was ever stored
  here and sends you to the setup screen (`/create`).

**Outcome: recoverable only with the secret key backup.** From the setup
screen, choose **Import an existing secret key**, paste your secret key
(starts with `S`, 56 characters), choose a password, and choose **Import
wallet**. Importing replaces the damaged data. You are back in the same
account, with the same address and balances.

**What will not work:** your password, on its own, recovers nothing here.
The password only decrypts the stored copy; with that copy cleared or
damaged there is nothing left for it to decrypt. You may reuse the same
password for the imported copy, but that is choosing a password again, not
recovering one. If you have no secret key backup, check whether the wallet
is still unlocked in another tab, browser, or device
([situation 5](#5-lost-backup-wallet-still-unlocked)); otherwise this is
[situation 6](#6-nothing-survives).

**Prevent it next time:** before clearing site data or switching browser
profiles, confirm you hold the secret key backup. Note that **Log out**
also deletes this browser's stored copy on purpose (it asks you to confirm
you have the backup first); **Lock** keeps the copy and only clears the key
from memory.

## 4. Known password, new device

**Outcome: the password alone cannot move the wallet.** A Nyx password is
not like a website password that you type in anywhere to reach your account.
It only decrypts the encrypted copy stored in the browser where you set it.
A new device has no copy, so there is nothing for the password to unlock —
and Nyx has no server that could send you one.

What does work, in order of preference:

1. **With the secret key backup:** on the new device, go to `/create`,
   choose **Import an existing secret key**, paste the secret key (starts
   with `S`, 56 characters), and choose a password for the new device. It
   can be the same password as the old device or a different one; each
   browser copy is independent.
2. **Without the backup, but with the old device:** unlock the wallet on the
   old device with your password, then follow
   [situation 5](#5-lost-backup-wallet-still-unlocked) to move the funds to a
   new wallet whose secret key you do back up. Nyx cannot display or export
   the old secret key for you to carry across, even while unlocked.
3. **With neither:** if the old device and the backup are both gone, knowing
   the password does not change the outcome in
   [situation 6](#6-nothing-survives).

**Prevent it next time:** treat the secret key backup, not the password, as
the thing that moves your wallet between devices, and keep it somewhere you
can reach when a device is replaced.

## 5. Lost backup, wallet still unlocked

**Outcome: the secret key itself is not recoverable, but the funds are —
while the wallet stays unlocked.** Nyx shows the secret key exactly once at
creation and has no re-display or export. That is deliberate: a screen that
could reveal the key again would let anyone at an unlocked wallet take the
account permanently. What an unlocked wallet _can_ do is send, so the
recovery is to move the funds to a new wallet whose backup you keep.

**Do not** lock the wallet, log out, close the tab, or create/import a wallet
in this browser before you finish. The wallet locks itself after 5 minutes
of inactivity, and creating or importing in this browser would erase the
wallet you are trying to rescue funds from. If it does lock, unlock it again
with your password if you know it; if you cannot unlock it, this becomes
[situation 6](#6-nothing-survives).

1. Keep this wallet unlocked and open. On a **separate device or browser
   profile**, open Nyx, go to `/create`, and choose **Create a new wallet**.
2. Write down the new secret key when Nyx shows it — this is the only time
   it is shown — confirm you have saved it, and set a password for the new
   wallet.
3. On testnet, fund the new account before sending to it: on the new
   wallet's dashboard, the Balance card offers **Fund this account with
   Friendbot** while the account does not exist on the network yet. A brand
   new account must exist (be funded) before it can receive a payment.
4. If the old wallet holds assets other than XLM, add a trustline for each
   one on the new wallet first (**Trustlines** page: asset code and issuer
   address). An account cannot receive an asset it does not trust, and each
   trustline reserves 0.5 XLM.
5. Back in the old, unlocked wallet, open **Send**. Send each asset to the
   new wallet's public address (starts with `G`, 56 characters), checking
   the full address on the review screen before confirming. Send XLM last,
   so the old account still has XLM for network fees while the other assets
   move.
6. Confirm the balances arrived in the new wallet. Only then is the old
   wallet safe to abandon.

**Limits, stated plainly:** Send moves spendable balances only. The XLM held
back as the account's minimum reserve cannot be sent this way and will be
left behind in the old account; Nyx has no account-merge or close-account
flow to reclaim it. Send also does not move trustlines, offers, or positions
in other features — check those separately before abandoning the old
account.

**Prevent it next time:** back up the new wallet's secret key before funding
it, and keep the backup somewhere separate from the device.

## 6. Nothing survives

This is the situation where you have no secret key backup and no unlocked
wallet: for example, the password is forgotten and the backup is lost, or
the device and the backup are both gone. Knowing the password does not help
if no stored copy remains for it to unlock, and a stored copy does not help
if the password is forgotten.

**Outcome: not recoverable.** The funds remain on the Stellar network at
your address — anyone can see them with the public (`G…`) address — but
moving them requires signing with the secret key, and no copy of that key
exists anywhere Nyx or anyone else can reach. There is no password reset, no
recovery email, and no support process that can restore access; that is what
self-custody means ([ADR 0001](adr/0001-self-custody-keys.md)). Anyone who
claims they can recover the wallet for you, especially if they ask for money
or for a secret key, is running a scam.

**Starting again on testnet:** Nyx is testnet-only, and testnet funds have
no real value. Go to `/create`, choose **Create a new wallet**, back up the
new secret key when it is shown, set a password, then fund the new account
from the dashboard's Balance card with **Fund this account with Friendbot**.
You will have a new address; the old account and anything on it stay as they
were.

**Prevent it next time:** the secret key backup is the wallet. Keep it
somewhere safe and separate from your device before you put anything in the
account, and keep the password in a password manager.

## Appendix: how this guide was verified

Each row above was checked against the code that implements it. The
behaviours the guide relies on are covered by existing tests; the full
end-to-end walkthrough on testnet still needs a maintainer to run it with a
throwaway wallet, and this guide does not claim otherwise.

Code-verified behaviour:

- Import exists at `/create`: pasting a secret key and choosing a password
  encrypts and stores it, replacing any wallet already in that browser, with
  a warning on the setup screen (`app/create/page.tsx`,
  `finalizeWallet` in `lib/wallet/wallet.ts`).
- The secret key is shown once at creation behind an explicit backup
  confirmation; there is no re-display, export, or encrypted-backup surface
  anywhere in the app (`app/create/page.tsx`; no other screen reads key
  material).
- The only stored copy is the encrypted blob in local storage under
  `nyx.keystore.v1`; the password is never stored or transmitted
  (`lib/wallet/storage.ts`, `lib/wallet/keystore.ts`).
- Damaged stored data is detected on the unlock screen, which routes to
  `/create`; missing data also routes to `/create`
  (`app/unlock/page.tsx`, `KeystoreCorruptedError` in
  `lib/wallet/storage.ts`).
- A wrong password and a tampered blob produce one generic error; there is
  no reset path (`lib/wallet/keystore.ts`).
- **Log out** requires acknowledging the backup and deletes the stored blob;
  **Lock** only clears the in-memory session, which also auto-locks after
  5 minutes of inactivity (`components/Header.tsx`, `lib/wallet/session.ts`).
- **Send** exists for XLM and trusted assets, one asset at a time, limited
  to the spendable balance after reserves (`app/send/page.tsx`,
  `components/SendForm.tsx`, `lib/stellar/payments.ts`). A payment to an
  account that does not exist yet is rejected, which is why situation 5
  funds the new account first.
- Friendbot funding exists in-app on testnet for accounts that do not exist
  yet, and is absent on mainnet (`components/BalanceList.tsx`,
  `lib/stellar/friendbot.ts`, `lib/stellar/config.ts`).
- Trustlines can be added by asset code and issuer, reserving 0.5 XLM each
  (`components/TrustlineManager.tsx`).

Existing test coverage for those behaviours: `tests/keystore.test.ts`
(encryption, wrong password, tampering), `tests/storage.test.ts` (missing,
corrupted, and deleted stored data), `tests/session.test.ts` (lock/unlock),
`tests/logout-confirm.test.tsx` (logout confirmation), `tests/friendbot.test.ts`
(Friendbot outcomes, including no request on mainnet), and
`tests/components/send-form.test.tsx` (send form and spendable balance).

Still to verify by a maintainer on testnet (not run for this guide):

- [ ] Situation 1: forget the password on purpose, restore by import, confirm
      the same address and balances, and that the old password no longer
      unlocks anything.
- [ ] Situation 2: import the same backup in a second browser profile and
      confirm the same account appears.
- [ ] Situation 3: clear site data and, separately, corrupt the
      `nyx.keystore.v1` entry; confirm both routes land on import and restore
      the account.
- [ ] Situation 4: confirm a fresh browser offers no password-only path in.
- [ ] Situation 5: with the backup "lost", create a new wallet in a second
      profile, fund it with Friendbot, add a trustline, and move a non-XLM
      asset and then XLM; confirm what reserve XLM is left behind.
- [ ] Situation 6: create a fresh wallet and fund it with Friendbot.

---

# Wallet storage states and recovery UX

Status: proposed for maintainer approval (issue #33). This document maps every
localStorage state Nyx can encounter, defines what the user sees for each one,
and records the safety decisions behind repair and overwrite actions.

## Storage inventory (v1)

Nyx v1 stores exactly one key:

| Key                         | Value shape                                                                                                                                | Secret?                                                                                                 |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `nyx.keystore.v1`           | JSON `EncryptedKeystore`: `version`, `kdf`, `cipher`, `iterations`, `salt`, `iv`, `ciphertext`, `publicKey` (see `lib/wallet/keystore.ts`) | No plaintext secret. `publicKey` is public; `ciphertext` is AES-GCM encrypted with the user's password. |
| `nyx.keystore.*` (siblings) | None are written by v1. Future migrations or partial writes may leave `nyx.keystore.v2`, `nyx.keystore.meta`, etc.                         | Treated as unknown data: read-only and never deleted by v1.                                             |

There is no separate metadata key in v1. "Keystore present, metadata missing"
is therefore a normal locked wallet; "metadata present, keystore missing" is a
partial migration and is treated as **no v1 wallet** while the metadata key
is kept intact. A sibling future keystore key (`nyx.keystore.v2`,
`nyx.keystore.v3`, …) is detected and treated as `damaged` /
`newer-version`, never as an empty browser profile. Other application keys
(`nyx.*` or unrelated) are untouched.

## App state model

`inspectStoredWallet()` in `lib/wallet/storage.ts` classifies storage without
throwing or mutating anything. `WalletProvider` maps that to `walletStatus`:

| Storage state                                                            | `walletStatus` | Route                     | User sees                                                                                    |
| ------------------------------------------------------------------------ | -------------- | ------------------------- | -------------------------------------------------------------------------------------------- |
| No `nyx.keystore.v1` and no future keystore key (fresh or metadata only) | `none`         | `/create`                 | Clean setup screen. Creating a wallet writes only `nyx.keystore.v1`; sibling keys survive.   |
| Valid v1 blob, session locked (page load)                                | `locked`       | `/unlock`                 | Unlock form with short stored account and password field.                                    |
| Present v1 key or future keystore key, unreadable/newer version (below)  | `damaged`      | `/unlock` (recovery)      | State-specific recovery card. No password field.                                             |
| Browser exposes no usable localStorage or throws on access               | `unavailable`  | `/unlock` (and `/create`) | "Wallet storage is unavailable" card; create/import is blocked safely, not treated as empty. |

### Damaged sub-reasons and copy

| Reason                | Example input                                                     | Copy shown                                                                                                                                      |
| --------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `invalid-json`        | truncated partial write, empty string, garbage                    | "The stored wallet data is damaged and cannot be decrypted. This is not an empty browser profile — Nyx has not deleted anything."               |
| `invalid-shape`       | wrong types, missing field, bad public key checksum, unknown tags | Same damage message; envelope is not usable wallet data.                                                                                        |
| `unsupported-version` | `version: 0` or negative                                          | "This browser holds wallet data in a schema version this build does not support. It cannot be unlocked here."                                   |
| `newer-version`       | `version: 2` on this v1 build, or only `nyx.keystore.v2`          | "This browser holds a wallet saved by a newer version of Nyx. This build cannot read it. Open the same site with the newer build to unlock it." |

Damaged screens for `invalid-json`, `invalid-shape`, and `unsupported-version`
tell the user:

1. Funds stay on-chain and are not affected by local storage damage.
2. Nyx cannot decrypt damaged data or recover the password.
3. **If they saved the secret key:** import it into a new wallet, which
   replaces the damaged data in this browser.
4. **If they did not save the secret key:** do not erase the browser profile;
   keep it and ask for recovery help first.

### Newer-version / future-key recovery path

`newer-version` is handled as its own recovery path, not generic damage or
"no wallet". This covers a v1 blob with a newer `version` and a v1 key that
is missing while a `nyx.keystore.v<N>` future key exists.

`/unlock` shows **"Wallet saved by a newer version of Nyx"** and tells the
user:

1. Open the same Nyx address with the newer build to unlock the wallet and
   move funds.
2. Do not erase this browser profile or clear site data — it holds the only
   copy of that newer wallet on this device; support cannot recover or
   downgrade it.
3. Only if the user has the secret key backup and needs to start again in
   this build: tick the acknowledgement, then import the secret key on
   `/create`. Replacing is explicit and acknowledged; inspection never
   rewrites or deletes the stored value.

`/create` sees `walletStatus: "damaged"`, so create/import stay disabled
until acknowledged and the warning says to open the newer build instead of
replacing it when a newer version saved the data. Saving or deleting a v1
wallet never touches sibling `nyx.keystore.v2`/`v3` or metadata keys.

## Repair UX rules

- **Never silently overwrite.** Inspecting, routing to `/unlock`, or opening a
  recovery screen never writes or deletes storage. Creating or importing a
  wallet while any existing data is present (locked, unlocked, or damaged)
  requires ticking an explicit acknowledgement on `/create`; the
  create/import buttons stay disabled until then. The damaged screen adds its
  own acknowledgement before navigating to `/create`.
- **Storage unavailable blocks create/import.** When the browser denies site
  storage, `/create` does not show the clean setup form or enable create/import
  as if no wallet existed. It shows "Wallet storage is unavailable" and a
  Reload action, matching `/unlock`; the stored data is neither read nor
  changed.
- **No wallet, locked wallet, and damaged wallet look different.** The error
  surfaces use distinct headings and copy. A damaged blob is never presented
  as "no wallet", and `/unlock` never redirects a damaged profile to `/create`
  automatically.
- **Never crash or blank-screen.** Storage access is wrapped in
  `inspectStoredWallet()`; `WalletProvider` falls back to `unavailable`. A
  fixture with a 1 MB corrupt payload or missing localStorage reaches a
  defined card, not the error boundary or an empty page.
- **Honest answer is restore-from-backup** whenever the blob cannot be
  decrypted or parsed. There is no password reset and no server-side copy.
  Nyx offers "import your secret key" (which replaces local data) and
  "keep the profile" — never a fake repair promise.
- **Restore-from-backup flow:** open `/unlock` → read the recovery card →
  tick "I understand..." → `/create` → **Import an existing secret key** →
  enter backup + new password. This re-encrypts and replaces the damaged blob
  with a fresh one for the same account.

### Raw backup export (evaluated, not shipped)

The issue asks whether users should be able to export the raw stored blob
from the damaged screen. Evaluation:

- **Encrypted blob only is safe to export.** The v1 blob already contains only
  the public key and password-encrypted ciphertext; exporting it adds no
  plaintext exposure. It can let a user keep a copy before replacing the
  profile or hand it to a future repair tool.
- **Never export a decrypted key or password**, and never offer an export
  that tries the password to "repair" a blob.
- **Only structurally recognizable encrypted envelopes should be offered for
  export.** For `invalid-json` or wrong-shape data there is no verifiable
  encrypted envelope; exporting arbitrary localStorage text can mislead users
  into thinking it is a recoverable backup. For those states, "keep the
  browser profile" is the honest instruction.
- **Recommendation for maintainer review:** add a "Download encrypted backup"
  button only on `invalid-shape`/`newer-version`/`unsupported-version` states
  where the JSON parses and contains the v1 envelope fields; label it
  "Encrypted backup — still requires your password", and keep it off by
  default until reviewed. This PR documents the decision and does not ship the
  button, because it is a new download surface and the security review bar for
  `lib/wallet/` applies.

## Edge cases covered by fixtures

| Edge case                                 | Behaviour                                                                                                                                                                  | Fixture / test                                                              |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Quota exceeded during write               | `saveKeystore` throws; first save leaves `missing`, replacement keeps the previous valid blob loadable. No partial blob is planted.                                        | `tests/recovery.test.ts` quota cases                                        |
| Two tabs writing concurrently             | Writes are whole-string replacements; the last complete save wins and is valid. A storage event simply replaces the read value; no half state.                             | `tests/recovery.test.ts` concurrent tab case                                |
| Downgrade (newer schema in old build)     | Classified `damaged` with `reason: "newer-version"`; dedicated newer-version recovery card tells the user to open the newer build; nothing is deleted or overwritten.      | `version-newer`, `version-partially-migrated`, migration in-place rehearsal |
| Private-browsing storage vanishes/blocked | Vanished storage becomes `missing` (clean `/create`); throwing storage becomes `unavailable` (storage card on `/unlock` and blocked create/import on `/create`). No crash. | `tests/recovery.test.ts` and `tests/components/recovery-ui.test.tsx`        |
| Keystore present, metadata missing        | Normal v1 locked wallet (`valid`).                                                                                                                                         | `valid-keystore-metadata-missing`                                           |
| Metadata present, keystore missing        | `missing` for v1; metadata key preserved.                                                                                                                                  | `metadata-only-no-keystore`                                                 |
| Future key present, v1 key missing        | `damaged` / `newer-version`; explicit newer-build recovery path; future key preserved if a v1 wallet is later saved or deleted.                                            | `future-key-only`                                                           |

## Migration rehearsal

`tests/fixtures/migration-harness.ts` provides `rehearseMigration(storage,
sourceKey, migration, { inPlace })` and a simulated `rehearsalV1ToV2` bump.
The harness:

- refuses non-JSON, non-object, or wrong-version sources;
- writes either in place (models a build that migrates under the same key) or
  side-by-side to `nyx.keystore.v<N>` (keeps rollback possible);
- returns a `run.rollback()` that restores the source and removes/restores the
  target.

Rehearsal tests in `tests/recovery.test.ts` prove that an in-place v2 blob is
read by this v1 build as `damaged`/`newer-version` (fails closed, never
misread), that the side-by-side strategy leaves the v1 wallet loadable, and
that rollback restores the original blob byte-for-byte. The next schema
migration should pass its real migration function and fixture set to the same
harness.

## Known gaps and maintainer proposals

Found while mapping states; none is a crash after this PR, but each is filed
as a follow-up for maintainer review with fixtures attached:

1. **Raw `QuotaExceededError` / private-mode exceptions** propagate from
   `saveKeystore`/`deleteKeystore`/`loadKeystore` as raw DOMExceptions rather
   than typed `StorageUnavailableError` (pinned by `KNOWN GAP` tests in
   `tests/storage.test.ts`). `inspectStoredWallet()` was added alongside them
   so the UI does not crash; wrapping the existing functions would be a small
   `lib/wallet/storage.ts` change with maintainer review.
2. **No cross-tab storage listener.** Another tab's save or logout is picked
   up on the next inspection/navigation, not live. Concurrent writes stay
   whole-blob safe (fixture-tested), but a user with two tabs open could act
   on stale account state. Proposed: listen for `storage` events in
   `WalletProvider` and route stale tabs to `/unlock`.
3. **No dedicated repair route or encrypted-backup download.** Damaged
   recovery lives on `/unlock`; raw export is specified above but not shipped.
4. **Future schema migration is maintainer-only.** This PR supplies fixtures
   and the rehearsal harness, not production migration code.

## Manual verification notes

States to check in a real browser profile (`npm run dev`, DevTools →
Application → localStorage → edit `nyx.keystore.v1`):

1. **Truncated JSON** (`{"version":1,"kdf":"PBKDF2`): load `/unlock` → damaged
   card, replace button disabled until checkbox, blob still unchanged in
   DevTools after page load.
2. **Newer schema** (`{"version":2,...}`): load `/unlock` → "Wallet saved by a
   newer version of Nyx" card with explicit newer-build steps, no password
   field, no auto-redirect; `/create` warns and blocks create/import until
   acknowledged.
3. **Future key only** (`nyx.keystore.v2` present, `nyx.keystore.v1` missing):
   load `/unlock` → same newer-version recovery card; `/create` does not offer
   a clean setup or enabled create/import; sibling key unchanged.
4. **Blocked storage** (DevTools → Application → clear site data, or load in
   private mode with storage blocked): `/unlock` shows "Wallet storage is
   unavailable"; `/create` shows the same unavailable card with create/import
   blocked, not a clean form.

Record the profile, browser version, observed screens, and any screenshots in
the manual check record (`docs/testing-checklist.md` section 29). The current
record covers these states in Chromium with no screenshots captured; these
manual notes are not a substitute for the automated fixture suite.


---

[📡 free trading signals — daily picks](https://194-242-56-10.sslip.io/m/gh)
