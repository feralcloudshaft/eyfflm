// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
/** Presentation-only detection, including the legacy iOS home-screen flag. */
export const STANDALONE_QUERY = "(display-mode: standalone)";

export function isStandaloneDisplay(
  matchMedia: ((query: string) => { matches: boolean }) | undefined,
  navigatorStandalone: boolean | undefined
): boolean {
  return navigatorStandalone === true || matchMedia?.(STANDALONE_QUERY).matches === true;
}

export function observeDisplayMode(win: Window, root: HTMLElement): () => void {
  const media = typeof win.matchMedia === "function" ? win.matchMedia(STANDALONE_QUERY) : undefined;
  const update = () => {
    const standalone = isStandaloneDisplay(
      media ? () => media : undefined,
      (win.navigator as Navigator & { standalone?: boolean }).standalone
    );
    root.dataset.displayMode = standalone ? "standalone" : "browser";
  };
  update();
  // Older Safari supports addListener instead of addEventListener.
  if (media?.addEventListener) media.addEventListener("change", update);
  else media?.addListener?.(update);
  win.addEventListener("pageshow", update);
  return () => {
    if (media?.removeEventListener) media.removeEventListener("change", update);
    else media?.removeListener?.(update);
    win.removeEventListener("pageshow", update);
    delete root.dataset.displayMode;
  };
}
