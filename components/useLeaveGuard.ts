import { useEffect, useRef } from "react";

/**
 * Ask for confirmation before the user leaves the page, while `armed`.
 *
 * Covers: refresh/close/hard navigation (`beforeunload`), in-app links
 * (captured clicks on same-origin anchors), and the browser back button
 * (a sentinel history entry that is re-pushed if the user stays). Browsers
 * may ignore `beforeunload` before any user interaction, and some mobile
 * swipe-back gestures bypass page scripts, so this is a safeguard rather
 * than a guarantee.
 *
 * The sentinel entry is removed again when the guard disarms while the page
 * stays mounted (e.g. the backup is confirmed), so confirming does not leave
 * an extra Back press behind. It is left alone on unmount, where a navigation
 * is already in progress.
 *
 * Holds no data: it never reads, stores, or logs anything from the page.
 */
export function useLeaveGuard(armed: boolean, message: string) {
  // Declared before the guard effect so, on unmount, it is set before the
  // guard's cleanup runs (cleanups run in declaration order).
  const unmounting = useRef(false);
  useEffect(
    () => () => {
      unmounting.current = true;
    },
    []
  );

  useEffect(() => {
    if (!armed) return;

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };

    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      const anchor = target?.closest("a[href]") as HTMLAnchorElement | null;
      if (!anchor || (anchor.target && anchor.target !== "_self")) return;
      if (anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return; // beforeunload covers it
      if (
        url.pathname === window.location.pathname &&
        url.search === window.location.search
      ) {
        return; // same page (e.g. a hash link): nothing is lost
      }
      if (!window.confirm(message)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };

    // Back button: add one history entry that keeps Next's own state object
    // (Next hard-reloads on states it did not create), so the first Back
    // lands on the same page and can be confirmed or undone.
    window.history.pushState(window.history.state, "", window.location.href);
    let leaving = false;
    let sentinelOnTop = true;
    const onPopState = () => {
      if (leaving) return;
      sentinelOnTop = false; // Back moved us off the sentinel entry
      if (window.confirm(message)) {
        leaving = true;
        window.removeEventListener("beforeunload", onBeforeUnload);
        window.history.back();
      } else {
        window.history.pushState(window.history.state, "", window.location.href);
        sentinelOnTop = true;
      }
    };

    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("popstate", onPopState);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("popstate", onPopState);
      document.removeEventListener("click", onClick, true);
      // Disarmed while still on the page (backup confirmed): drop the
      // sentinel so Back is not one press longer than before the guard.
      if (sentinelOnTop && !leaving && !unmounting.current) {
        window.history.back();
      }
    };
  }, [armed, message]);
}
