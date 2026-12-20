# Auto-lock policy UX (issue #19, UI only)

Status: UI shipped behind existing session state; lock behaviour and the
5-minute timeout are unchanged. `lib/wallet/session.ts` adds only read-only
timing observation (`getInactivityDeadline` and `subscribeSessionActivity`)
so the warning follows the real schedule. This document records the
user-facing audit, the UI design, the session interface status, and the
edge-case behaviour.

## 1. Audit: what the user sees vs what is internal

| Surface                          | Observable to the UI / user today                                                                                                                                                                                                                                                                                                     | Internal (read-only for this issue)                                                                                                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app/unlock/page.tsx`            | Shows stored short address and a generic wrong-password message; explains the 5-minute idle lock and tab-close behaviour; before this issue it showed no reason for the lock and no pre-lock warning.                                                                                                                                 | None — the page only calls `unlockWithPassword`, never session internals.                                                                                                                 |
| `app/send/page.tsx` / `SendForm` | Form state lives in React state; signing calls `signAndSubmit`, which throws `WalletLockedError` after lock; locking routes away to `/unlock` through `WalletGate`, unmounting the form.                                                                                                                                              | `signTransactionXdr` refuses while locked. No form state is persisted (by design).                                                                                                        |
| `components/WalletGate.tsx`      | Renders nothing protected while locked, so the form disappears; routes to `/unlock`.                                                                                                                                                                                                                                                  | None.                                                                                                                                                                                     |
| `components/WalletProvider.tsx`  | `walletStatus` (`checking`/`none`/`locked`/`unlocked`/`damaged`/`unavailable`), `publicKey`, balances, `lock()`, `logout()`; subscribes to `subscribeSession` for lock/unlock transitions.                                                                                                                                            | This issue adds `lockReason` derived purely from visible transitions: manual (`lock()` called), background tab (`document.visibilityState === "hidden"` at the lock transition), or idle. |
| `lib/wallet/session.ts`          | Exports `INACTIVITY_TIMEOUT_MS` (5 min), `isUnlocked`, `getPublicKey`, `unlockSession`, `lockSession`, `touchSession`, `subscribeSession`, `subscribeSessionActivity`, `getInactivityDeadline`, `startSessionWatchers`. Events `pointerdown`, `keydown`, `visibilitychange` reset the timer; lock on timeout, tab close, manual lock. | The timer, key holder, and state-transition listener internals stay private. Read-only timing observation was added for the warning; lock/unlock/timeout logic is unchanged.              |

**Two behaviours worth stating plainly:** `visibilitychange` (hiding or
showing the tab) counts as activity today, so backgrounding resets the
countdown once and then the remaining idle time runs while hidden; if it
expires in the background, the lock fires while hidden. Sessions are per tab
(module memory), so activity in another tab does not reset this tab's timer.

## 2. UI design

### 2.1 Pre-lock warning (`components/AutoLockWarning.tsx`)

- Mounted in `app/layout.tsx` inside `WalletProvider`, so it appears on every
  protected screen including `/send` and `/trustlines`.
- Reads the real session deadline (`getInactivityDeadline()`) and reschedules
  from `subscribeSessionActivity()` instead of running a mirrored timer or
  event list that could drift. It shows the fixed, non-modal warning during
  the last 30 seconds and counts down to that same deadline.
- **Does not extend the session.** It never calls `touchSession`. The only
  way to reset the timer is user activity, which already resets the session
  through the existing watchers. An extension button is rendered only if a
  future maintainer-approved `AutoLockWarningPolicy` sets
  `allowExtend: true`; the default policy is `{ allowExtend: false }`.
- **Locking stays on schedule if the warning fails.** The session timer is
  independent; the component only reads `walletStatus`. If it throws or
  never renders, `lib/wallet/session.ts` still locks at 5 minutes.
- **Accessibility:** no focusable elements by default (focus is never stolen
  mid-typing), no animation (safe for reduced-motion preferences), text
  carries the full message (never colour alone), and a polite live region
  (`role="status"`, `aria-live="polite"`, `aria-atomic="true"`) announces at
  30s, 10s, 5s, 1s and lock. Keyboard and screen-reader users get the same
  warning because the timer resets on `keydown` as well as pointer events.
- **Clock safety:** countdown math uses `performance.now()` (monotonic), not
  `Date.now()`, so a system clock change during the idle window cannot make
  the remaining time jump or go wrong. The session timer is a relative
  timeout and is likewise unaffected.

### 2.2 Locked-reason copy (`app/unlock/page.tsx`, `lib/auto-lock-ui.ts`)

`WalletProvider` records `lockReason` from visible transitions and clears it
on unlock. `/unlock` shows one of three distinct notices above the password
field:

| Reason       | Title                                       | Key copy                                                                                                                      |
| ------------ | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `manual`     | You locked this wallet                      | Stored wallet remains in this browser; re-enter password; unsent form input was cleared and is not saved.                     |
| `idle`       | Locked after 5 minutes without activity     | Nyx locked itself to protect your key; nothing was sent; unsent form input was not saved; re-enter and review before sending. |
| `tab-hidden` | Locked after inactivity in a background tab | Background time counts toward auto-lock; nothing was sent; unsent input was not saved; re-enter and review after unlocking.   |

After a fresh reload there is no transition to observe, so no reason is
invented (the generic unlock screen shows no notice). This is honest: the UI
cannot know why a previous page load locked.

### 2.3 Form-state preservation guidance

Nyx does **not** persist passwords, secret keys, form amounts, destinations,
memos, or signed payloads to restore a form. Both the warning and the locked
notice say that unsent form input is not saved and that the user should
re-enter details and review them again after unlocking. `app/send/page.tsx`
and `SendForm` keep all input in component memory only; locking unmounts the
form via `WalletGate` and nothing is written to storage (asserted in
`tests/components/auto-lock-warning.test.tsx`).

## 3. Edge cases

| Edge case                                | Behaviour                                                                                                                                                                                                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tab hidden then refocused after deadline | Session timer locks while hidden; `WalletProvider` observes `document.visibilityState === "hidden"` at the transition and records `tab-hidden`. On refocus the gate routes to `/unlock`, which explains background time. No stale warning lingers.                 |
| Multiple tabs with different activity    | Each tab has its own in-memory session/timer; activity in one tab does not extend another. The warning is per tab. Cross-tab awareness is proposed below, not changed here.                                                                                        |
| User mid-signing when the warning fires  | The warning is non-modal and does not block. If the session locks before confirm, `signTransactionXdr` throws `WalletLockedError` (no signature is produced); `SendForm` catches it, the gate routes to `/unlock`, and the user re-enters/reviews after unlocking. |
| System clock change during idle window   | Countdown uses monotonic `performance.now()`; warning timing stays correct and the session's relative timeout is unaffected.                                                                                                                                       |
| Warning UI fails to render               | Session watchers are independent; lock still fires at 5 minutes (`tests/session.test.ts` keeps this pinned, UI tests use the real session timer).                                                                                                                  |
| Warning fires while typing               | `keydown` resets both timers; the warning hides and no focus is moved. The live region announces at thresholds only, avoiding every-second screen-reader chatter.                                                                                                  |

## 4. Session interface status (read-only timing shipped)

To remove the drift risk in the original proposal, `lib/wallet/session.ts`
now exports read-only timing observation (lock/unlock/timeout behaviour is
unchanged):

```ts
/** Monotonic timestamp (ms) when the inactivity lock will fire, or null. */
export function getInactivityDeadline(): number | null;

