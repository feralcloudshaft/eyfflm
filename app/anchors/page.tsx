import { AnchorFlow } from "../../components/AnchorFlow";
import { AnchorLedger } from "../../components/AnchorLedger";

/**
 * Anchors page: neutral anchor directory (allowlist + stellar.toml
 * capability matrix, issue #55) and SEP-24/SEP-6 deposit/withdraw through
 * a reviewed, allowlisted anchor (Stellar's practice test anchor, testnet
 * only), with SEP-10 authentication confirmed before signing (issue #56).
 * AnchorFlow honestly labels the practice anchor (no real cash) and
 * reports honestly when no anchor is enabled on the configured network.
 */
export default function AnchorsPage() {
  return (
    <div className="flex flex-col gap-4">
      <AnchorFlow />
      <AnchorLedger />
    </div>
  );
}
