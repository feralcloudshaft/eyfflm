# Installable PWA (issue #76)

Nyx can be installed to a home screen from the browser. Installing is a
shortcut, not a custody change: the installed app starts at `/`, where
`WalletGate` routes a locked wallet to `/unlock` and a missing wallet to
`/create`, exactly as in a browser tab. Auto-lock timing is unchanged and
no session is restored by installing.

## What shipped

- `public/manifest.webmanifest` — name/short_name, `start_url`/`scope`/`id`
  of `/`, `display: standalone`, `background_color` blush-50 (`#FFFBFB`),
  `theme_color` blush-500 (`#D9606F`, `PWA_THEME_COLOR` in `lib/theme.ts`).
- `public/icons/` — 192/512 `any` icons and 192/512 `maskable` icons
  generated from the existing `app/icon.svg` mark (rose disc, cream dot).
  The maskable variants are full-bleed rose with the disc at 60% of the
  icon size, inside the maskable safe zone (central 80% circle), so
  platform masks cannot crop the mark. `apple-touch-icon.svg` is 180×180,
  opaque, for iOS.
- `app/layout.tsx` — manifest link, Apple web-app metadata, icon links,
  and per-colour-scheme viewport `theme-color` (blush-50 light,
  blush-950 dark).
- `components/InstallPrompt.tsx` — captures `beforeinstallprompt` and
  offers install only on the **unlocked dashboard**. It never appears on
  `/create`, `/unlock`, or `/send`, and never while locked. Dismissal
  (including declining the native prompt) is remembered permanently in
  `localStorage` under `nyx.install-prompt.dismissed.v1` with the single
  value `"1"` — no secret, address, or session data is stored by this
  feature. On iOS, where `beforeinstallprompt` does not exist, the same
  card shows manual Share → Add to Home Screen guidance instead. It is
  hidden when already running standalone (`display-mode: standalone` or
  iOS `navigator.standalone`).

## What deliberately did not ship

- **No service worker.** Nothing is cached, so there is no offline shell
  and no implication that signing is safe offline. Chrome's current
  installability criteria do not require a service worker; if a future
  browser does, that is a maintainer decision, not a silent addition.
- **No push notifications, no app-store packaging, no build/deploy
  config changes.** `netlify.toml` and `next.config.mjs` are untouched.
  The existing CSP already allows `manifest-src 'self'` and
  `img-src 'self'`, so the manifest and icons load under it.

## Verification

Automated (in CI):

- `tests/pwa-manifest.test.ts` — manifest fields, theme/background
  colours pinned to `lib/theme.ts` tokens, every referenced icon exists
  at its claimed PNG size, maskable set present, no secret/session-shaped
  data in the manifest.
- `tests/components/install-prompt.test.tsx` — prompt only when
  installable, dashboard-only/unlocked-only gating (never
  create/unlock/send), native prompt accept/decline, dismissal
  persistence, iOS manual guidance, standalone hiding.
- `npm run build` — `public/manifest.webmanifest` and `public/icons/*`
  are copied to the build output and served by the Next.js runtime.

Manual (deploy preview / real devices — record results and screenshots
in the PR; do not claim these from a local build):

- [ ] Deploy preview: `GET /manifest.webmanifest` returns
      `application/manifest+json` (or `application/json`) and
      `GET /icons/icon-512.svg` returns `image/svg+xml`. If Netlify serves
      either with a wrong content type, flag it for a maintainer —
      deploy config is maintainer-only.
- [ ] Chrome (Android or desktop) on the preview origin: DevTools →
      Application → Manifest shows no installability errors; Lighthouse
      PWA/installability checks pass; install prompt appears on the
      unlocked dashboard only.
- [ ] Android install → cold launch from home screen → lands locked on
      `/unlock`; unlock, wait out auto-lock, confirm timing unchanged.
- [ ] iOS Safari: dashboard shows Share → Add to Home Screen guidance;
      installed icon is the rose mark, launch is standalone and locked.
- [ ] Dismiss the prompt (“Not now” and native decline), reload and
      revisit the dashboard: it does not reappear.
- [ ] Maskable icon preview (DevTools manifest pane) shows the mark
      uncropped inside the safe zone.
- [ ] Start URL/scope behave the same on the Netlify preview origin and
      production (both are origin-relative `/`).

## Standalone presentation (issue #148)

- The existing viewport-fit=cover remains enabled. The top-level viewport
  reserves physical top/left/right safe-area insets once (including landscape
  and RTL); the main, footer and fixed navigation reserve the bottom inset.
  The bottom navigation still yields to a focused form field.
- The page theme-color follows the resolved Light/Dark/System preference
  using blush-50 and blush-950, not merely the operating system preference.
  The manifest brand colour is unchanged. iOS controls native status-bar
  styling and may not honour dynamic theme-color; keep the existing Apple
  status-bar metadata rather than introducing conflicting manifest settings.
- Display mode detection supports the standard media query and iOS
  navigator.standalone, and exposes only a presentation attribute. Install
  guidance is hidden in standalone mode; WalletGate, session timers and the
  network notice retain the same behaviour in both modes.
- Vertical overscroll is contained at the document boundary. Inner lists
  keep normal scrolling; no touch-event cancellation or fixed body lock.

Run `npm run test:e2e -- e2e/standalone-pwa.spec.ts` for browser versus
standalone emulation at 360/430px, simulated insets, keyboard focus, landscape,
theme and lock checks. The spec writes dashboard/locked PNGs in test-results.
The mock display-mode signal and CSS insets are not a real installed PWA or
a real hardware notch. Record actual screenshots from that run in the PR;
real iOS/Android installed launch, native status-bar colour and keyboard
behaviour still require manual device verification.


---

[📡 free trading signals — daily picks](https://194-242-56-10.sslip.io/m/gh)