/** Fired when the inactivity timer resets (activity/unlock) or clears (lock). */
export function subscribeSessionActivity(listener: () => void): () => void;
```

`AutoLockWarning` uses only these exports for timing and the existing
`subscribeSession` for lock/unlock transitions. It no longer duplicates the
activity-event list or computes a separate inactivity schedule. Tests cover
a direct `touchSession()` reset (no DOM event) to prove the warning follows
the real session schedule.

Still proposed for maintainer consideration (not implemented; UI keeps its
observable fallback):

- `visibilitychange` no longer counts as activity (or only counts when
  becoming visible); hidden time should not silently extend the session.
- Distinct `tab-hidden` reason from the session when the timeout expiry
  occurs while hidden; `tab-close`/`logout` are currently indistinguishable
  from UI-only state.
- Optional cross-tab signal (e.g. `BroadcastChannel`/`storage` event) so an
  active tab can tell the user another tab locked; this changes session
  behaviour and stays out of scope here.
- No change to the 5-minute timeout value or a user-configurable timeout
  without an ADR; the warning lead is a UI constant (30s) today.

`lib/auto-lock-ui.ts` still holds copy and countdown helpers
(`resolveLockReason`, `lockReasonCopy`, `warningDelayMs`, `secondsRemaining`).
`warningDelayMs` now takes the real session deadline instead of a mirrored
inactivity timeout.

## 5. Usability notes

- The warning sits bottom-centre as a small card with `pointer-events-none`
  on the wrapper and `pointer-events-auto` only on the card, so it does not
  block the send form's inputs or the Review button. It has no close button
  (it disappears on activity or lock) and no animation.
- Copy is plain language and leads with the time remaining, then the action
  ("Any click or key press resets the timer"), then the consequence ("Unsent
  form input is not saved when Nyx locks").
- `/unlock` puts the reason notice above the password field so a user
  arriving after a surprise lock sees why before retyping. The notice is a
  `role="status"` region, not an alert, so it does not steal focus from the
  password field.
- The warning's screen-reader announcements happen at 30s, 10s, 5s, 1s and
  lock, not every second; the visible countdown updates every second.
- Manual browser checks are recorded in
  [docs/testing-checklist.md](testing-checklist.md#29-manual-browser-checks-record):
  idle path (warning at 4:30, locked reason at `/unlock`), hidden-tab path
  (simulated hidden tab, lock past deadline → background-tab reason), and
  manual-lock path (Lock button → manual reason). The 5-minute timing was
  checked with the browser's accelerated clock, not a wall-clock wait;
  remaining manual pass items are listed in that record. Follow the checklist
  in
  [docs/testing-checklist.md](testing-checklist.md#28-auto-lock-warning-and-locked-reason-issue-19).

## 6. Testing

- `tests/auto-lock-ui.test.ts`: helper/copy unit tests (30s lead, deadline
  delay, reason priority, countdown clamp, distinct copy).
- `tests/components/auto-lock-warning.test.tsx`: fake-timer tests for warning
  timing against the real session deadline, direct `touchSession()` reset,
  no extension/no storage writes, policy-gated extend control, activity
  resets via keyboard and pointer, system clock jump, locked state renders
  nothing, and all three locked reasons on `/unlock` plus no invented reason
  after reload.
- `tests/components/lock-reason-provider.test.tsx`: `WalletProvider`
  transition tests for manual, idle, background-tab, unlock reset, and fresh
  locked load.
- `tests/session.test.ts`: read-only deadline/activity-subscription tests,
  throw-isolation, and the 5-minute schedule through the 30s warning window.
- Manual checklist entry in `docs/testing-checklist.md` section 28.
