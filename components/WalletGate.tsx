// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
"use client";

import { useEffect, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";

import { useWallet } from "./WalletProvider";
import { gateDecision } from "../lib/route-gate";

/**
 * Client-side redirect rules for the self-custody wallet: no wallet stored
 * -> /create, wallet stored but locked, damaged, or unreadable -> /unlock
 * (which shows the matching state and recovery guidance). Protected pages
 * render nothing until the session is unlocked, so their components can
 * assume a public key exists. localStorage is browser-only, so this must be a
 * client component; middleware cannot see the keystore blob.
 *
 * The decision table lives in `lib/route-gate.ts` (issue #21) so the
 * route-by-route lock invariants are unit-tested; this component only
 * applies the decision. `/status` stays public (anti-phishing help must be
 * readable while locked); its account sections guard themselves.
 */
export function WalletGate({ children }: { children: ReactNode }) {
  const { walletStatus } = useWallet();
  const pathname = usePathname();
  const router = useRouter();
  const decision = gateDecision(pathname, walletStatus);

  const redirectTo = decision.action === "redirect" ? decision.to : null;
  useEffect(() => {
    if (redirectTo) router.replace(redirectTo);
  }, [redirectTo, router]);

  // Back/forward after a lock can land on a protected URL without Next
  // re-running the gate decision (the lock pushed /unlock as a raw
  // history entry). Re-check the real location on popstate.
  useEffect(() => {
    if (walletStatus === "unlocked" || walletStatus === "checking") return;
    const onPopState = () => {
      const decision = gateDecision(window.location.pathname, walletStatus);
      if (decision.action === "redirect") router.replace(decision.to);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [walletStatus, router]);

  if (decision.action !== "render") {
    // Being redirected (or still checking); render nothing rather than a
    // flash of protected data, including loading skeletons.
    return null;
  }
  return <>{children}</>;
}
